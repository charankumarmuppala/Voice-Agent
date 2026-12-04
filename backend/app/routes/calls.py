from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks, UploadFile, File
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel
from app.services.email_service import send_booking_email_in_background
from app.services.speech_service import transcribe_multilingual_audio, synthesize_elevenlabs_speech, stream_elevenlabs_speech
from sqlalchemy.orm import Session
from sqlalchemy import or_, desc
from collections import deque
import statistics
import time
import datetime
import uuid
from typing import List, Optional

from app.auth import require_admin
from app.database import get_db
from app.models import CallSession, ChatMessage, Property, Lead, Appointment, CallRecord

_LATENCY_HISTORY = {
    "backend_turn_ms": deque(maxlen=100),
    "tts_first_byte_ms": deque(maxlen=100),
    "tts_total_ms": deque(maxlen=100),
}


def _record_metric(key: str, value_ms: float):
    if value_ms >= 0:
        _LATENCY_HISTORY[key].append(round(value_ms, 1))


def _summarize_metric(samples: deque) -> dict:
    vals = sorted(samples)
    if not vals:
        return {"count": 0, "avg_ms": None, "median_ms": None, "p95_ms": None}
    p95_idx = min(len(vals) - 1, int(0.95 * (len(vals) - 1)))
    return {
        "count": len(vals),
        "avg_ms": round(statistics.mean(vals), 1),
        "median_ms": round(statistics.median(vals), 1),
        "p95_ms": round(vals[p95_idx], 1),
    }


def _enrich_lead_in_background(session_id: str, profile: dict):
    """Background CRM enrichment so nonessential lead updates never block voice latency."""
    from app.database import SessionLocal
    db = SessionLocal()
    try:
        cust_phone = profile.get("customer_phone")
        if not cust_phone or cust_phone in ("+91 98450 12345", "", None):
            return
        lead = db.query(Lead).filter(Lead.phone == cust_phone).first()
        if lead:
            if profile.get("sentiment"):
                lead.sentiment = profile["sentiment"]
            if profile.get("lead_score"):
                lead.lead_score = max(int(lead.lead_score or 0), int(profile["lead_score"]))
            if profile.get("location") and not lead.preferred_location:
                lead.preferred_location = profile["location"]
            if profile.get("bhk") and not lead.preferred_bhk:
                lead.preferred_bhk = profile["bhk"]
            db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()
from app.schemas import (
    CallStartRequest,
    CallStartResponse,
    CallMessageRequest,
    CallMessageResponse,
    CallAudioResponse,
    CallEndRequest,
    CallEndResponse,
    CallSessionItem,
    CallSessionDetailResponse,
    PropertyResponse
)
from app.services.gemini_service import gemini_sales_service

router = APIRouter(prefix="/calls", tags=["AI Voice Agent"])

def utcnow():
    return datetime.datetime.now(datetime.timezone.utc)


