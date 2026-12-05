import React from 'react';
import {
  Home,
  Sparkles,
  Images,
  FlaskConical,
  HelpCircle,
  ArrowLeft,
  CalendarDays,
} from 'lucide-react';

export type PublicTab = 'inicio' | 'servicios' | 'galeria' | 'productos' | 'preguntas';

export interface PublicTabConfig {
  id: PublicTab;
  label: string;
  shortLabel: string;
  hash: string;
}

export const PUBLIC_TABS: PublicTabConfig[] = [
  { id: 'inicio', label: 'Inicio', shortLabel: 'Inicio', hash: '' },
  { id: 'servicios', label: 'Servicios', shortLabel: 'Servicios', hash: '#servicios' },
  { id: 'galeria', label: 'Galería', shortLabel: 'Galería', hash: '#galeria' },
  { id: 'productos', label: 'Productos', shortLabel: 'Productos', hash: '#productos' },
  { id: 'preguntas', label: 'Preguntas', shortLabel: 'Preguntas', hash: '#preguntas' },
];

const TAB_ICONS: Record<PublicTab, React.ComponentType<{ className?: string }>> = {
  inicio: Home,
  servicios: Sparkles,
  galeria: Images,
  productos: FlaskConical,
  preguntas: HelpCircle,
};

interface PublicTopBarProps {
  view: 'home' | 'booking' | 'admin' | 'express';
  activeTab: PublicTab;
  onSelectTab: (tab: PublicTab) => void;
  onStartBooking: () => void;
  onBackFromBooking: () => void;
}

export const PublicTopBar: React.FC<PublicTopBarProps> = ({
  view,
  activeTab,
  onSelectTab,
  onStartBooking,
  onBackFromBooking,
}) => {
  return (
    <header className="sticky top-0 z-40 h-14 md:h-16 bg-night/90 backdrop-blur-xl border-b border-white/[0.07]">
      <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 md:px-10 flex items-center justify-between gap-4 md:gap-8">
        {/* Zone 1: Brand mark (single clickable element) */}
        <button
          type="button"
          onClick={() => onSelectTab('inicio')}
          aria-label="Ir al inicio de LyS Lavados"
          className="flex items-center shrink-0 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-lg py-1"
        >
          <img
            src="./logo.png"
            alt="LyS Lavados"
            className="h-9 md:h-11 w-auto object-contain transition-transform duration-200 hover:scale-[1.03]"
            referrerPolicy="no-referrer"
          />
        </button>

        {/* Zone 2: Desktop 5-tab navigation (clean text links, single line) */}
        <nav
          aria-label="Navegación principal"
          className="hidden md:flex items-center gap-7"
        >
          {PUBLIC_TABS.map((tab) => {
            const isActive = view === 'home' && activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-sm ${
                  isActive
                    ? 'text-white font-semibold'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {tab.label}
                <span
                  aria-hidden="true"
                  className={`absolute left-0 right-0 -bottom-[1px] h-[2px] rounded-full transition-opacity duration-150 ${
                    isActive ? 'bg-emerald-400 opacity-100' : 'opacity-0'
                  }`}
                />
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          {view === 'booking' ? (
            <button
              type="button"
              onClick={onBackFromBooking}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-100 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span>Volver</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onStartBooking}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] text-night text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 transition-all duration-150 cursor-pointer shadow-lg shadow-emerald-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              <CalendarDays className="w-4 h-4 shrink-0" />
              <span>Reservar</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};

interface MobileBottomTabBarProps {
  activeTab: PublicTab;
  onSelectTab: (tab: PublicTab) => void;
}

export const MobileBottomTabBar: React.FC<MobileBottomTabBarProps> = ({
  activeTab,
  onSelectTab,
}) => {
  return (
    <nav
      aria-label="Menú inferior"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-night/95 backdrop-blur-xl border-t border-white/[0.08] pb-[env(safe-area-inset-bottom,0px)]"
    >
      <div className="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
        {PUBLIC_TABS.map((tab) => {
          const Icon = TAB_ICONS[tab.id];
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] min-w-[44px] px-1 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-lg ${
                isActive ? 'text-emerald-400' : 'text-zinc-400 active:text-zinc-200'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-emerald-400"
                />
              )}
              <Icon
                className={`w-[21px] h-[21px] shrink-0 transition-transform duration-150 ${
                  isActive ? 'stroke-[2.3] scale-105' : 'stroke-[1.75]'
                }`}
              />
              <span
                className={`text-[10px] leading-none tracking-tight whitespace-nowrap ${
                  isActive ? 'font-bold text-emerald-400' : 'font-medium text-zinc-400'
                }`}
              >
                {tab.shortLabel}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
