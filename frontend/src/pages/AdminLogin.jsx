import React, { useState } from 'react';
import { Lock, Eye, EyeOff, Building2, AlertCircle, ArrowRight } from 'lucide-react';
import { adminLogin } from '../services/api';

export default function AdminLogin({ onLoginSuccess, darkMode }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await adminLogin(email, password);
      onLoginSuccess(data);
    } catch (err) {
      setError(err.message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={`min-h-screen bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] flex items-center justify-center p-6 ${darkMode ? 'dark' : ''}`}>
      <div className="w-full max-w-md neo-card p-8">
        <div className="flex items-center gap-3 mb-7">
          <div className="w-11 h-11 rounded-md bg-[#FFDE59] flex items-center justify-center border-2 border-[#111111] dark:border-[#E5E5E5] shadow-[2px_2px_0px_#111111] dark:shadow-[2px_2px_0px_#E5E5E5]">
            <Building2 className="w-6 h-6 text-[#111111]" />
          </div>
          <div>
            <h1 className="font-heading text-lg font-black tracking-tight flex items-center gap-1.5">
              DreamSpace Properties
              <span className="neo-badge bg-[#B4A7FF] text-[#111111]">ADMIN</span>
            </h1>
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#111111]/70 dark:text-[#B3B3B3] font-bold">
              Executive Console
            </p>
          </div>
        </div>

        <h2 className="font-heading text-xl font-extrabold mb-1.5">Administrator Sign In</h2>
        <p className="text-xs text-[#111111]/70 dark:text-[#B3B3B3] mb-6">
          Sign in to access CRM leads, appointments, transcripts, analytics, and voice agent controls.
        </p>

        {error && (
          <div className="mb-5 px-4 py-3 rounded-md bg-[#FF8A80]/25 border-2 border-[#111111] dark:border-[#E5E5E5] text-xs font-mono font-bold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block font-mono text-[11px] uppercase font-bold mb-1.5">Admin Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              placeholder="admin@dreamspace.com"
              className="w-full px-4 py-2.5 neo-input text-sm"
            />
          </div>

          <div>
            <label className="block font-mono text-[11px] uppercase font-bold mb-1.5">Password</label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                placeholder="Enter admin password"
                className="w-full px-4 py-2.5 pr-11 neo-input text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-2.5 text-[#111111]/70 dark:text-[#B3B3B3] hover:text-[#111111] dark:hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-2 py-3 px-4 neo-btn neo-btn-yellow text-xs uppercase tracking-wider gap-2 disabled:opacity-50"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>{loading ? 'Verifying...' : 'Sign In to Dashboard'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