def _save_appointment_if_needed(session, final_profile, ended_time, session_id, notes, db):
    """Save appointment + lead ONLY when all mandatory booking preconditions and slot availability pass."""
    booking_ready = bool(final_profile.get("booking_ready", False))
    final_confirmed = bool(final_profile.get("final_booking_confirmed", False))
    visit_slot = final_profile.get("visit_slot")

    if final_profile.get("slot_conflict"):
        return None

    # Enforce mandatory backend preconditions before creating a new appointment
    if not (booking_ready and final_confirmed):
        return None

    cust_phone = session.customer_phone or final_profile.get("customer_phone")
    has_real_phone = bool(cust_phone and cust_phone not in ["+91 98450 12345", "", None])
    phone_confirmed = bool(final_profile.get("phone_confirmed") and has_real_phone)
    effective_phone = cust_phone if has_real_phone else None

    cust_email = final_profile.get("customer_email")
    email_confirmed = bool(final_profile.get("email_confirmed") and cust_email)
    effective_email = cust_email if email_confirmed else None

    if not (phone_confirmed and effective_phone and email_confirmed and effective_email):
        return None

    # 1. If an appointment for this session was already created, update it instead of creating duplicates
    existing_for_session = db.query(Appointment).filter(
        Appointment.notes.ilike(f"%{session_id}%")
    ).first()

    if existing_for_session:
        if phone_confirmed and effective_phone and existing_for_session.customer_phone != effective_phone:
            existing_for_session.customer_phone = effective_phone
            existing_for_session.phone_confirmed = True
            if existing_for_session.lead_id:
                lead = db.query(Lead).filter(Lead.lead_id == existing_for_session.lead_id).first()
                if lead:
                    lead.phone = effective_phone
                    if session.customer_name and session.customer_name not in ["Prospective Buyer", "Valued Buyer"]:
                        lead.name = session.customer_name
        if email_confirmed and effective_email and existing_for_session.customer_email != effective_email:
            existing_for_session.customer_email = effective_email
            existing_for_session.email_confirmed = True
            if existing_for_session.lead_id:
                lead = db.query(Lead).filter(Lead.lead_id == existing_for_session.lead_id).first()
                if lead:
                    lead.email = effective_email
        if session.customer_name and session.customer_name not in ["Prospective Buyer", "Valued Buyer"]:
            existing_for_session.customer_name = session.customer_name
        return existing_for_session

    # Require explicit validated visit_date_iso (never fabricate a default date/time)
    raw_dt = final_profile.get("visit_date_iso")
    if not raw_dt:
        return None
    try:
        slot_dt = datetime.datetime.fromisoformat(str(raw_dt))
    except Exception:
        return None

    # Recheck slot availability immediately before insertion
    from app.services.appointment_service import validate_slot
    is_valid_slot, _, _ = validate_slot(db=db, candidate_dt=slot_dt)
    if not is_valid_slot:
        return None

    # Require explicit valid property selected from database (never fabricate a default property)
    prop_name = (final_profile.get("property_name") or "").strip()
    if not prop_name:
        return None
    matched_prop = db.query(Property).filter(Property.name.ilike(prop_name)).first()
    if not matched_prop:
        return None
    prop_name = matched_prop.name
    loc = matched_prop.location

    # Duplicate check: same phone + property within 30 min window (if real phone)
    if has_real_phone:
        start_window = slot_dt - datetime.timedelta(minutes=30)
        end_window = slot_dt + datetime.timedelta(minutes=30)
        existing = db.query(Appointment).filter(
            Appointment.customer_phone == effective_phone,
            Appointment.property_name == prop_name,
            Appointment.date_time >= start_window,
            Appointment.date_time <= end_window
        ).first()
        if existing:
            return existing

    # Ensure Lead exists
    lead = None
    if has_real_phone:
        lead = db.query(Lead).filter(Lead.phone == effective_phone).first()

    if not lead:
        lead = Lead(
            lead_id=f"LEAD-{uuid.uuid4().hex[:8].upper()}",
            name=session.customer_name,
            phone=effective_phone,
            email=effective_email,
            preferred_location=loc,
            preferred_bhk=final_profile.get("bhk"),
            budget_min=None,
            budget_max=None,
            lead_score=final_profile.get("lead_score", 85),
            sentiment=final_profile.get("sentiment", "Positive"),
            status="Visit Scheduled",
            notes=f"Session {session_id}"
        )
        db.add(lead)
        db.flush()
    else:
        lead.status = "Visit Scheduled"
        if effective_email and not lead.email:
            lead.email = effective_email
        if session.customer_name and session.customer_name not in ["Prospective Buyer", "Valued Buyer"]:
            lead.name = session.customer_name

    appointment = Appointment(
        appointment_id=f"APT-{uuid.uuid4().hex[:8].upper()}",
        lead_id=lead.lead_id if lead else None,
        customer_name=session.customer_name,
        customer_phone=effective_phone,
        customer_email=effective_email,
        phone_confirmed=1 if phone_confirmed else 0,
        email_confirmed=1 if email_confirmed else 0,
        email_status="Pending",
        property_name=prop_name,
        location=loc,
        date_time=slot_dt,
        status="Confirmed",
        notes=notes or f"Booked via voice call {session_id}. Slot: {visit_slot or 'TBD'}",
        created_at=utcnow()
    )
    db.add(appointment)
    db.flush()
    return appointment


class TTSRequest(BaseModel):
    text: str
    language: str = "English"


@router.post("/tts")
def text_to_speech(req: TTSRequest):
    """Synthesize natural multilingual female voice using ElevenLabs API."""
    audio_bytes = synthesize_elevenlabs_speech(req.text, req.language)
    if not audio_bytes:
        raise HTTPException(status_code=503, detail="ElevenLabs TTS unavailable")
    return Response(content=audio_bytes, media_type="audio/mpeg")


