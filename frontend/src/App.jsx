import React, { useState, useEffect } from 'react';
import Sidebar from './components/Sidebar';
import Navbar from './components/Navbar';
import CustomerVoice from './pages/CustomerVoice';
import AdminLogin from './pages/AdminLogin';
import Dashboard from './pages/Dashboard';
import VoiceAgent from './pages/VoiceAgent';
import Properties from './pages/Properties';
import Leads from './pages/Leads';
import Appointments from './pages/Appointments';
import CallHistory from './pages/CallHistory';
import Analytics from './pages/Analytics';
import Settings from './pages/Settings';
import { fetchAdminMe, adminLogout, getAdminToken } from './services/api';

const ADMIN_ROUTES = new Set([
  'dashboard',
  'voice-agent',
  'properties',
  'leads',
  'appointments',
  'calls',
  'analytics',
  'settings',
]);

function getAdminTabFromPath(pathname) {
  if (!pathname.startsWith('/admin')) return null;
  const sub = pathname.replace(/^\/admin\/?/, '').split('/')[0];
  if (!sub) return 'dashboard';
  if (sub === 'login') return 'login';
  if (ADMIN_ROUTES.has(sub)) return sub;
  return 'dashboard';
}

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname || '/');
  const [collapsed, setCollapsed] = useState(false);
  const [selectedPropertyForVisit, setSelectedPropertyForVisit] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [adminUser, setAdminUser] = useState(null);

  const [darkMode, setDarkMode] = useState(() => {
    try {
      const saved = localStorage.getItem('estatevoice_theme');
      if (saved) return saved === 'dark';
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    try {
      if (darkMode) {
        document.documentElement.classList.add('dark');
        localStorage.setItem('estatevoice_theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        localStorage.setItem('estatevoice_theme', 'light');
      }
    } catch {}
  }, [darkMode]);

  useEffect(() => {
    let active = true;
    async function verifyAuth() {
      if (!pathname.startsWith('/admin')) {
        if (active) setAuthChecked(true);
        return;
      }
      const token = getAdminToken();
      if (!token) {
        if (active) {
          setAdminUser(null);
          setAuthChecked(true);
        }
        return;
      }
      const me = await fetchAdminMe();
      if (active) {
        setAdminUser(me);
        setAuthChecked(true);
      }
    }
    verifyAuth();
    return () => { active = false; };
  }, [pathname]);

  function navigate(path) {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
      setPathname(path);
    }
  }

  // Public customer route: ONLY '/'
  if (!pathname.startsWith('/admin')) {
    return <CustomerVoice darkMode={darkMode} setDarkMode={setDarkMode} />;
  }

  const adminTab = getAdminTabFromPath(pathname);

  useEffect(() => {
    if (!authChecked || !pathname.startsWith('/admin')) return;
    if (adminUser && adminTab === 'login') {
      window.history.replaceState({}, '', '/admin/dashboard');
      setPathname('/admin/dashboard');
    } else if (!adminUser && adminTab !== 'login') {
      window.history.replaceState({}, '', '/admin/login');
      setPathname('/admin/login');
    }
  }, [authChecked, adminUser, adminTab, pathname]);

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] flex items-center justify-center text-sm font-mono font-bold">
        Verifying administrator session...
      </div>
    );
  }

  if (adminTab === 'login' || !adminUser) {
    return (
      <AdminLogin
        darkMode={darkMode}
        onLoginSuccess={(data) => {
          setAdminUser({ email: data.email, role: data.role });
          navigate('/admin/dashboard');
        }}
      />
    );
  }

  function handleScheduleVisitFromCard(prop) {
    setSelectedPropertyForVisit(prop);
    navigate('/admin/appointments');
  }

  function handleSetActiveTab(tabId) {
    navigate(`/admin/${tabId}`);
  }

  async function handleLogout() {
    await adminLogout();
    setAdminUser(null);
    navigate('/admin/login');
  }

  const titles = {
    dashboard: 'Executive Dashboard',
    'voice-agent': 'AI Voice Assistant Testing',
    properties: 'Property Portfolio',
    leads: 'Customer Leads CRM',
    appointments: 'Scheduled Property Visits',
    calls: 'Call History & Transcripts',
    analytics: 'Voice & Portfolio Analytics',
    settings: 'Settings & Configuration'
  };

  return (
    <div className={`flex h-screen bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] font-sans overflow-hidden ${darkMode ? 'dark' : ''}`}>
      <Sidebar
        activeTab={adminTab}
        setActiveTab={handleSetActiveTab}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        onLogout={handleLogout}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-transparent">
        <Navbar
          activeTabTitle={titles[adminTab] || 'EstateVoice Admin'}
          darkMode={darkMode}
          setDarkMode={setDarkMode}
        />

        <main className="flex-1 overflow-y-auto">
          {adminTab === 'dashboard' && <Dashboard setActiveTab={handleSetActiveTab} darkMode={darkMode} />}
          {adminTab === 'voice-agent' && <VoiceAgent darkMode={darkMode} />}
          {adminTab === 'properties' && <Properties onScheduleVisit={handleScheduleVisitFromCard} darkMode={darkMode} />}
          {adminTab === 'leads' && <Leads onScheduleVisit={handleScheduleVisitFromCard} darkMode={darkMode} />}
          {adminTab === 'appointments' && <Appointments initialProperty={selectedPropertyForVisit} darkMode={darkMode} />}
          {adminTab === 'calls' && <CallHistory darkMode={darkMode} />}
          {adminTab === 'analytics' && <Analytics darkMode={darkMode} />}
          {adminTab === 'settings' && <Settings darkMode={darkMode} setDarkMode={setDarkMode} />}
        </main>
      </div>
    </div>
  );
}
