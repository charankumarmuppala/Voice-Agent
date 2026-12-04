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

from app.config import settings
from app.database import Base, get_db
from app.main import app
from app.models import Appointment, CallSession, Lead
from app.services.gemini_service import gemini_sales_service


class TestAdminAuthAndIdentity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.test_db_path = os.path.join(os.path.dirname(__file__), "test_auth_id.db")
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
        self.db.commit()
        self._orig_get_client = gemini_sales_service.get_client
        gemini_sales_service.get_client = lambda: None

    def tearDown(self):
        gemini_sales_service.get_client = self._orig_get_client
        self.db.close()

    def test_01_protected_admin_endpoints_require_auth(self):
        for path in [
            "/api/auth/me",
            "/api/calls",
            "/api/calls/metrics/latency",
            "/api/appointments",
            "/api/leads",
        ]:
            r = self.client.get(path)
            self.assertEqual(r.status_code, 401, f"Expected 401 on {path}, got {r.status_code}")

        # Bad login
        r_bad = self.client.post("/api/auth/login", json={"username": settings.ADMIN_USERNAME, "password": "wrong-password"})
        self.assertEqual(r_bad.status_code, 401)

        # Tampered token
        r_tamper = self.client.get("/api/appointments", headers={"Authorization": "Bearer invalid.token"})
        self.assertEqual(r_tamper.status_code, 401)

        # Valid login
        r_ok = self.client.post("/api/auth/login", json={"username": settings.ADMIN_USERNAME, "password": settings.ADMIN_PASSWORD})
        self.assertEqual(r_ok.status_code, 200)
        token = r_ok.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        for path in ["/api/auth/me", "/api/calls", "/api/calls/metrics/latency", "/api/appointments", "/api/leads"]:
            r = self.client.get(path, headers=headers)
            self.assertEqual(r.status_code, 200, f"Expected 200 on {path}, got {r.status_code}")

    def test_02_reschedule_in_new_session_requires_identity_verification(self):
        try:
            ist_tz = ZoneInfo("Asia/Kolkata")
        except Exception:
            ist_tz = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
        ist_now = datetime.datetime.now(ist_tz).replace(tzinfo=None, second=0, microsecond=0)
        day2 = ist_now.date() + datetime.timedelta(days=2)
        day3 = ist_now.date() + datetime.timedelta(days=3)

        self.db.add(Appointment(
            appointment_id="APT-SEC01",
            customer_name="Neha",
            customer_phone="+91 9845055555",
            customer_email="neha@example.com",
            property_name="Prestige Willow Park",
            location="Whitefield",
            date_time=datetime.datetime.combine(day2, datetime.time(11, 0)),
            status="Confirmed",
            notes="Original session",
        ))
        self.db.commit()

        # Brand-new session (unverified) asks to reschedule
        sid = self.client.post("/api/calls/start", json={"language": "English"}).json()["session_id"]
        r1 = self.client.post(f"/api/calls/{sid}/message", json={"message": "I want to reschedule my appointment"}).json()
        self.assertIn("verify your appointment", r1["reply"].lower())

        # Customer provides registered phone number -> verified & asks when
        r2 = self.client.post(f"/api/calls/{sid}/message", json={"message": "9845055555"}).json()
        self.assertIn("when would you like to reschedule", r2["reply"].lower())

        # Customer provides new date & time -> rescheduled
        r3 = self.client.post(f"/api/calls/{sid}/message", json={"message": f"{day3.isoformat()} at 4:00 PM"}).json()
        self.assertIn("successfully rescheduled", r3["reply"].lower())
        appt = self.db.query(Appointment).filter(Appointment.appointment_id == "APT-SEC01").first()
        self.assertEqual(appt.date_time, datetime.datetime.combine(day3, datetime.time(16, 0)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