@router.post("/tts/stream")
def text_to_speech_stream(req: TTSRequest):
    """Stream low-latency MP3 audio chunks from ElevenLabs as soon as first bytes arrive."""
    if not req.text or not req.text.strip():
        raise HTTPException(status_code=400, detail="Text cannot be empty")

    def _timed_stream():
        t_start = time.perf_counter()
        first_chunk = True
        for chunk in stream_elevenlabs_speech(req.text, req.language):
            if first_chunk:
                _record_metric("tts_first_byte_ms", (time.perf_counter() - t_start) * 1000.0)
                first_chunk = False
            yield chunk
        _record_metric("tts_total_ms", (time.perf_counter() - t_start) * 1000.0)

    return StreamingResponse(
        _timed_stream(),
        media_type="audio/mpeg",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/metrics/latency")
def get_latency_metrics(_admin=Depends(require_admin)):
    """Return real recorded latency statistics (avg, median, P95) for voice pipeline stages."""
    return {
        "backend_turn": _summarize_metric(_LATENCY_HISTORY["backend_turn_ms"]),
        "tts_first_byte": _summarize_metric(_LATENCY_HISTORY["tts_first_byte_ms"]),
        "tts_total": _summarize_metric(_LATENCY_HISTORY["tts_total_ms"]),
    }


@router.post("/start", response_model=CallStartResponse)
def start_call(req: CallStartRequest, db: Session = Depends(get_db)):
    """Start a new voice/chat sales call session with EstateVoice AI."""
    session_id = f"CALL-{uuid.uuid4().hex[:8].upper()}"
    customer_name = req.customer_name or "Prospective Buyer"
    customer_phone = req.customer_phone or None

    greeting = gemini_sales_service.get_initial_greeting(req.language, customer_name)

    initial_profile = {
        "customer_name": customer_name,
        "customer_phone": customer_phone,
        "language": req.language,
        "conv_state": "GREET",
        "location": None,
        "budget": None,
        "bhk": None,
        "property_type": None,
        "timeline": None,
        "visit_interest": "Unknown",
        "visit_slot": None,
        "visit_date_iso": None,
        "property_name": None,
        "booking_ready": False,
        "call_ended": False,
        "sentiment": "Positive",
        "lead_score": 75,
        "intent": "Inquiring about Bangalore properties"
    }

    session = CallSession(
        session_id=session_id,
        customer_name=customer_name,
        customer_phone=customer_phone,
        language=req.language,
        status="in_progress",
        extracted_profile=initial_profile,
        started_at=utcnow()
    )
    db.add(session)
    db.flush()

    # Record initial greeting message
    system_msg = ChatMessage(
        session_id=session_id,
        role="model",
        content=greeting,
        created_at=utcnow()
    )
    db.add(system_msg)
    db.commit()

    return {
        "session_id": session_id,
        "greeting": greeting,
        "language": req.language,
        "initial_profile": initial_profile
    }

@router.post("/{session_id}/message", response_model=CallMessageResponse)
def send_call_message(session_id: str, req: CallMessageRequest, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Send user speech/text message to Gemini, get sales response and updated profile."""
    t_turn_start = time.perf_counter()
    session = db.query(CallSession).filter(CallSession.session_id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail=f"Call session '{session_id}' not found")

    user_text = req.message.strip()
    if not user_text:
        raise HTTPException(status_code=400, detail="Message cannot be empty")

    # 1. Save user message and commit immediately so SQLite write lock is released before calling Gemini
    user_msg = ChatMessage(
        session_id=session_id,
        role="user",
        content=user_text,
        created_at=utcnow()
    )
    db.add(user_msg)
    db.commit()

    # 2. Retrieve history
    past_messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.session_id == session_id)
        .order_by(ChatMessage.id.asc())
        .all()
    )
    history = [{"role": m.role, "content": m.content} for m in past_messages]

    # 3. Call Gemini Sales Service with DB for real-time RAG property retrieval
    current_profile = session.extracted_profile or {}
    gemini_result = gemini_sales_service.generate_sales_response(
        current_message=user_text,
        history=history,
        current_profile=current_profile,
        language=session.language,
        db=db,
        session_id=session_id
    )

    agent_reply = gemini_result["reply"]
    updated_profile = gemini_result["extracted_profile"]
    recommended_props = gemini_result.get("recommended_properties") or []
    detected_lang = gemini_result.get("detected_language") or updated_profile.get("language") or session.language
    session.language = detected_lang

    # 4. Save agent message
    agent_msg = ChatMessage(
        session_id=session_id,
        role="model",
        content=agent_reply,
        created_at=utcnow()
    )
    db.add(agent_msg)

    # 5. Update session profile and customer name/phone if detected
    if updated_profile.get("customer_name") and session.customer_name in ["Prospective Buyer", "Valued Buyer", None]:
        session.customer_name = updated_profile["customer_name"]
    if updated_profile.get("customer_phone") and updated_profile["customer_phone"] not in ["+91 98450 12345", None]:
        session.customer_phone = updated_profile["customer_phone"]
        # Update any appointment and lead created earlier for this session
        session_appts = db.query(Appointment).filter(Appointment.notes.ilike(f"%{session_id}%")).all()
        for appt in session_appts:
            appt.customer_phone = updated_profile["customer_phone"]
            if updated_profile.get("phone_confirmed") or updated_profile.get("conv_state") in ["BOOKED", "CLOSING"]:
                appt.phone_confirmed = 1
            if session.customer_name and session.customer_name not in ["Prospective Buyer", "Valued Buyer"]:
                appt.customer_name = session.customer_name
            if appt.lead_id:
                lead = db.query(Lead).filter(Lead.lead_id == appt.lead_id).first()
                if lead:
                    lead.phone = updated_profile["customer_phone"]
                    if session.customer_name and session.customer_name not in ["Prospective Buyer", "Valued Buyer"]:
                        lead.name = session.customer_name

    if updated_profile.get("customer_email") or (updated_profile.get("unconfirmed_email") and updated_profile.get("email_confirmed")):
        confirmed_em = updated_profile.get("customer_email") or updated_profile.get("unconfirmed_email")
        session_appts = db.query(Appointment).filter(Appointment.notes.ilike(f"%{session_id}%")).all()
        for appt in session_appts:
            appt.customer_email = confirmed_em
            if updated_profile.get("email_confirmed"):
                appt.email_confirmed = 1
            if appt.lead_id:
                lead = db.query(Lead).filter(Lead.lead_id == appt.lead_id).first()
                if lead:
                    lead.email = confirmed_em

    session.extracted_profile = updated_profile

    # 5b. Create/update appointment only after slot validation & customer confirmation (booking_ready)
    appointment_id = updated_profile.get("appointment_id")
    rescheduled_just_now = bool(updated_profile.pop("rescheduled_just_now", False))
    if updated_profile.get("booking_ready") or rescheduled_just_now:
        appt = _save_appointment_if_needed(session, updated_profile, utcnow(), session_id, None, db)
        if appt:
            appointment_id = appt.appointment_id
            updated_profile["appointment_id"] = appointment_id
            session.extracted_profile = dict(updated_profile)
            if (updated_profile.get("email_confirmed") or rescheduled_just_now) and appt.customer_email and appt.email_status != "Sent":
                background_tasks.add_task(send_booking_email_in_background, appt.appointment_id)

    db.commit()

    # 5c. If call_ended by Gemini, auto-mark session as completed
    call_just_ended = updated_profile.get("call_ended", False)
    if call_just_ended and session.status == "in_progress":
        session.status = "completed"
        session.ended_at = utcnow()
        db.commit()

    # 6. Fallback properties if RAG did not return specific matches
    if not recommended_props:
        loc = updated_profile.get("location")
        bhk = updated_profile.get("bhk")
        query = db.query(Property)
        if loc and loc.lower() != "all":
            query = query.filter(Property.location.ilike(f"%{loc}%"))
        if bhk and isinstance(bhk, int) and bhk > 0:
            query = query.filter(Property.bhk == bhk)
        recommended_props = query.limit(3).all()
        if not recommended_props:
            recommended_props = db.query(Property).limit(3).all()

    # Queue nonessential CRM enrichment in background
    if updated_profile.get("customer_phone"):
        background_tasks.add_task(_enrich_lead_in_background, session_id, dict(updated_profile))

    _record_metric("backend_turn_ms", (time.perf_counter() - t_turn_start) * 1000.0)

    return {
        "session_id": session_id,
        "reply": agent_reply,
        "extracted_profile": updated_profile,
        "recommended_properties": recommended_props,
        "appointment_id": appointment_id,
        "call_ended": call_just_ended,
        "detected_language": detected_lang,
        "timestamp": utcnow()
    }

@router.post("/{session_id}/audio", response_model=CallAudioResponse)
async def process_call_audio(
    session_id: str,
    file: UploadFile = File(...),
    background_tasks: BackgroundTasks = BackgroundTasks(),
    db: Session = Depends(get_db)
):
    """
    Multilingual Speech-to-Text with Automatic Language Detection:
    Transcribes audio (using Faster-Whisper or Gemini Audio) in Telugu, Hindi, Kannada, Tamil, or English,
    dynamically switches language if needed, generates response in native script, and updates customer profile.
    """
    session = db.query(CallSession).filter(CallSession.session_id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail=f"Call session '{session_id}' not found")

    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio payload")

    # 1. Transcribe audio with automatic language detection
    stt_res = transcribe_multilingual_audio(
        audio_bytes=audio_bytes,
        mime_type=file.content_type or "audio/webm",
        language_hint=session.language
    )
    transcript = stt_res.get("transcript", "").strip()
    detected_lang = stt_res.get("detected_language") or session.language

    if not transcript:
        # Fallback gentle clarification in the detected/session language
        clarifications = {
            "Telugu": "క్షమించండి, మీ మాట స్పష్టంగా వినిపించలేదు. దయచేసి మళ్ళీ చెప్పగలరా?",
            "Hindi": "माफ़ कीजियेगा, आपकी आवाज़ स्पष्ट नहीं आई। क्या आप दोबारा कह सकते हैं?",
            "Kannada": "ಕ್ಷಮಿಸಿ, ನಿಮ್ಮ ಧ್ವನಿ ಸ್ಪಷ್ಟವಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಇನ್ನೊಮ್ಮೆ ಹೇಳುವಿರಾ?",
            "Tamil": "மன்னிக்கவும், உங்கள் குரல் தெளிவாக கேட்கவில்லை. தயவுசெய்து மீண்டும் கூற முடியுமா?",
            "English": "I didn't quite catch that. Could you please repeat that?"
        }
        fallback_reply = clarifications.get(detected_lang, clarifications["English"])
        return {
            "session_id": session_id,
            "transcript": "",
            "reply": fallback_reply,
            "extracted_profile": session.extracted_profile or {},
            "recommended_properties": [],
            "appointment_id": None,
            "call_ended": False,
            "detected_language": detected_lang,
            "timestamp": utcnow()
        }

    # 2. Record transcribed user message and commit immediately so SQLite write lock is released before calling Gemini
    user_msg = ChatMessage(
        session_id=session_id,
        role="user",
        content=transcript,
        created_at=utcnow()
    )
    db.add(user_msg)
    db.commit()

    # 3. Retrieve conversational history
    past_messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.session_id == session_id)
        .order_by(ChatMessage.id.asc())
        .all()
    )
    history = [{"role": m.role, "content": m.content} for m in past_messages]

    # 4. Generate sales response via Gemini, dynamically adapting language
    current_profile = session.extracted_profile or {}
    gemini_result = gemini_sales_service.generate_sales_response(
        current_message=transcript,
        history=history,
        current_profile=current_profile,
        language=detected_lang,
        db=db,
        session_id=session_id
    )

    agent_reply = gemini_result["reply"]
    updated_profile = gemini_result["extracted_profile"]
    recommended_props = gemini_result.get("recommended_properties") or []
    effective_lang = gemini_result.get("detected_language") or detected_lang
    session.language = effective_lang

    # 5. Save agent message
    agent_msg = ChatMessage(
        session_id=session_id,
        role="model",
        content=agent_reply,
        created_at=utcnow()
    )
    db.add(agent_msg)

    # 6. Update customer profile & appointments
    if updated_profile.get("customer_name") and session.customer_name in ["Prospective Buyer", "Valued Buyer", None]:
        session.customer_name = updated_profile["customer_name"]
    if updated_profile.get("customer_phone") and updated_profile["customer_phone"] not in ["+91 98450 12345", None]:
        session.customer_phone = updated_profile["customer_phone"]

    session.extracted_profile = updated_profile

    appointment_id = updated_profile.get("appointment_id")
    rescheduled_just_now = bool(updated_profile.pop("rescheduled_just_now", False))
    if updated_profile.get("booking_ready") or rescheduled_just_now:
        appt = _save_appointment_if_needed(session, updated_profile, utcnow(), session_id, None, db)
        if appt:
            appointment_id = appt.appointment_id
            updated_profile["appointment_id"] = appointment_id
            session.extracted_profile = dict(updated_profile)
            if (updated_profile.get("email_confirmed") or rescheduled_just_now) and appt.customer_email and appt.email_status != "Sent":
                background_tasks.add_task(send_booking_email_in_background, appt.appointment_id)

    db.commit()

    call_just_ended = updated_profile.get("call_ended", False)
    if call_just_ended and session.status == "in_progress":
        session.status = "completed"
        session.ended_at = utcnow()
        db.commit()

    # Queue nonessential CRM enrichment in background
    if updated_profile.get("customer_phone"):
        background_tasks.add_task(_enrich_lead_in_background, session_id, dict(updated_profile))

    _record_metric("backend_turn_ms", (time.perf_counter() - t_turn_start) * 1000.0)

    return {
        "session_id": session_id,
        "transcript": transcript,
        "reply": agent_reply,
        "extracted_profile": updated_profile,
        "recommended_properties": recommended_props,
        "appointment_id": appointment_id,
        "call_ended": call_just_ended,
        "detected_language": effective_lang,
        "timestamp": utcnow()
    }

@router.post("/{session_id}/end", response_model=CallEndResponse)
def end_call(session_id: str, background_tasks: BackgroundTasks, req: Optional[CallEndRequest] = None, db: Session = Depends(get_db)):
    """End the call session idempotently, compute summary and outcome once, update CRM records."""
    session = db.query(CallSession).filter(CallSession.session_id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail=f"Call session '{session_id}' not found")

    final_profile = session.extracted_profile or {}

    # Idempotency guard: if already completed with summary, return stored summary without regenerating
    if session.status == "completed" and session.summary:
        return {
            "session_id": session_id,
            "summary": session.summary,
            "outcome": session.outcome or "Information Provided",
            "duration_seconds": session.duration_seconds or 10,
            "final_profile": final_profile,
        }

    past_messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.session_id == session_id)
        .order_by(ChatMessage.id.asc())
        .all()
    )
    history = [{"role": m.role, "content": m.content} for m in past_messages]

    # Generate summary & outcome once
    summary_data = gemini_sales_service.generate_call_summary(history, final_profile)
    summary_text = summary_data["summary"]
    outcome_text = summary_data["outcome"]

    # Calculate duration
    ended_time = utcnow()
    duration_sec = 0
    if session.started_at:
        # Convert naive to aware if necessary
        started = session.started_at.replace(tzinfo=datetime.timezone.utc) if session.started_at.tzinfo is None else session.started_at
        duration_sec = max(10, int((ended_time - started).total_seconds()))

    session.status = "completed"
    session.ended_at = ended_time
    session.duration_seconds = duration_sec
    session.summary = summary_text
    session.outcome = outcome_text

    # Record in CallRecord for backward compatibility / reporting (prevent duplicate)
    call_record = db.query(CallRecord).filter(CallRecord.call_id == session_id).first()
    safe_phone = session.customer_phone or updated_profile.get("customer_phone") if 'updated_profile' in locals() else session.customer_phone
    if not safe_phone:
        safe_phone = "Not Provided"
    if not call_record:
        call_record = CallRecord(
            call_id=session_id,
            customer_name=session.customer_name or "Prospective Buyer",
            customer_phone=safe_phone,
            duration_seconds=duration_sec,
            language=session.language or "English",
            sentiment=final_profile.get("sentiment", "Positive"),
            summary=summary_text,
            transcript=history,
            outcome=outcome_text,
            created_at=ended_time
        )
        db.add(call_record)
    else:
        call_record.duration_seconds = duration_sec
        call_record.summary = summary_text
        call_record.outcome = outcome_text
        call_record.transcript = history
        call_record.customer_name = session.customer_name or "Prospective Buyer"
        call_record.customer_phone = safe_phone

    # If booking_ready or visit was requested with a slot, save Appointment + Lead
    notes = req.notes if req else None
    saved_appt = _save_appointment_if_needed(session, final_profile, ended_time, session_id, notes, db)
    if saved_appt and final_profile.get("email_confirmed") and saved_appt.customer_email and saved_appt.email_status != "Sent":
        background_tasks.add_task(send_booking_email_in_background, saved_appt.appointment_id)

    db.commit()

    return {
        "session_id": session_id,
        "summary": summary_text,
        "outcome": outcome_text,
        "duration_seconds": duration_sec,
        "final_profile": final_profile
    }

@router.get("", response_model=List[CallSessionItem])
def list_calls(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    _admin=Depends(require_admin),
):
    """List all previous call sessions with status and summaries."""
    calls = (
        db.query(CallSession)
        .order_by(desc(CallSession.started_at))
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return calls

@router.get("/{session_id}", response_model=CallSessionDetailResponse)
def get_call_details(session_id: str, db: Session = Depends(get_db), _admin=Depends(require_admin)):
    """Retrieve full transcript and profile for a specific call session."""
    session = db.query(CallSession).filter(CallSession.session_id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail=f"Call session '{session_id}' not found")
    return session
