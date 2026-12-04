import datetime
import os
import sys
import unittest
from zoneinfo import ZoneInfo
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.database import Base, get_db
from app.main import app
from app.models import Appointment, CallSession, Lead, Property
from app.services.gemini_service import gemini_sales_service
from app.services.speech_service import normalize_text_for_tts


class TestConversationalIntelligence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_db_path = os.path.join(os.path.dirname(__file__), "test_conv_intel.db")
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
        self.db.query(CallSession).delete()
        self.db.query(Lead).delete()
        self.db.query(Property).delete()

        # Seed isolated test properties
        props = [
            Property(
                property_id="PROP-T1",
                name="Prestige Willow Park",
                location="Whitefield",
                property_type="Apartment",
                bhk=3,
                price=14500000.0,  # 1.45 Cr
                area=1650.0,
                amenities=["Swimming Pool", "Clubhouse", "Gym"],
                availability="Ready to Move",
                description="Luxury 3 BHK in Whitefield",
                image_url="https://example.com/p1.jpg",
            ),
            Property(
                property_id="PROP-T2",
                name="Assetz Marq Serenity",
                location="Whitefield",
                property_type="Apartment",
                bhk=3,
                price=16800000.0,  # 1.68 Cr (+23L over 1.45 Cr, within +20L of 1.5 Cr)
                area=1820.0,
                amenities=["Township", "Jogging Track"],
                availability="Under Construction",
                description="22-acre township in Whitefield",
                image_url="https://example.com/p2.jpg",
            ),
            Property(
                property_id="PROP-T3",
                name="Bren Starlight Boulevard",
                location="Sarjapur",
                property_type="Apartment",
                bhk=3,
                price=13900000.0,  # 1.39 Cr
                area=1580.0,
                amenities=["Sports Arena", "Pool"],
                availability="Ready to Move",
                description="Sports township in Sarjapur",
                image_url="https://example.com/p3.jpg",
            ),
            Property(
                property_id="PROP-T4",
                name="Sobha Silicon Oasis Palms",
                location="Electronic City",
                property_type="Apartment",
                bhk=3,
                price=12800000.0,  # 1.28 Cr
                area=1510.0,
                amenities=["Lagoon Pool", "Clubhouse"],
                availability="Ready to Move",
                description="Tropical lagoon homes",
                image_url="https://example.com/p4.jpg",
            ),
            Property(
                property_id="PROP-T5",
                name="Godrej Royale Woods",
                location="Electronic City",
                property_type="Apartment",
                bhk=2,
                price=8200000.0,  # 82 Lakhs
                area=1150.0,
                amenities=["Forest Theme", "Gym"],
                availability="Ready to Move",
                description="2 BHK near IT parks",
                image_url="https://example.com/p5.jpg",
            ),
        ]
        self.db.add_all(props)
        self.db.commit()

        # Disable live Gemini network calls in unit tests for deterministic speed
        self._orig_get_client = gemini_sales_service.get_client
        gemini_sales_service.get_client = lambda: None

        try:
            ist_tz = ZoneInfo("Asia/Kolkata")
        except Exception:
            ist_tz = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
        ist_now = datetime.datetime.now(ist_tz).replace(tzinfo=None, second=0, microsecond=0)
        self.tomorrow = ist_now.date() + datetime.timedelta(days=1)
        self.day2 = ist_now.date() + datetime.timedelta(days=2)

    def tearDown(self):
        gemini_sales_service.get_client = self._orig_get_client
        self.db.close()

    def _start_session(self, language="English"):
        res = self.client.post("/api/calls/start", json={"language": language})
        self.assertEqual(res.status_code, 200)
        return res.json()["session_id"]

    def test_01_multi_requirement_extraction_and_single_match(self):
        sid = self._start_session()
        # Single sentence with name, location, BHK, and budget (only Prestige Willow Park matches <= 1.5 Cr in Whitefield)
        r1 = self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "My name is Kiran, I am looking for a 3 BHK in Whitefield around 1.5 Cr"},
        ).json()
        prof = r1["extracted_profile"]
        self.assertEqual(prof["customer_name"], "Kiran")
        self.assertEqual(prof["location"], "Whitefield")
        self.assertEqual(prof["bhk"], 3)
        self.assertIn("Prestige Willow Park", r1["reply"])
        self.assertIn("one property", r1["reply"].lower())
        self.assertIn("PROP-T1", prof.get("recommended_property_ids", []))

    def test_02_additional_properties_and_budget_negotiation(self):
        sid = self._start_session()
        self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "I am Kiran, looking for 3 BHK in Whitefield around 1.5 Cr"},
        )
        # Ask for additional properties -> should NOT repeat Prestige Willow Park, should suggest +20L Assetz Marq Serenity
        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Any others?"}).json()
        self.assertNotIn("Prestige Willow Park", r2["reply"])
        self.assertIn("Assetz Marq Serenity", r2["reply"])

        # Customer negotiates budget up by 20 lakhs -> preserves name, location, bhk
        r3 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Okay, increase it by 20 lakhs"}).json()
        prof = r3["extracted_profile"]
        self.assertEqual(prof["customer_name"], "Kiran")
        self.assertEqual(prof["location"], "Whitefield")
        self.assertEqual(prof["bhk"], 3)
        self.assertAlmostEqual(prof["budget_num"], 17_000_000.0)

    def test_03_single_preference_change_and_no_match(self):
        sid = self._start_session()
        self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "My name is Meera, 3 BHK in Whitefield under 1.5 Cr"},
        )
        # Change only location to Electronic City
        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "What about Electronic City instead?"}).json()
        prof = r2["extracted_profile"]
        self.assertEqual(prof["customer_name"], "Meera")
        self.assertEqual(prof["bhk"], 3)
        self.assertEqual(prof["location"], "Electronic City")
        self.assertIn("Sobha Silicon Oasis Palms", r2["reply"])

        # Change budget to something with no exact match (e.g. 30 lakhs)
        r3 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Actually my budget is 30 lakhs"}).json()
        self.assertIn("do not have", r3["reply"].lower())

    def test_04_natural_booking_without_and_with_date_time(self):
        sid = self._start_session()
        self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "My name is Arjun, 3 BHK in Whitefield under 1.5 Cr"},
        )
        # Book without date or time -> must ask for date, NOT create appointment yet
        r1 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Book an appointment."}).json()
        self.assertIn("which date", r1["reply"].lower())
        self.assertIsNone(r1["appointment_id"])
        self.assertEqual(self.db.query(Appointment).count(), 0)

        # Date only -> must ask only for time
        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Tomorrow"}).json()
        self.assertIn("what time", r2["reply"].lower())

        # Time provided -> validates slot & asks for phone before creating DB appointment
        r3 = self.client.post(f"/api/calls/{sid}/message", json={"message": "11 AM"}).json()
        self.assertIn("available", r3["reply"].lower())
        self.assertIn("phone number", r3["reply"].lower())
        self.assertEqual(self.db.query(Appointment).count(), 0)

        # Phone -> readback -> confirm -> Email -> readback -> confirm -> CONFIRM_FINAL_BOOKING -> Yes -> DB appointment created!
        r4 = self.client.post(f"/api/calls/{sid}/message", json={"message": "9845012346"}).json()
        self.assertIn("is that correct", r4["reply"].lower())
        r5 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertIn("email", r5["reply"].lower())
        r6 = self.client.post(f"/api/calls/{sid}/message", json={"message": "arjun@example.com"}).json()
        self.assertIn("is that correct", r6["reply"].lower())
        r7 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes"}).json()
        self.assertIsNone(r7["appointment_id"])
        self.assertEqual(r7["extracted_profile"]["conv_state"], "CONFIRM_FINAL_BOOKING")
        self.assertEqual(self.db.query(Appointment).count(), 0)

        r8 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes, confirm it"}).json()
        self.assertIsNotNone(r8["appointment_id"])
        self.assertEqual(self.db.query(Appointment).count(), 1)

    def test_05_unavailable_slot_and_cancellation(self):
        # Pre-book day2 at 11:00 AM
        booked_dt = datetime.datetime.combine(self.day2, datetime.time(11, 0))
        self.db.add(Appointment(
            appointment_id="APT-BUSY1",
            customer_name="Other",
            customer_phone="+91 9911223344",
            property_name="Prestige Willow Park",
            location="Whitefield",
            date_time=booked_dt,
            status="Confirmed",
        ))
        self.db.commit()

        sid = self._start_session()
        self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "My name is Divya, 3 BHK in Whitefield under 1.5 Cr"},
        )
        # Complete booking request on busy slot
        r1 = self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": f"Book a visit for {self.day2.isoformat()} at 11:00 AM"},
        ).json()
        self.assertIn("already booked", r1["reply"].lower())

        # Accept suggested alternative
        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "Yes, that works"}).json()
        self.assertIn("phone number", r2["reply"].lower())

    def test_06_multilingual_context_preservation_and_tts_normalization(self):
        sid = self._start_session()
        self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "My name is Ravi, 3 BHK in Whitefield around 1.5 Cr"},
        )
        # Switch to Telugu mid-conversation
        r_te = self.client.post(
            f"/api/calls/{sid}/message",
            json={"message": "తెలుగులో మాట్లాడండి, సైట్ విజిట్ బుక్ చేయండి"},
        ).json()
        self.assertEqual(r_te["detected_language"], "Telugu")
        prof = r_te["extracted_profile"]
        self.assertEqual(prof["customer_name"], "Ravi")
        self.assertEqual(prof["location"], "Whitefield")
        self.assertEqual(prof["bhk"], 3)

        # TTS normalization check
        spoken = normalize_text_for_tts("Prestige Willow Park is a 3 BHK (1650 sq ft) at ₹1.45 Cr.")
        self.assertIn("1.45 crore rupees", spoken)
        self.assertIn("3 B H K", spoken)
        self.assertIn("square feet", spoken)


if __name__ == "__main__":
    unittest.main(verbosity=2)
