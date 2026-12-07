import React, { useState, useEffect } from 'react';
import Sidebar from './components/Sidebar';
import Navbar from './components/Navbar';
import CustomerVoice from './pages/CustomerVoice';
import AdminLogin from './pages/AdminLogin';
import NotFound from './pages/NotFound';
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
  const rest = pathname.replace(/^\/admin\/?/, '');
  if (!rest || rest === 'dashboard' || rest === 'dashboard/') return '/dashboard';
  if (rest === 'login' || rest === 'login/') return '/login';
  return `/dashboard/${rest}`;
}

function matchRoute(pathname) {
  const clean = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
  if (clean === '/') return { type: 'public_voice' };
  if (clean === '/login') return { type: 'login' };
  if (clean === '/dashboard') return { type: 'dashboard', tab: 'dashboard' };
  if (clean.startsWith('/dashboard/')) {
    const rest = clean.slice('/dashboard/'.length);
    if (DASHBOARD_SUBROUTES.has(rest)) {
      return { type: 'dashboard', tab: rest };
    }
    return { type: 'dashboard_not_found' };
  }
  if (clean.startsWith('/admin')) {
    return { type: 'legacy_admin' };
  }
  return { type: 'not_found' };
}

function isProtectedPath(pathname) {
  const m = matchRoute(pathname);
  return m.type === 'login' || m.type === 'dashboard' || m.type === 'dashboard_not_found' || m.type === 'legacy_admin';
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
      if (!isProtectedPath(pathname)) {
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

  const legacyRedirect = normalizeLegacyAdminPath(pathname);
  const route = matchRoute(pathname);

  useEffect(() => {
    if (legacyRedirect) {
      window.history.replaceState({}, '', legacyRedirect);
      setPathname(legacyRedirect);
    }
  }, [legacyRedirect]);

  useEffect(() => {
    if (!authChecked || !isProtectedPath(pathname) || legacyRedirect) return;
    if (adminUser && route.type === 'login') {
      window.history.replaceState({}, '', '/dashboard');
      setPathname('/dashboard');
    } else if (!adminUser && route.type !== 'login') {
      window.history.replaceState({}, '', '/login');
      setPathname('/login');
    }
  }, [authChecked, adminUser, route.type, pathname, legacyRedirect]);

  // Public customer voice assistant: '/'
  if (route.type === 'public_voice') {
    return <CustomerVoice darkMode={darkMode} setDarkMode={setDarkMode} />;
  }

  // Unknown public routes: render custom 404 without redirecting to '/'
  if (route.type === 'not_found') {
    return <NotFound darkMode={darkMode} onBackHome={() => navigate('/')} />;
  }

  if (!authChecked || legacyRedirect) {
    return (
      <div className="min-h-screen bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] flex items-center justify-center text-sm font-mono font-bold">
        Verifying administrator session...
      </div>
    );
  }

  if (route.type === 'login' || !adminUser) {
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

  // Invalid /dashboard/* subroutes (after auth check): render custom 404
  if (route.type === 'dashboard_not_found') {
    return <NotFound darkMode={darkMode} onBackHome={() => navigate('/')} />;
  }

  const activeTab = route.tab;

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
