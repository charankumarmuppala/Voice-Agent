import React from 'react';
import { Compass, Home, Building2 } from 'lucide-react';

export default function NotFound({ onBackHome, darkMode }) {
  return (
    <div className={`min-h-screen w-full bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] flex flex-col justify-between p-6 sm:p-10 select-none ${darkMode ? 'dark' : ''}`}>
      {/* Minimal Brand Header */}
      <header className="w-full max-w-5xl mx-auto flex items-center gap-3">
        <div className="w-10 h-10 rounded-md bg-[#FFDE59] flex items-center justify-center border-2 border-[#111111] dark:border-[#E5E5E5] shadow-[2px_2px_0px_#111111] dark:shadow-[2px_2px_0px_#E5E5E5]">
          <Building2 className="w-5 h-5 text-[#111111]" />
        </div>
        <div>
          <div className="font-heading font-black text-base tracking-tight flex items-center gap-1.5">
            DreamSpace Properties
            <span className="neo-badge bg-[#B4A7FF] text-[#111111]">AI</span>
          </div>
          <div className="font-mono text-[10px] uppercase tracking-wider text-[#111111]/70 dark:text-[#B3B3B3] font-bold">
            EstateVoice Assistant
          </div>
        </div>
      </header>

      {/* Center 404 Neo-Brutalist Card */}
      <main className="flex-1 flex items-center justify-center py-10">
        <div className="w-full max-w-lg neo-card bg-[#FFFFFF] dark:bg-[#1E1E1E] p-8 sm:p-10 text-center border-2 border-[#111111] dark:border-[#E5E5E5] shadow-[6px_6px_0px_#111111] dark:shadow-[6px_6px_0px_#E5E5E5]">
          {/* Subtle Animated Illustration */}
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-md bg-[#FFDE59] border-2 border-[#111111] shadow-[4px_4px_0px_#111111] mb-6 animate-bounce" style={{ animationDuration: '2.6s' }}>
            <Compass className="w-10 h-10 text-[#111111]" />
          </div>

          <div className="font-heading font-black text-7xl sm:text-8xl tracking-tighter leading-none text-[#111111] dark:text-[#FFDE59] drop-shadow-[3px_3px_0px_#FFDE59] dark:drop-shadow-[3px_3px_0px_#111111]">
            404
          </div>

          <h1 className="font-heading font-extrabold text-2xl sm:text-3xl mt-4 tracking-tight text-[#111111] dark:text-[#F5F5F5]">
            Oops! You&apos;ve lost your way.
          </h1>

          <p className="font-sans text-sm sm:text-base text-[#111111]/75 dark:text-[#B3B3B3] mt-3 max-w-md mx-auto">
            The page you&apos;re looking for doesn&apos;t exist or may have been moved.
          </p>

          <div className="mt-8">
            <button
              onClick={onBackHome}
              className="neo-btn neo-btn-yellow px-7 py-3.5 text-xs sm:text-sm uppercase tracking-wider gap-2.5"
            >
              <Home className="w-4 h-4" />
              <span>Back to Home</span>
            </button>
          </div>
        </div>
      </main>

      <footer className="text-center font-mono text-[11px] uppercase tracking-wider text-[#111111]/60 dark:text-[#A3A3A3] font-bold">
        Error 404 • DreamSpace Properties
      </footer>
    </div>
  );
}
