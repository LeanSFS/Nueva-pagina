/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Calendar,
  Clock,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  MapPin,
  Home,
  Sparkles,
  MessageCircle,
  Camera,
  HelpCircle,
  Wrench,
  Layers,
  X,
  Eye,
  EyeOff,
  Loader2,
  ArrowRight,
  Zap,
  Lock,
  Building2,
} from 'lucide-react';
import { ABONO_MENSUAL } from './constants.ts';
import {
  AvailabilitySnapshot,
  BookingModality,
  CatalogSnapshot,
  OFFICIAL_WHATSAPP_DISPLAY,
  TALLER_SHORT_ADDRESS,
  buildWhatsAppUrl,
  computeCalendarDaysFromSnapshot,
  formatARS,
  formatDateLongEsAR,
  formatDuration,
  getInitialCatalogSync,
  getServicePriceForVehicle,
  resolveDomicilioViatico,
} from './services/bookingEngine.ts';
import type { GalleryPhoto } from './services/firestoreService.ts';

// Lazy-loaded heavy modules — never downloaded on initial portada paint
const BookingWizard = React.lazy(() => import('./components/BookingWizard.tsx'));
const TurnoExpress = React.lazy(() => import('./components/TurnoExpress.tsx'));
const GoogleReviewsCarousel = React.lazy(() => import('./components/GoogleReviewsCarousel.tsx'));
const AdminCaja = React.lazy(() => import('./components/AdminCaja.tsx'));
const EmpresasSection = React.lazy(() => import('./components/EmpresasSection.tsx'));

type AppView = 'home' | 'booking' | 'express' | 'admin';
type HomeTab = 'inicio' | 'servicios' | 'galeria' | 'abono' | 'preguntas' | 'empresas';

const FAQ_ITEMS = [
  {
    question: '¿Cómo funciona el lavado y detailing a domicilio en Cipolletti?',
    answer:
      'Voy hasta tu casa o trabajo en Cipolletti con mis propias máquinas, hidrolavadora y productos profesionales. Solo necesitás tener una canilla de agua y un enchufe cerca del vehículo. El valor del viático se muestra siempre desglosado antes de reservar.',
  },
  {
    question: '¿También puedo llevar el vehículo a su domicilio?',
    answer: `Sí. Si preferís traerlo, podés dejarlo con turno previo en nuestro domicilio en ${TALLER_SHORT_ADDRESS}, sin viático de traslado.`,
  },
  {
    question: '¿Qué incluye el Lavado Full y cuánto dura?',
    answer:
      'El Lavado Full combina Lavado Exterior (espuma activa pH neutro, llantas, pasaruedas, secado técnico sin rayas y cera hidrofóbica) + Detallado Interior (aspirado profundo, consola, rejillas, plásticos con protección UV sin siliconas grasosas y vidrios). Dura aproximadamente 2 horas.',
  },
  {
    question: '¿Cuánto demora un Interior Completo con tapizados de tela?',
    answer:
      'El Interior Completo de Tela (detallado interior + limpieza de techo + inyección y extracción profunda de butacas) dura aproximadamente 4 h 45 min. El calendario solo te ofrece horarios donde entra el trabajo completo sin cortarse por el cierre.',
  },
  {
    question: '¿Cómo funciona el Abono Mensual a domicilio?',
    answer:
      'Incluye 2 visitas al mes en tu domicilio en Cipolletti: una visita de Lavado Full a fondo y, a los 15 días, un Mantenimiento Exterior. Los viáticos están 100% bonificados y dejás tus días fijos reservados mes a mes.',
  },
  {
    question: '¿Qué medios de pago aceptan?',
    answer: 'Podés abonar en efectivo, transferencia bancaria o Mercado Pago al finalizar el servicio.',
  },
];

function isAdminPath(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase();
  return p.startsWith('/admin') || window.location.hash.toLowerCase() === '#admin';
}

function isExpressPath(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase();
  return p.startsWith('/turnoexpress') || window.location.hash.toLowerCase() === '#turnoexpress';
}

function readModalityFromUrl(): BookingModality | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const params = new URLSearchParams(window.location.search);
    const mod = (params.get('modalidad') || '').toLowerCase();
    if (mod === 'domicilio' || params.get('domicilio') === '1' || window.location.hash.toLowerCase().includes('domicilio')) {
      return 'domicilio';
    }
    if (mod === 'taller') return 'taller';
  } catch {}
  return undefined;
}

