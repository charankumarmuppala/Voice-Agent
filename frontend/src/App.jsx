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

const DASHBOARD_SUBROUTES = new Set([
  'voice-agent',
  'properties',
  'leads',
  'appointments',
  'calls',
  'analytics',
  'settings',
]);

function normalizeLegacyAdminPath(pathname) {
  if (!pathname.startsWith('/admin')) return null;
  const sub = pathname.replace(/^\/admin\/?/, '').split('/')[0];
  if (!sub || sub === 'dashboard') return '/dashboard';
  if (sub === 'login') return '/login';
  if (DASHBOARD_SUBROUTES.has(sub)) return `/dashboard/${sub}`;
  return '/dashboard';
}

function isProtectedRoute(pathname) {
  return pathname === '/login' || pathname === '/dashboard' || pathname.startsWith('/dashboard/') || pathname.startsWith('/admin');
}

function getDashboardTabFromPath(pathname) {
  if (pathname === '/login') return 'login';
  if (pathname === '/dashboard' || pathname === '/dashboard/') return 'dashboard';
  if (pathname.startsWith('/dashboard/')) {
    const sub = pathname.replace(/^\/dashboard\/?/, '').split('/')[0];
    if (DASHBOARD_SUBROUTES.has(sub)) return sub;
    return 'dashboard';
  }
  return null;
}

export default function App() {
  const [pathname, setPathname] = useState(() => {
    const raw = window.location.pathname || '/';
    const mapped = normalizeLegacyAdminPath(raw);
    if (mapped) {
      window.history.replaceState({}, '', mapped);
      return mapped;
    }
    return raw;
  });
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
    const onPopState = () => {
      const raw = window.location.pathname || '/';
      const mapped = normalizeLegacyAdminPath(raw);
      if (mapped) {
        window.history.replaceState({}, '', mapped);
        setPathname(mapped);
      } else {
        setPathname(raw);
      }
    };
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
      if (!isProtectedRoute(pathname)) {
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

  // Handle legacy /admin/* redirects if navigated programmatically
  const legacyRedirect = normalizeLegacyAdminPath(pathname);
  const activeTab = getDashboardTabFromPath(pathname);

  useEffect(() => {
    if (legacyRedirect) {
      window.history.replaceState({}, '', legacyRedirect);
      setPathname(legacyRedirect);
    }
  }, [legacyRedirect]);

  useEffect(() => {
    if (!authChecked || !isProtectedRoute(pathname) || legacyRedirect) return;
    if (adminUser && activeTab === 'login') {
      window.history.replaceState({}, '', '/dashboard');
      setPathname('/dashboard');
    } else if (!adminUser && activeTab !== 'login') {
      window.history.replaceState({}, '', '/login');
      setPathname('/login');
    }
  }, [authChecked, adminUser, activeTab, pathname, legacyRedirect]);

  // Public customer route: '/'
  if (!isProtectedRoute(pathname)) {
    return <CustomerVoice darkMode={darkMode} setDarkMode={setDarkMode} />;
  }

  if (!authChecked || legacyRedirect) {
    return (
      <div className="min-h-screen bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] flex items-center justify-center text-sm font-mono font-bold">
        Verifying administrator session...
      </div>
    );
  }

  if (activeTab === 'login' || !adminUser) {
    return (
      <AdminLogin
        darkMode={darkMode}
        onLoginSuccess={(data) => {
          setAdminUser({ email: data.email, role: data.role });
          navigate('/dashboard');
        }}
      />
    );
  }

  function handleScheduleVisitFromCard(prop) {
    setSelectedPropertyForVisit(prop);
    navigate('/dashboard/appointments');
  }

  function handleSetActiveTab(tabId) {
    if (tabId === 'dashboard') {
      navigate('/dashboard');
    } else {
      navigate(`/dashboard/${tabId}`);
    }
  }

  async function handleLogout() {
    await adminLogout();
    setAdminUser(null);
    navigate('/login');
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
        activeTab={activeTab}
        setActiveTab={handleSetActiveTab}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        onLogout={handleLogout}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-transparent">
        <Navbar
          activeTabTitle={titles[activeTab] || 'EstateVoice Dashboard'}
          darkMode={darkMode}
          setDarkMode={setDarkMode}
        />

        <main className="flex-1 overflow-y-auto">
          {activeTab === 'dashboard' && <Dashboard setActiveTab={handleSetActiveTab} darkMode={darkMode} />}
          {activeTab === 'voice-agent' && <VoiceAgent darkMode={darkMode} />}
          {activeTab === 'properties' && <Properties onScheduleVisit={handleScheduleVisitFromCard} darkMode={darkMode} />}
          {activeTab === 'leads' && <Leads onScheduleVisit={handleScheduleVisitFromCard} darkMode={darkMode} />}
          {activeTab === 'appointments' && <Appointments initialProperty={selectedPropertyForVisit} darkMode={darkMode} />}
          {activeTab === 'calls' && <CallHistory darkMode={darkMode} />}
          {activeTab === 'analytics' && <Analytics darkMode={darkMode} />}
          {activeTab === 'settings' && <Settings darkMode={darkMode} setDarkMode={setDarkMode} />}
        </main>
      </div>
    </div>
  );
}
