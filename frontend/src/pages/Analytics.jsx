import React, { useEffect, useState } from 'react';
import { Activity, PhoneCall, Building2, CalendarCheck, Gauge } from 'lucide-react';
import { fetchCalls, fetchPropertyStats, fetchAppointments, fetchLatencyMetrics } from '../services/api';

export default function Analytics() {
  const [stats, setStats] = useState(null);
  const [calls, setCalls] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [latency, setLatency] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [s, c, a, l] = await Promise.all([
          fetchPropertyStats().catch(() => null),
          fetchCalls(1, 50).catch(() => []),
          fetchAppointments().catch(() => []),
          fetchLatencyMetrics().catch(() => null),
        ]);
        if (!active) return;
        setStats(s);
        setCalls(Array.isArray(c) ? c : []);
        setAppointments(Array.isArray(a) ? a : []);
        setLatency(l);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, []);

  if (loading) {
    return (
      <div className="p-8 font-mono text-sm font-bold text-[#111111] dark:text-[#F5F5F5]">
        Loading analytics...
      </div>
    );
  }

  const completedCalls = calls.filter((c) => c.status === 'completed').length;
  const confirmedAppts = appointments.filter((a) => a.status !== 'Cancelled').length;

  return (
    <div className="p-6 sm:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="neo-card bg-[#FFFDF5] dark:bg-[#181818] p-5 border-2 border-[#111111] dark:border-[#E5E5E5]">
          <div className="flex items-center justify-between text-xs font-mono uppercase font-bold mb-2">
            <span>Total Calls</span>
            <PhoneCall className="w-4 h-4" />
          </div>
          <div className="text-3xl font-black">{calls.length}</div>
          <div className="text-xs text-neutral-500 mt-1">{completedCalls} completed</div>
        </div>

        <div className="neo-card bg-[#FFFDF5] dark:bg-[#181818] p-5 border-2 border-[#111111] dark:border-[#E5E5E5]">
          <div className="flex items-center justify-between text-xs font-mono uppercase font-bold mb-2">
            <span>Active Visits</span>
            <CalendarCheck className="w-4 h-4" />
          </div>
          <div className="text-3xl font-black">{confirmedAppts}</div>
          <div className="text-xs text-neutral-500 mt-1">Verified DB bookings</div>
        </div>

        <div className="neo-card bg-[#FFFDF5] dark:bg-[#181818] p-5 border-2 border-[#111111] dark:border-[#E5E5E5]">
          <div className="flex items-center justify-between text-xs font-mono uppercase font-bold mb-2">
            <span>Portfolio Size</span>
            <Building2 className="w-4 h-4" />
          </div>
          <div className="text-3xl font-black">{stats?.total_properties ?? 0}</div>
          <div className="text-xs text-neutral-500 mt-1">{stats?.locations_count ?? 0} Bangalore zones</div>
        </div>

        <div className="neo-card bg-[#FFFDF5] dark:bg-[#181818] p-5 border-2 border-[#111111] dark:border-[#E5E5E5]">
          <div className="flex items-center justify-between text-xs font-mono uppercase font-bold mb-2">
            <span>Median Backend</span>
            <Gauge className="w-4 h-4" />
          </div>
          <div className="text-3xl font-black">
            {latency?.backend_turn?.median_ms != null ? `${latency.backend_turn.median_ms} ms` : '—'}
          </div>
          <div className="text-xs text-neutral-500 mt-1">
            {latency?.backend_turn?.count ? `${latency.backend_turn.count} recorded turns` : 'No turns recorded yet'}
          </div>
        </div>
      </div>

      <div className="neo-card bg-[#FFFDF5] dark:bg-[#181818] p-6 border-2 border-[#111111] dark:border-[#E5E5E5]">
        <h3 className="font-heading font-black text-base uppercase tracking-tight mb-4 flex items-center gap-2">
          <Activity className="w-4 h-4" />
          Real-Time Voice Pipeline Latency (Measured)
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono">
          {[
            { label: 'Backend Turn (/message)', data: latency?.backend_turn },
            { label: 'ElevenLabs TTFA (/tts/stream)', data: latency?.tts_first_byte },
            { label: 'ElevenLabs Total Stream', data: latency?.tts_total },
          ].map((row) => (
            <div key={row.label} className="p-4 rounded-md border-2 border-[#111111] dark:border-[#E5E5E5] bg-white dark:bg-[#1E1E1E]">
              <div className="font-black uppercase mb-2">{row.label}</div>
              <div>Samples: {row.data?.count ?? 0}</div>
              <div>Average: {row.data?.avg_ms != null ? `${row.data.avg_ms} ms` : '—'}</div>
              <div>Median: {row.data?.median_ms != null ? `${row.data.median_ms} ms` : '—'}</div>
              <div>P95: {row.data?.p95_ms != null ? `${row.data.p95_ms} ms` : '—'}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