export default function App() {
  const [view, setView] = useState<AppView>(() => {
    if (isExpressPath()) return 'express';
    if (isAdminPath()) return 'admin';
    return 'home';
  });
  const [activeTab, setActiveTab] = useState<HomeTab>('inicio');
  const [wizardPreselect, setWizardPreselect] = useState<string[] | undefined>(undefined);
  const [wizardModality, setWizardModality] = useState<BookingModality | undefined>(() => readModalityFromUrl());

  // Instant synchronous catalog from memory/localStorage -> UI usable on frame 0
  const [catalog, setCatalog] = useState<CatalogSnapshot>(() => getInitialCatalogSync());
  const [availability, setAvailability] = useState<AvailabilitySnapshot | null>(null);

  // Lazy gallery & lazy below-the-fold sections
  const [galleryPhotos, setGalleryPhotos] = useState<GalleryPhoto[]>([]);
  const [galleryLoaded, setGalleryLoaded] = useState(false);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [showReviews, setShowReviews] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  // Admin auth (preserved intact)
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('lys_admin_auth') === 'true' || sessionStorage.getItem('lys_admin_auth') === 'true';
    } catch {
      return false;
    }
  });
  const [showPasswordPrompt, setShowPasswordPrompt] = useState<boolean>(() => isAdminPath() && !isAdminAuthenticated);
  const [adminPassword, setAdminPassword] = useState('');
  const [passwordError, setPasswordError] = useState(false);
  const [showPasswordText, setShowPasswordText] = useState(false);

  const reviewsSentinelRef = useRef<HTMLDivElement | null>(null);
  const gallerySentinelRef = useRef<HTMLDivElement | null>(null);

  // Parallel catalog & bounded 14-day availability refresh AFTER hero LCP paint
  // (keeps Firebase SDK completely out of the critical portada render path and
  // avoids contending with the hero image on slow mobile links)
  useEffect(() => {
    let active = true;
    let unsubAvailability: (() => void) | null = null;

    const timer = setTimeout(() => {
      if (!active) return;
      Promise.all([
        import('./services/catalogCache.ts'),
        import('./services/availabilityService.ts'),
      ])
        .then(([catalogMod, availabilityMod]) => {
          if (!active) return;
          catalogMod.loadCatalog(false).then((snap) => {
            if (active) setCatalog(snap);
          });
          unsubAvailability = availabilityMod.subscribeAvailability(
            (snap) => {
              if (active) setAvailability(snap);
            },
            { enablePolling: false, immediateFetch: true }
          );
        })
        .catch(() => null);
    }, 450);

    const onCatalogUpdated = () => {
      import('./services/catalogCache.ts')
        .then((mod) => mod.loadCatalog(true))
        .then((snap) => {
          if (active) setCatalog(snap);
        })
        .catch(() => null);
    };
    window.addEventListener('lys_catalog_updated', onCatalogUpdated);

    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('lys_catalog_updated', onCatalogUpdated);
      if (unsubAvailability) unsubAvailability();
    };
  }, []);

  // History navigation support
  useEffect(() => {
    const onUrlChange = () => {
      if (isExpressPath()) setView('express');
      else if (isAdminPath()) {
        setView('admin');
        if (!isAdminAuthenticated) setShowPasswordPrompt(true);
      } else {
        setView('home');
      }
    };
    window.addEventListener('popstate', onUrlChange);
    window.addEventListener('hashchange', onUrlChange);
    return () => {
      window.removeEventListener('popstate', onUrlChange);
      window.removeEventListener('hashchange', onUrlChange);
    };
  }, [isAdminAuthenticated]);

  // Lazy-load gallery ONLY when user opens Galería tab or scrolls near gallery preview
  const ensureGalleryLoaded = useCallback(() => {
    if (galleryLoaded || galleryLoading) return;
    setGalleryLoading(true);
    import('./services/catalogCache.ts')
      .then((mod) => mod.loadGallery(false))
      .then((photos) => {
        setGalleryPhotos(photos);
        setGalleryLoaded(true);
      })
      .catch(() => null)
      .finally(() => setGalleryLoading(false));
  }, [galleryLoaded, galleryLoading]);

  useEffect(() => {
    if (activeTab === 'galeria') {
      ensureGalleryLoaded();
    }
  }, [activeTab, ensureGalleryLoaded]);

  useEffect(() => {
    if (view !== 'home' || activeTab !== 'inicio') return;
    if (typeof IntersectionObserver === 'undefined') {
      setShowReviews(true);
      ensureGalleryLoaded();
      return;
    }

    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === reviewsSentinelRef.current) {
            setShowReviews(true);
          } else if (entry.target === gallerySentinelRef.current) {
            ensureGalleryLoaded();
          }
        }
      },
      { rootMargin: '250px 0px' }
    );

    if (reviewsSentinelRef.current) obs.observe(reviewsSentinelRef.current);
    if (gallerySentinelRef.current) obs.observe(gallerySentinelRef.current);
    return () => obs.disconnect();
  }, [view, activeTab, ensureGalleryLoaded]);

  // Prefetch BookingWizard chunk when idle so clicking "Ver precio y horarios" is instantaneous
  useEffect(() => {
    if (view !== 'home') return;
    const timer = setTimeout(() => {
      import('./components/BookingWizard.tsx').catch(() => null);
    }, 1800);
    return () => clearTimeout(timer);
  }, [view]);

  const openCotizador = useCallback(
    (opts?: { modalidad?: BookingModality; serviceIds?: string[] }) => {
      setWizardModality(opts?.modalidad ?? readModalityFromUrl());
      setWizardPreselect(opts?.serviceIds);
      setView('booking');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    []
  );

  const openExpress = useCallback(() => {
    if (window.location.pathname !== '/turnoexpress') {
      window.history.pushState(null, '', '/turnoexpress');
    }
    setView('express');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const goHome = useCallback((tab: HomeTab = 'inicio') => {
    if (window.location.pathname !== '/') {
      window.history.pushState(null, '', '/');
    }
    setActiveTab(tab);
    setView('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleOpenAdmin = useCallback(() => {
    if (isAdminAuthenticated) {
      if (window.location.pathname !== '/admin') {
        window.history.pushState(null, '', '/admin');
      }
      setView('admin');
    } else {
      setPasswordError(false);
      setAdminPassword('');
      setShowPasswordPrompt(true);
    }
  }, [isAdminAuthenticated]);

  const handleAdminLoginSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = adminPassword.trim().toLowerCase();
    if (clean === 'lys' || clean === 'lys lavados' || clean === 'admin') {
      setIsAdminAuthenticated(true);
      try {
        localStorage.setItem('lys_admin_auth', 'true');
        sessionStorage.setItem('lys_admin_auth', 'true');
      } catch {}
      setShowPasswordPrompt(false);
      setPasswordError(false);
      setAdminPassword('');
      if (window.location.pathname !== '/admin') {
        window.history.pushState(null, '', '/admin');
      }
      setView('admin');
    } else {
      setPasswordError(true);
    }
  };

  // Next available slot summary for Portada (computed via shared engine)
  const nextAvailableSlot = useMemo(() => {
    if (!availability || !availability.ok) return null;
    const days = computeCalendarDaysFromSnapshot({
      snapshot: availability,
      workDurationMinutes: 120,
      modalidad: catalog.domicilioConfig.enabled ? 'domicilio' : 'taller',
      domicilioConfig: catalog.domicilioConfig,
    });
    const first = days.find((d) => d.slots.length > 0);
    if (!first) return null;
    return {
      dateFormatted: formatDateLongEsAR(first.str),
      firstTime: first.slots[0],
      slotsCount: first.slots.length,
    };
  }, [availability, catalog.domicilioConfig]);

  // Live Lavado Full starting price from catalog (exact sum of Exterior + Interior)
  const lavadoFullAutoPrice = useMemo(() => {
    const ext = catalog.services.find((s) => s.id === 'lavado_exterior');
    const int = catalog.services.find((s) => s.id === 'detallado_interior');
    return getServicePriceForVehicle(ext, 'auto') + getServicePriceForVehicle(int, 'auto');
  }, [catalog.services]);

  const domicilioViatico = resolveDomicilioViatico('domicilio', catalog.domicilioConfig);
  const visibleServices = useMemo(
    () => catalog.services.filter((s) => !s.isHidden),
    [catalog.services]
  );

  // Direct WhatsApp help link using centralized international phone
  const helpWhatsAppUrl = useMemo(
    () =>
      buildWhatsAppUrl(
        'Hola LyS Lavados! Quiero hacer una consulta sobre lavado y detailing en Cipolletti.',
        catalog.domicilioConfig.whatsappHelpPhone
      ),
    [catalog.domicilioConfig.whatsappHelpPhone]
  );

  if (view === 'admin') {
    return (
      <React.Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[#060606] text-emerald-500">
            <Loader2 className="w-8 h-8 animate-spin" />
          </div>
        }
      >
        <AdminCaja
          onBack={() => goHome('inicio')}
          isPasswordAuthenticated={isAdminAuthenticated}
          onLogout={() => {
            setIsAdminAuthenticated(false);
            try {
              localStorage.removeItem('lys_admin_auth');
              sessionStorage.removeItem('lys_admin_auth');
            } catch {}
            goHome('inicio');
          }}
        />
      </React.Suspense>
    );
  }

  if (view === 'express') {
    return (
      <React.Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[#060606] text-emerald-500">
            <Loader2 className="w-8 h-8 animate-spin" />
          </div>
        }
      >
        <TurnoExpress onBack={() => goHome('inicio')} />
      </React.Suspense>
    );
  }

  return (
    <div className="min-h-screen bg-[#060606] text-white font-sans antialiased selection:bg-emerald-500 selection:text-zinc-950 pb-20 md:pb-8">
      {/* Top Navigation Bar — crisp 12 kB WebP logo, zero heavy blur on mobile */}
      <header className="sticky top-0 z-40 bg-[#060606]/95 border-b border-white/[0.08]">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => goHome('inicio')}
            className="flex items-center gap-2 cursor-pointer shrink-0"
            aria-label="Ir al inicio de LyS Lavados"
          >
            <picture>
              <source
                type="image/webp"
                srcSet="/logo-nav-1x.webp 1x, /logo-nav-2x.webp 2x, /logo-nav-3x.webp 3x"
              />
              <img
                src="/logo-nav.png"
                alt="LyS Lavados"
                width={105}
                height={60}
                className="h-11 w-auto object-contain"
              />
            </picture>
          </button>

          {/* Desktop Tabs */}
          <nav className="hidden md:flex items-center gap-1" aria-label="Secciones principales">
            {(
              [
                { id: 'inicio', label: 'Inicio' },
                { id: 'servicios', label: 'Servicios' },
                { id: 'galeria', label: 'Galería' },
                { id: 'abono', label: 'Abono' },
                { id: 'preguntas', label: 'Preguntas' },
              ] as { id: HomeTab; label: string }[]
            ).map((tab) => {
              const active = view === 'home' && activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => goHome(tab.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'text-zinc-300 hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Empresas B2B button + ultra-discreet 1-tap Admin lock */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => goHome('empresas')}
              className={`px-3.5 py-2 rounded-xl border font-display font-bold text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                view === 'home' && activeTab === 'empresas'
                  ? 'bg-emerald-500 border-emerald-400 text-zinc-950 font-black shadow-lg shadow-emerald-500/20'
                  : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/35 text-emerald-400'
              }`}
            >
              <Building2 className="w-4 h-4 shrink-0" />
              <span>Empresas</span>
            </button>
            <button
              type="button"
              onClick={handleOpenAdmin}
              aria-label="Acceso administrador"
              title="Panel Admin"
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                isAdminAuthenticated
                  ? 'bg-emerald-500/10 border border-emerald-500/25 text-emerald-400/80 hover:bg-emerald-500/20'
                  : 'text-zinc-700/70 hover:text-zinc-400'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main>
        {view === 'booking' ? (
          <React.Suspense
            fallback={
              <div className="max-w-3xl mx-auto px-4 py-16 flex flex-col items-center justify-center gap-3 text-zinc-400">
                <Loader2 className="w-7 h-7 text-emerald-400 animate-spin" />
                <span className="text-xs font-semibold">Cargando cotizador...</span>
              </div>
            }
          >
            <BookingWizard
              catalog={catalog}
              initialModality={wizardModality}
              preselectedServiceIds={wizardPreselect}
              onClose={() => goHome('inicio')}
            />
          </React.Suspense>
        ) : (
          <>
            {/* ==================== TAB: INICIO ==================== */}
            {activeTab === 'inicio' && (
              <div className="space-y-12 sm:space-y-16">
                {/* HERO — Mobile-first above-the-fold clarity */}
                <section className="max-w-5xl mx-auto px-4 pt-5 sm:pt-10">
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-center">
                    <div className="lg:col-span-6 space-y-4">
                      <div className="inline-flex items-center gap-2 text-xs font-bold text-emerald-400 uppercase tracking-wider">
                        <MapPin className="w-3.5 h-3.5" />
                        <span>Cipolletti, Río Negro</span>
                      </div>

                      <h1 className="text-3xl sm:text-5xl font-display font-black tracking-tight leading-[1.08] text-white">
                        Lavado y detailing a domicilio en Cipolletti
                      </h1>

                      <p className="text-sm sm:text-base text-zinc-200 leading-relaxed">
                        Llevo mis máquinas y productos profesionales; solo necesitás{' '}
                        <strong className="text-white">canilla y enchufe</strong> cerca del vehículo.
                      </p>

                      {/* Primary + Express CTAs */}
                      <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => openCotizador()}
                          className="w-full sm:w-auto px-6 py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] text-zinc-950 font-display font-black text-base uppercase tracking-wide flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-colors cursor-pointer"
                        >
                          Ver precio y horarios
                          <ChevronRight className="w-5 h-5" />
                        </button>

                        <button
                          type="button"
                          onClick={openExpress}
                          className="w-full sm:w-auto px-5 py-4 rounded-2xl bg-zinc-900 hover:bg-zinc-800 border border-white/15 text-white font-display font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                        >
                          <Zap className="w-4 h-4 text-emerald-400" />
                          Turno Express
                        </button>
                      </div>

                      {/* Visible drop-off option & live next slot */}
                      <div className="pt-1 space-y-2 text-xs text-zinc-300">
                        <div className="flex items-start gap-2">
                          <MapPin className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                          <span>
                            ¿Preferís traerlo? También podés traer tu vehículo a nuestro domicilio en{' '}
                            <strong className="text-white">{TALLER_SHORT_ADDRESS}</strong> (sin viático).
                          </span>
                        </div>

                        {nextAvailableSlot && (
                          <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                            <Calendar className="w-4 h-4 shrink-0" />
                            <span>
                              Próximo turno disponible: {nextAvailableSlot.dateFormatted} a las{' '}
                              {nextAvailableSlot.firstTime} hs
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Real LyS Detailing Hero Photo (19–41 kB responsive WebP, explicit dimensions -> 0 CLS!) */}
                    <div className="lg:col-span-6">
                      <figure className="rounded-3xl overflow-hidden border border-white/10 bg-zinc-900 shadow-2xl shadow-black/50">
                        <div className="aspect-[800/708] bg-zinc-950">
                          <picture>
                            <source
                              type="image/webp"
                              srcSet="/hero-480.webp?v=2 480w, /hero-800.webp?v=2 800w, /hero-1024.webp?v=2 1024w"
                              sizes="(max-width: 640px) 100vw, (max-width: 1024px) 92vw, 540px"
                            />
                            <img
                              src="/assets/aistudio/image_10f4e38c.png"
                              alt="Detallado interior real de LyS Lavados en Cipolletti con acabado satinado original"
                              width={800}
                              height={708}
                              fetchPriority="high"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          </picture>
                        </div>
                        <figcaption className="bg-zinc-950/95 border-t border-white/[0.08] px-4 py-3.5 space-y-2">
                          <p className="text-xs sm:text-sm font-display font-bold text-white leading-snug">
                            “La diferencia no está en lavar rápido, está en los detalles que nadie mira.”
                          </p>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                            <span className="font-bold text-emerald-400 flex items-center gap-1.5">
                              <Home className="w-3.5 h-3.5 shrink-0" />
                              Domicilio:{' '}
                              {domicilioViatico === 0
                                ? 'viático $0'
                                : `viático ${formatARS(domicilioViatico)}`}
                            </span>
                            <span className="font-semibold text-zinc-300">Lavado Full ~2 hs</span>
                          </div>
                        </figcaption>
                      </figure>
                    </div>
                  </div>
                </section>

                {/* 2. QUÉ INCLUYE EL LAVADO FULL */}
                <section className="max-w-5xl mx-auto px-4 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                    <div>
                      <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
                        Servicio más elegido
                      </span>
                      <h2 className="text-2xl sm:text-3xl font-display font-black text-white mt-1">
                        ¿Qué incluye el Lavado Full?
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => goHome('servicios')}
                      className="text-xs font-bold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 self-start sm:self-auto cursor-pointer"
                    >
                      Ver todos los servicios <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="rounded-3xl bg-zinc-900/75 border border-white/10 p-5 sm:p-7 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                    <div className="md:col-span-7 space-y-4">
                      <p className="text-sm text-zinc-300 leading-relaxed">
                        Pensado para dejar tu auto limpio por fuera y por dentro en una sola visita de{' '}
                        <strong className="text-white">2 horas aproximadas</strong>, cuidando la pintura sin rayas.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm text-zinc-200">
                        {[
                          'Pre-lavado con Snow Foam pH neutro',
                          'Limpieza de llantas, cubiertas y pasaruedas',
                          'Secado técnico sin rayas + cera hidrofóbica',
                          'Aspirado profundo de butacas, pisos y baúl',
                          'Detallado de consola y rejillas con protección UV',
                          'Limpieza de vidrios por dentro y por fuera',
                        ].map((item) => (
                          <div key={item} className="flex items-start gap-2">
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                            <span>{item}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="md:col-span-5 rounded-2xl bg-zinc-950 border border-emerald-500/25 p-5 space-y-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                          Auto desde
                        </span>
                        <span className="text-3xl font-display font-black text-emerald-400">
                          {formatARS(lavadoFullAutoPrice)}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 leading-snug">
                        Incluye Lavado Exterior + Detallado Interior completos en una sola visita. También hacemos tapizados de tela, cuero y techo.
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          openCotizador({ serviceIds: ['lavado_exterior', 'detallado_interior'] })
                        }
                        className="w-full py-3.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs sm:text-sm uppercase tracking-wide flex items-center justify-center gap-2 cursor-pointer transition-colors"
                      >
                        Cotizar Lavado Full
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </section>

                {/* 3. EJEMPLOS REALES DE TRABAJOS (Lazy-loaded via IntersectionObserver) */}
                <section ref={gallerySentinelRef} className="max-w-5xl mx-auto px-4 space-y-4">
                  <div className="flex items-end justify-between gap-3">
                    <div>
                      <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
                        Resultados reales
                      </span>
                      <h2 className="text-2xl sm:text-3xl font-display font-black text-white mt-1">
                        Trabajos en Cipolletti
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => goHome('galeria')}
                      className="text-xs font-bold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      Ver galería <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>

                  {galleryPhotos.length > 0 ? (
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                      {galleryPhotos.slice(0, 6).map((photo) => (
                        <figure
                          key={photo.id}
                          className="rounded-2xl overflow-hidden bg-zinc-900 border border-white/10 aspect-[4/3] relative"
                        >
                          <img
                            src={photo.url}
                            alt={photo.title || 'Trabajo realizado por LyS Lavados'}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                          {photo.title && (
                            <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-3 py-2 text-[11px] font-bold text-white truncate">
                              {photo.title}
                            </figcaption>
                          )}
                        </figure>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="rounded-2xl overflow-hidden border border-white/10 bg-zinc-900 aspect-[4/3]">
                        <picture>
                          <source type="image/webp" srcSet="/hero-480.webp?v=2 480w, /hero-800.webp?v=2 800w" sizes="(max-width: 640px) 100vw, 480px" />
                          <img
                            src="/assets/aistudio/image_10f4e38c.png"
                            alt="Detallado interior artesanal de LyS Lavados en Cipolletti"
                            loading="lazy"
                            decoding="async"
                            width={800}
                            height={708}
                            className="w-full h-full object-cover"
                          />
                        </picture>
                      </div>
                      <div className="rounded-2xl overflow-hidden border border-white/10 bg-zinc-900 aspect-[4/3]">
                        <picture>
                          <source type="image/webp" srcSet="/promo-480.webp 480w, /promo-800.webp 800w" sizes="(max-width: 640px) 100vw, 480px" />
                          <img
                            src="/promo-800.jpg"
                            alt="Servicio a domicilio LyS Lavados Cipolletti"
                            loading="lazy"
                            decoding="async"
                            width={800}
                            height={800}
                            className="w-full h-full object-cover"
                          />
                        </picture>
                      </div>
                    </div>
                  )}
                </section>

                {/* 4. OPINIONES DE CLIENTES (Lazy-loaded) */}
                <section ref={reviewsSentinelRef} className="max-w-5xl mx-auto px-4">
                  {showReviews ? (
                    <React.Suspense
                      fallback={
                        <div className="h-44 rounded-3xl bg-zinc-900/50 border border-white/[0.06] animate-pulse" />
                      }
                    >
                      <GoogleReviewsCarousel />
                    </React.Suspense>
                  ) : (
                    <div className="h-44 rounded-3xl bg-zinc-900/40 border border-white/[0.06]" />
                  )}
                </section>

                {/* 5. ABONO MENSUAL DE MANTENIMIENTO (3 tarjetas visibles sin selector) */}
                <section className="max-w-5xl mx-auto px-4 space-y-5">
                  <div className="space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-emerald-400">
                      <Sparkles className="w-3.5 h-3.5" /> Abono Mensual a Domicilio
                    </span>
                    <h2 className="text-2xl sm:text-3xl font-display font-black text-white leading-tight">
                      Tu vehículo siempre impecable con 2 visitas por mes
                    </h2>
                    <p className="text-sm text-zinc-300 leading-relaxed max-w-2xl">
                      Incluye <strong className="text-white">1 Lavado Full a fondo</strong> y a los 15 días{' '}
                      <strong className="text-white">1 Mantenimiento Exterior</strong> en tu domicilio en Cipolletti. Viáticos bonificados y horarios fijos reservados.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {(['auto', 'suv', 'pickup'] as const).map((key) => {
                      const plan = ABONO_MENSUAL[key];
                      const planWhatsAppUrl = buildWhatsAppUrl(
                        [
                          'Hola LyS Lavados! Quiero consultar por el Abono Mensual a domicilio en Cipolletti.',
                          `• Vehículo: ${plan.name}`,
                          `• Plan: 2 visitas al mes (1 Lavado Full + 1 Exterior quincenal)`,
                          `• Valor mensual: ${formatARS(plan.price)} (viáticos bonificados)`,
                        ].join('\n'),
                        catalog.domicilioConfig.whatsappHelpPhone
                      );
                      return (
                        <div
                          key={key}
                          className="rounded-2xl bg-zinc-900/80 border border-emerald-500/25 p-5 flex flex-col justify-between gap-4"
                        >
                          <div className="space-y-3">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-2xl leading-none mb-1.5">{plan.icon}</div>
                                <h3 className="text-lg font-display font-black text-white leading-tight">
                                  {plan.name}
                                </h3>
                                <p className="text-[11px] text-zinc-400 mt-0.5">{plan.examples}</p>
                              </div>
                              <div className="text-right shrink-0">
                                <span className="text-2xl font-display font-black text-emerald-400 block leading-none">
                                  {formatARS(plan.price)}
                                </span>
                                <span className="text-[11px] text-zinc-400 font-semibold">/mes</span>
                              </div>
                            </div>

                            <ul className="space-y-1.5 text-xs text-zinc-300 pt-2 border-t border-white/[0.06]">
                              {plan.features.slice(0, 4).map((f) => (
                                <li key={f} className="flex items-start gap-2">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                                  <span>{f}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <a
                            href={planWhatsAppUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="w-full py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wide flex items-center justify-center gap-2 transition-colors"
                          >
                            <MessageCircle className="w-4 h-4" />
                            Consultar por WhatsApp
                          </a>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* 6. PREGUNTAS FRECUENTES CORTAS + CTA FINAL */}
                <section className="max-w-3xl mx-auto px-4 space-y-4">
                  <div className="flex items-end justify-between">
                    <h2 className="text-xl sm:text-2xl font-display font-black text-white">
                      Preguntas frecuentes
                    </h2>
                    <button
                      type="button"
                      onClick={() => goHome('preguntas')}
                      className="text-xs font-bold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                    >
                      Ver todas
                    </button>
                  </div>
                  <div className="space-y-2">
                    {FAQ_ITEMS.slice(0, 4).map((item, idx) => {
                      const isOpen = openFaq === idx;
                      return (
                        <div
                          key={item.question}
                          className="rounded-2xl bg-zinc-900/70 border border-white/[0.08] overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => setOpenFaq(isOpen ? null : idx)}
                            aria-expanded={isOpen}
                            className="w-full px-4 py-3.5 text-left flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <span className="text-sm font-bold text-white">{item.question}</span>
                            <ChevronDown
                              className={`w-4 h-4 text-emerald-400 shrink-0 transition-transform ${
                                isOpen ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                          {isOpen && (
                            <div className="px-4 pb-4 text-xs sm:text-sm text-zinc-300 leading-relaxed">
                              {item.answer}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}

            {/* ==================== TAB: SERVICIOS ==================== */}
            {activeTab === 'servicios' && (
              <section className="max-w-5xl mx-auto px-4 pt-6 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                  <div>
                    <h1 className="text-2xl sm:text-3xl font-display font-black text-white">
                      Servicios y precios vigentes
                    </h1>
                    <p className="text-sm text-zinc-400 mt-1">
                      Disponibles a domicilio en Cipolletti o trayendo el vehículo a nuestro domicilio ({TALLER_SHORT_ADDRESS}).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCotizador()}
                    className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wide cursor-pointer self-start sm:self-auto"
                  >
                    Ver precio y horarios
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {visibleServices.map((srv) => (
                    <article
                      key={srv.id}
                      className="rounded-2xl bg-zinc-900/80 border border-white/10 p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h2 className="text-lg font-display font-black text-white">{srv.name}</h2>
                            <span className="text-xs text-emerald-400 font-semibold">
                              Duración: {formatDuration(srv.duration || 60)}
                            </span>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-[10px] text-zinc-400 uppercase block">Auto desde</span>
                            <span className="text-xl font-display font-black text-emerald-400">
                              {formatARS(getServicePriceForVehicle(srv, 'auto'))}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                          {srv.description}
                        </p>
                        {srv.prices && (
                          <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                            <div className="rounded-lg bg-zinc-950 px-2.5 py-1.5 border border-white/[0.06]">
                              <span className="text-zinc-400 block">Auto</span>
                              <strong className="text-white">{formatARS(srv.prices.auto)}</strong>
                            </div>
                            <div className="rounded-lg bg-zinc-950 px-2.5 py-1.5 border border-white/[0.06]">
                              <span className="text-zinc-400 block">SUV</span>
                              <strong className="text-white">{formatARS(srv.prices.suv)}</strong>
                            </div>
                            <div className="rounded-lg bg-zinc-950 px-2.5 py-1.5 border border-white/[0.06]">
                              <span className="text-zinc-400 block">Pickup</span>
                              <strong className="text-white">{formatARS(srv.prices.pickup)}</strong>
                            </div>
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => openCotizador({ serviceIds: [srv.id] })}
                        className="w-full py-3 px-4 rounded-xl bg-white/10 hover:bg-emerald-500 hover:text-zinc-950 text-white font-display font-bold text-xs uppercase tracking-wide transition-colors cursor-pointer"
                      >
                        Cotizar y ver horarios
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {/* ==================== TAB: GALERÍA ==================== */}
            {activeTab === 'galeria' && (
              <section className="max-w-5xl mx-auto px-4 pt-6 space-y-5">
                <div>
                  <h1 className="text-2xl sm:text-3xl font-display font-black text-white">
                    Galería de trabajos
                  </h1>
                  <p className="text-sm text-zinc-400 mt-1">
                    Vehículos lavados y detallados por LyS Lavados en Cipolletti.
                  </p>
                </div>

                {galleryLoading ? (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className="aspect-[4/3] rounded-2xl bg-zinc-900 animate-pulse" />
                    ))}
                  </div>
                ) : galleryPhotos.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                    {galleryPhotos.map((photo) => (
                      <figure
                        key={photo.id}
                        className="rounded-2xl overflow-hidden bg-zinc-900 border border-white/10"
                      >
                        <img
                          src={photo.url}
                          alt={photo.title || 'Trabajo LyS Lavados'}
                          loading="lazy"
                          decoding="async"
                          className="w-full aspect-[4/3] object-cover"
                        />
                        {(photo.title || photo.description) && (
                          <figcaption className="p-3.5 space-y-1">
                            {photo.title && (
                              <div className="font-bold text-sm text-white">{photo.title}</div>
                            )}
                            {photo.description && (
                              <p className="text-xs text-zinc-400">{photo.description}</p>
                            )}
                          </figcaption>
                        )}
                      </figure>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-2xl bg-zinc-900/70 border border-white/10 p-6 text-center space-y-3">
                    <p className="text-sm text-zinc-300">
                      Podés ver más fotos recientes en nuestro Instagram @lys.lavados.
                    </p>
                    <button
                      type="button"
                      onClick={() => openCotizador()}
                      className="px-5 py-2.5 rounded-xl bg-emerald-500 text-zinc-950 font-bold text-xs uppercase cursor-pointer"
                    >
                      Ver precio y horarios
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* ==================== TAB: ABONO ==================== */}
            {activeTab === 'abono' && (
              <section className="max-w-4xl mx-auto px-4 pt-6 space-y-6">
                <div>
                  <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
                    Mantenimiento mensual en Cipolletti
                  </span>
                  <h1 className="text-2xl sm:text-3xl font-display font-black text-white mt-1">
                    Abono Mensual a Domicilio
                  </h1>
                  <p className="text-sm text-zinc-300 mt-1">
                    2 visitas por mes en tu casa o trabajo: 1 Lavado Full + 1 Mantenimiento Exterior quincenal con viáticos 100% bonificados.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {(['auto', 'suv', 'pickup'] as const).map((key) => {
                    const plan = ABONO_MENSUAL[key];
                    const planUrl = buildWhatsAppUrl(
                      `Hola LyS Lavados! Quiero consultar cupos para el Abono Mensual (${plan.name} - ${formatARS(plan.price)}/mes).`,
                      catalog.domicilioConfig.whatsappHelpPhone
                    );
                    return (
                      <div
                        key={key}
                        className="rounded-2xl bg-zinc-900 border border-white/10 p-5 flex flex-col justify-between gap-5"
                      >
                        <div className="space-y-3">
                          <div className="text-2xl">{plan.icon}</div>
                          <div>
                            <h2 className="text-lg font-display font-black text-white">{plan.name}</h2>
                            <p className="text-[11px] text-zinc-400">{plan.examples}</p>
                          </div>
                          <div className="text-3xl font-display font-black text-emerald-400">
                            {formatARS(plan.price)}
                            <span className="text-xs text-zinc-400 font-semibold"> /mes</span>
                          </div>
                          <ul className="space-y-1.5 text-xs text-zinc-300">
                            {plan.features.map((f) => (
                              <li key={f} className="flex items-start gap-2">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                                <span>{f}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                        <a
                          href={planUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase text-center transition-colors"
                        >
                          Consultar por WhatsApp
                        </a>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* ==================== TAB: PREGUNTAS ==================== */}
            {activeTab === 'preguntas' && (
              <section className="max-w-3xl mx-auto px-4 pt-6 space-y-6">
                <div>
                  <h1 className="text-2xl sm:text-3xl font-display font-black text-white">
                    Preguntas frecuentes y ubicación
                  </h1>
                  <p className="text-sm text-zinc-400 mt-1">
                    Todo lo que necesitás saber sobre servicio a domicilio, cómo traer tu vehículo y horarios.
                  </p>
                </div>

                <div className="space-y-2.5">
                  {FAQ_ITEMS.map((item, idx) => {
                    const isOpen = openFaq === idx;
                    return (
                      <div
                        key={item.question}
                        className="rounded-2xl bg-zinc-900/75 border border-white/10 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenFaq(isOpen ? null : idx)}
                          aria-expanded={isOpen}
                          className="w-full px-4 py-4 text-left flex items-center justify-between gap-3 cursor-pointer"
                        >
                          <span className="text-sm font-bold text-white">{item.question}</span>
                          <ChevronDown
                            className={`w-4 h-4 text-emerald-400 shrink-0 transition-transform ${
                              isOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                        {isOpen && (
                          <div className="px-4 pb-4 text-sm text-zinc-300 leading-relaxed">
                            {item.answer}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Lazy-loaded Location Map */}
                <div className="rounded-2xl bg-zinc-900 border border-white/10 p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <h2 className="font-display font-black text-base text-white flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-emerald-400" />
                        Nuestro domicilio: {TALLER_SHORT_ADDRESS}
                      </h2>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Lunes 11:30–13:30 y 17:00–21:00 · Martes a Sábado 07:30–13:30 y 17:00–21:00
                      </p>
                    </div>
                    {!showMap && (
                      <button
                        type="button"
                        onClick={() => setShowMap(true)}
                        className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white cursor-pointer"
                      >
                        Ver mapa
                      </button>
                    )}
                  </div>
                  {showMap && (
                    <iframe
                      title="Ubicación LyS Lavados Venezuela 1659 Cipolletti"
                      src="https://www.google.com/maps?q=Venezuela+1659,+Cipolletti,+Rio+Negro&output=embed"
                      loading="lazy"
                      className="w-full h-64 rounded-xl border border-white/10"
                      referrerPolicy="no-referrer-when-downgrade"
                    />
                  )}
                </div>
              </section>
            )}

            {/* ==================== TAB: EMPRESAS ==================== */}
            {activeTab === 'empresas' && (
              <React.Suspense
                fallback={
                  <div className="max-w-5xl mx-auto px-4 py-16 flex flex-col items-center justify-center gap-3 text-zinc-400">
                    <Loader2 className="w-7 h-7 text-emerald-400 animate-spin" />
                    <span className="text-xs font-semibold">Cargando LyS Empresas...</span>
                  </div>
                }
              >
                <EmpresasSection
                  whatsappPhone={catalog.domicilioConfig.whatsappHelpPhone}
                  onBackHome={() => goHome('inicio')}
                />
              </React.Suspense>
            )}
          </>
        )}
      </main>

      {/* Clean Footer */}
      {view === 'home' && (
        <footer className="max-w-5xl mx-auto px-4 mt-14 pt-8 pb-6 border-t border-white/[0.08] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-zinc-400">
          <div className="space-y-1">
            <div className="font-display font-black text-white text-sm">LyS Lavados · Cipolletti</div>
            <div>A domicilio en Cipolletti · O traelo a nuestro domicilio en {TALLER_SHORT_ADDRESS}</div>
            <div>WhatsApp: {OFFICIAL_WHATSAPP_DISPLAY}</div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <a
              href={helpWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 text-emerald-400 font-bold hover:bg-emerald-500/25"
            >
              <MessageCircle className="w-4 h-4" />
              WhatsApp
            </a>
            <button
              type="button"
              onClick={openExpress}
              className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-white/10 text-zinc-200 font-bold hover:text-white cursor-pointer"
            >
              Turno Express
            </button>
            <button
              type="button"
              onClick={handleOpenAdmin}
              className="px-2.5 py-2 text-zinc-500 hover:text-zinc-300 cursor-pointer md:hidden"
            >
              Admin
            </button>
          </div>
        </footer>
      )}

      {/* Fixed Mobile Bottom Navigation Bar (hidden during booking flow so floating Total+Siguiente bar stays clean) */}
      {view === 'home' && (
        <nav
          aria-label="Navegación móvil"
          className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#080808]/95 border-t border-white/10 px-2 py-1.5"
        >
          <div className="grid grid-cols-5 gap-1">
            {(
              [
                { id: 'inicio', label: 'Inicio', icon: Home },
                { id: 'servicios', label: 'Servicios', icon: Wrench },
                { id: 'galeria', label: 'Galería', icon: Camera },
                { id: 'abono', label: 'Abono', icon: Layers },
                { id: 'preguntas', label: 'Preguntas', icon: HelpCircle },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = view === 'home' && activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => goHome(item.id)}
                  className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[10px] font-bold transition-colors cursor-pointer ${
                    active ? 'text-emerald-400 bg-emerald-500/10' : 'text-zinc-400'
                  }`}
                >
                  <Icon className="w-4 h-4 mb-0.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Admin Login Modal */}
      {showPasswordPrompt && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-zinc-950 border border-white/15 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display font-black text-lg text-white">Acceso Administración</h2>
              <button
                type="button"
                onClick={() => {
                  setShowPasswordPrompt(false);
                  if (view === 'admin') goHome('inicio');
                }}
                className="text-zinc-400 hover:text-white cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAdminLoginSubmit} className="space-y-3">
              <div className="relative">
                <input
                  type={showPasswordText ? 'text' : 'password'}
                  value={adminPassword}
                  onChange={(e) => {
                    setAdminPassword(e.target.value);
                    setPasswordError(false);
                  }}
                  placeholder="Clave de administrador"
                  className="w-full px-3.5 py-3 pr-10 rounded-xl bg-zinc-900 border border-white/10 text-sm text-white outline-none focus:border-emerald-400"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShowPasswordText((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white cursor-pointer"
                  aria-label="Mostrar clave"
                >
                  {showPasswordText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {passwordError && (
                <p className="text-xs text-rose-400 font-semibold">Clave incorrecta.</p>
              )}
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase cursor-pointer"
              >
                Ingresar
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
