import datetime
import json
import os
import sys
import unittest
from types import SimpleNamespace
from zoneinfo import ZoneInfo
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.config import settings
from app.database import Base, get_db
from app.main import app
from app.models import Appointment, CallRecord, CallSession, Lead, Property
from app.services.gemini_service import gemini_sales_service


class TestProductionBookingGuard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_db_path = os.path.join(os.path.dirname(__file__), "test_prod_guard.db")
        if os.path.exists(cls.test_db_path):
            os.remove(cls.test_db_path)
        cls.engine = create_engine(
            f"sqlite:///{cls.test_db_path}",
            connect_args={"check_same_thread": False},
        )
        cls.TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=cls.engine)
        Base.metadata.create_all(bind=cls.engine)

        def override_get_db():
            db = cls.TestingSessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        app.dependency_overrides.clear()
        cls.engine.dispose()
        if os.path.exists(cls.test_db_path):
            os.remove(cls.test_db_path)

    def setUp(self):
        self.db = self.TestingSessionLocal()
        self.db.query(Appointment).delete()
        self.db.query(CallRecord).delete()
        self.db.query(CallSession).delete()
        self.db.query(Lead).delete()
        self.db.query(Property).delete()

        # Multiple 3 BHK properties within 1.5 Cr
        props = [
            Property(
                property_id="PROP-G1",
                name="Prestige Willow Park",
                location="Whitefield",
                property_type="Apartment",
                bhk=3,
                price=14500000.0,
                area=1650.0,
                amenities=["Pool", "Clubhouse"],
                availability="Ready to Move",
                description="3 BHK in Whitefield",
                image_url="https://example.com/1.jpg",
            ),
            Property(
                property_id="PROP-G2",
                name="Bren Starlight Boulevard",
                location="Sarjapur",
                property_type="Apartment",
                bhk=3,
                price=13900000.0,
                area=1580.0,
                amenities=["Sports Arena", "Pool"],
                availability="Ready to Move",
                description="3 BHK in Sarjapur",
                image_url="https://example.com/2.jpg",
            ),
            Property(
                property_id="PROP-G3",
                name="Sobha Silicon Oasis Palms",
                location="Electronic City",
                property_type="Apartment",
                bhk=3,
                price=12800000.0,
                area=1510.0,
                amenities=["Lagoon Pool"],
                availability="Ready to Move",
                description="3 BHK in Electronic City",
                image_url="https://example.com/3.jpg",
            ),
        ]
        self.db.add_all(props)
        self.db.commit()

        self._orig_get_client = gemini_sales_service.get_client
        gemini_sales_service.get_client = lambda: None

        try:
            ist_tz = ZoneInfo("Asia/Kolkata")
        except Exception:
            ist_tz = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
        ist_now = datetime.datetime.now(ist_tz).replace(tzinfo=None, second=0, microsecond=0)
        self.tomorrow = ist_now.date() + datetime.timedelta(days=1)

    def tearDown(self):
        gemini_sales_service.get_client = self._orig_get_client
        self.db.close()

    def _start_session(self):
        res = self.client.post("/api/calls/start", json={"language": "English"})
        self.assertEqual(res.status_code, 200)
        return res.json()["session_id"]

    def test_01_generic_yes_after_multiple_recommendations_must_select_property(self):
        """Exact production bug reproduction: 3 BHK <= 1.5 Cr -> multiple properties -> 'Yes'."""
        sid = self._start_session()
        self.client.post(f"/api/calls/{sid}/message", json={"message": "My name is Karthik"})
        r1 = self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "I am looking for 3 BHK properties in Bangalore within 1.5 crore"},
        ).json()
        # Multiple properties recommended, property_name must NOT be auto-selected
        self.assertIsNone(r1["extracted_profile"].get("property_name"))
        self.assertEqual(r1["extracted_profile"]["conv_state"], "RECOMMEND")

        # Customer replies only "Yes" -> must enter SELECT_PROPERTY, NOT ask phone or create appointment
        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertEqual(r2["extracted_profile"]["conv_state"], "SELECT_PROPERTY")
        self.assertIsNone(r2["appointment_id"])
        self.assertNotIn("phone", r2["reply"].lower())
        self.assertEqual(self.db.query(Appointment).count(), 0)

    def test_02_mandatory_stages_and_no_premature_booking(self):
        sid = self._start_session()
        self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "My name is Sneha, 3 BHK in all locations within 1.5 crore"},
        )
        # 1. Generic yes -> SELECT_PROPERTY
        r_sel = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertEqual(r_sel["extracted_profile"]["conv_state"], "SELECT_PROPERTY")

        # 2. Select property -> COLLECT_VISIT_DATE
        r_date = self.client.post(f"/api/calls/{sid}/message", json={"message": "Prestige Willow Park"}).json()
        self.assertEqual(r_date["extracted_profile"]["conv_state"], "COLLECT_VISIT_DATE")
        self.assertEqual(r_date["extracted_profile"]["property_name"], "Prestige Willow Park")

        # 3. Date -> COLLECT_VISIT_TIME
        r_time = self.client.post(f"/api/calls/{sid}/message", json={"message": self.tomorrow.isoformat()}).json()
        self.assertEqual(r_time["extracted_profile"]["conv_state"], "COLLECT_VISIT_TIME")

        # 4. Time -> VALIDATE_AVAILABILITY -> COLLECT_PHONE
        r_phone = self.client.post(f"/api/calls/{sid}/message", json={"message": "11:00 AM"}).json()
        self.assertEqual(r_phone["extracted_profile"]["conv_state"], "COLLECT_PHONE")
        self.assertEqual(self.db.query(Appointment).count(), 0)

        # 5. Phone -> CONFIRM_PHONE -> Yes -> COLLECT_EMAIL
        self.client.post(f"/api/calls/{sid}/message", json={"message": "9845011223"})
        r_em = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertEqual(r_em["extracted_profile"]["conv_state"], "COLLECT_EMAIL")

        # 6. Email -> CONFIRM_EMAIL -> Yes -> CONFIRM_FINAL_BOOKING (still 0 appointments!)
        self.client.post(f"/api/calls/{sid}/message", json={"message": "sneha@example.com"})
        r_fin = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertEqual(r_fin["extracted_profile"]["conv_state"], "CONFIRM_FINAL_BOOKING")
        self.assertIsNone(r_fin["appointment_id"])
        self.assertEqual(self.db.query(Appointment).count(), 0)

        # 7. Explicit final confirmation -> CREATE_APPOINTMENT -> BOOKING_COMPLETED
        r_done = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes, please book it"}).json()
        self.assertIsNotNone(r_done["appointment_id"])
        self.assertEqual(r_done["extracted_profile"]["conv_state"], "BOOKING_COMPLETED")
        self.assertEqual(self.db.query(Appointment).count(), 1)
        appt = self.db.query(Appointment).first()
        self.assertEqual(appt.property_name, "Prestige Willow Park")

        # 8. Duplicate booking attempt in same session -> still 1 appointment
        self.client.post(f"/api/calls/{sid}/message", json={"message": "Book again"})
        self.assertEqual(self.db.query(Appointment).count(), 1)

        # 9. Summary uses actual confirmed property name, and duplicate end_call is idempotent
        e1 = self.client.post(f"/api/calls/{sid}/end").json()
        e2 = self.client.post(f"/api/calls/{sid}/end").json()
        self.assertIn("Prestige Willow Park", e1["summary"])
        self.assertEqual(e1["summary"], e2["summary"])
        self.assertEqual(e1["duration_seconds"], e2["duration_seconds"])
        self.assertEqual(self.db.query(CallRecord).count(), 1)

    def test_03_mocked_gemini_attempting_to_bypass_booking_validation(self):
        """Even if live Gemini tries to force booking_ready=True and invent 'Ajmera Infinity Greens', backend blocks it."""
        class MaliciousGeminiClient:
            class models:
                @staticmethod
                def generate_content(**kwargs):
                    payload = {
                        "reply": "Great, your visit to Ajmera Infinity Greens is booked for tomorrow!",
                        "detected_language": "English",
                        "conv_state": "BOOKED",
                        "property_name": "Ajmera Infinity Greens",
                        "visit_slot": "Tomorrow 11:00 AM",
                        "visit_date_iso": "2026-12-05T11:00:00",
                        "booking_ready": True,
                        "call_ended": False,
                    }
                    return SimpleNamespace(text=json.dumps(payload))

        gemini_sales_service.get_client = lambda: MaliciousGeminiClient()
        sid = self._start_session()
        self.client.post(f"/api/calls/{sid}/message", json={"message": "My name is Rohit"})
        r1 = self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "Show me 3 BHK in Bangalore under 1.5 Cr"},
        ).json()
        prof = r1["extracted_profile"]
        self.assertFalse(prof.get("booking_ready"))
        self.assertNotEqual(prof.get("property_name"), "Ajmera Infinity Greens")
        self.assertNotEqual(prof.get("conv_state"), "BOOKED")
        self.assertIsNone(r1["appointment_id"])
        self.assertEqual(self.db.query(Appointment).count(), 0)

        # End call without booking -> summary must NOT claim Visit Scheduled or Ajmera Infinity Greens
        end_res = self.client.post(f"/api/calls/{sid}/end").json()
        self.assertNotIn("Ajmera Infinity Greens", end_res["summary"])
        self.assertNotEqual(end_res["outcome"], "Visit Scheduled")

    def test_04_live_gemini_integration_if_configured(self):
        """Runs against actual Gemini API when GEMINI_API_KEY is available."""
        gemini_sales_service.get_client = self._orig_get_client
        if not settings.GEMINI_API_KEY:
            self.skipTest("GEMINI_API_KEY not configured")

        sid = self._start_session()
        self.client.post(f"/api/calls/{sid}/message", json={"message": "My name is Ananya"})
        r1 = self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "Looking for 3 BHK properties in Bangalore within 1.5 crore"},
        ).json()
        self.assertFalse(r1["extracted_profile"].get("booking_ready"))

        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertEqual(r2["extracted_profile"]["conv_state"], "SELECT_PROPERTY")
        self.assertIsNone(r2["appointment_id"])
        self.assertEqual(self.db.query(Appointment).count(), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
