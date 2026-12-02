import React, { useEffect, useState, useCallback } from 'react';
import {
  Bell,
  BellOff,
  CheckCircle2,
  Loader2,
  X,
  Share,
  PlusSquare,
  Send,
  Smartphone,
  AlertTriangle,
  Clock,
  Calendar,
  Wallet,
  Sun,
  Moon,
  Unlock,
} from 'lucide-react';
import {
  firestoreService,
  getBackendApiBase,
  getBackendApiUrl,
  isStaticHost,
} from '../services/firestoreService.ts';

export interface PushPreferences {
  newBooking: boolean;
  bookingCancelled: boolean;
  upcomingBooking: boolean;
  upcomingMinutes: 30 | 60;
  logWashReminder: boolean;
  morningBriefing: boolean;
  eveningCajaReminder: boolean;
}

const DEFAULT_PREFS: PushPreferences = {
  newBooking: true,
  bookingCancelled: true,
  upcomingBooking: true,
  upcomingMinutes: 30,
  logWashReminder: true,
  morningBriefing: true,
  eveningCajaReminder: true,
};

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function detectEnvironment() {
  if (typeof window === 'undefined') {
    return {
      isIOS: false,
      isStandalone: false,
      supportsPush: false,
      deviceLabel: 'Dispositivo Admin',
    };
  }
  const ua = window.navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true;
  const supportsPush =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const deviceLabel = isIOS
    ? 'iPhone / iPad'
    : /Android/i.test(ua)
    ? 'Android'
    : 'Escritorio';

  return { isIOS, isStandalone, supportsPush, deviceLabel };
}

interface AdminNotificationsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStatusChange?: (subscribed: boolean) => void;
}

export default function AdminNotificationsModal({
  isOpen,
  onClose,
  onStatusChange,
}: AdminNotificationsModalProps) {
  const [env] = useState(detectEnvironment);
  const [backendBase, setBackendBase] = useState<string>(() => getBackendApiBase());
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionStatusText, setActionStatusText] = useState<string>('');
  const [testLoading, setTestLoading] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [isSubscribed, setIsSubscribed] = useState(false);
  const [totalDevices, setTotalDevices] = useState(0);
  const [permission, setPermission] = useState<NotificationPermission>(
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  );
  const [prefs, setPrefs] = useState<PushPreferences>(DEFAULT_PREFS);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const fetchPushJson = useCallback(
    async (endpoint: string, options?: RequestInit, baseOverride?: string) => {
      const url = getBackendApiUrl(endpoint, baseOverride || backendBase);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 50000);
      try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error(
            res.status === 404
              ? 'El servidor todavía no tiene desplegada la actualización de notificaciones. Publicá los cambios en el servidor e intentá de nuevo.'
              : `El servidor respondió con un formato inesperado (HTTP ${res.status}). Verificá que el backend esté activo.`
          );
        }
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Error del servidor (HTTP ${res.status}).`);
        }
        return data;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          throw new Error(
            'El servidor tardó demasiado en responder (estaba despertando de reposo). Intentá tocar "Activar ahora" una vez más.'
          );
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
      }
    },
    [backendBase]
  );

  const getCurrentEndpoint = useCallback(async (): Promise<string | null> => {
    if (!env.supportsPush) return null;
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      if (!reg) return null;
      const sub = await reg.pushManager.getSubscription();
      return sub?.endpoint || null;
    } catch {
      return null;
    }
  }, [env.supportsPush]);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      let resolvedBase = getBackendApiBase();
      if (isStaticHost()) {
        try {
          const arcaCfg = await firestoreService.getArcaConfig();
          if (arcaCfg?.apiHost?.trim()) {
            resolvedBase = getBackendApiBase(arcaCfg.apiHost);
          }
        } catch {
          // use default Render base
        }
      }
      setBackendBase(resolvedBase);

      if (typeof Notification !== 'undefined') {
        setPermission(Notification.permission);
      }
      const endpoint = await getCurrentEndpoint();
      const query = endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : '';
      const data = await fetchPushJson(`/api/push/status${query}`, undefined, resolvedBase);
      const active = Boolean(data.isSubscribed && endpoint);
      setIsSubscribed(active);
      setTotalDevices(Number(data.totalDevices) || 0);
      if (data.preferences) {
        setPrefs({ ...DEFAULT_PREFS, ...data.preferences });
      }
      onStatusChange?.(active);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo conectar con el servidor de notificaciones. Si está despertando de reposo, aguardá unos segundos y reintentá.',
      });
    } finally {
      setLoading(false);
    }
  }, [fetchPushJson, getCurrentEndpoint, onStatusChange]);

  useEffect(() => {
    if (isOpen) {
      loadStatus();
    }
  }, [isOpen, loadStatus]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const handleEnable = async () => {
    setActionLoading(true);
    setActionStatusText('Solicitando permiso...');
    setFeedback(null);
    try {
      if (!env.supportsPush) {
        throw new Error(
          env.isIOS && !env.isStandalone
            ? 'En iPhone primero tenés que agregar LyS Lavados a tu pantalla de inicio y abrirla desde ahí.'
            : 'Este navegador no soporta notificaciones Web Push.'
        );
      }

      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        throw new Error(
          'Permiso denegado. Podés habilitarlo desde Ajustes > Notificaciones > LyS Lavados.'
        );
      }

      setActionStatusText('Conectando con el servidor...');
      const keyData = await fetchPushJson('/api/push/public-key');
      const publicKey = keyData?.publicKey;
      if (!publicKey) throw new Error('Clave pública de notificaciones no disponible.');

      setActionStatusText('Registrando dispositivo...');
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;

      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
        });
      }

      const subData = await fetchPushJson('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          deviceLabel: env.deviceLabel,
        }),
      });
      if (!subData.ok) {
        throw new Error(subData.error || 'No se pudo guardar la suscripción.');
      }

      setIsSubscribed(true);
      setTotalDevices(Number(subData.totalDevices) || 1);
      onStatusChange?.(true);
      setFeedback({
        type: 'success',
        text: '¡Notificaciones activadas en este dispositivo! Ya podés probar con el botón de abajo.',
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'No se pudieron activar las notificaciones.',
      });
    } finally {
      setActionLoading(false);
      setActionStatusText('');
    }
  };

  const handleDisable = async () => {
    setActionLoading(true);
    setFeedback(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager.getSubscription();
      const endpoint = sub?.endpoint;

      if (sub) {
        await sub.unsubscribe().catch(() => null);
      }
      if (endpoint) {
        const data = await fetchPushJson('/api/push/unsubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint }),
        });
        setTotalDevices(Number(data.totalDevices) || 0);
      }
      setIsSubscribed(false);
      onStatusChange?.(false);
      setFeedback({
        type: 'success',
        text: 'Notificaciones desactivadas en este dispositivo.',
      });
    } catch {
      setFeedback({
        type: 'error',
        text: 'Error al desactivar las notificaciones.',
      });
    } finally {
      setActionLoading(false);
    }
  };

  const handleSendTest = async () => {
    setTestLoading(true);
    setFeedback(null);
    try {
      const endpoint = await getCurrentEndpoint();
      const data = await fetchPushJson('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      });
      if (!data.sent) {
        throw new Error(
          data.error || 'No se pudo entregar la prueba. Verificá que las notificaciones estén activas.'
        );
      }
      setFeedback({
        type: 'success',
        text: 'Notificación de prueba enviada. Debería aparecer en tu dispositivo en unos segundos.',
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Error al enviar notificación de prueba.',
      });
    } finally {
      setTestLoading(false);
    }
  };

  const updatePref = async (patch: Partial<PushPreferences>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    setSavingPrefs(true);
    try {
      const data = await fetchPushJson('/api/push/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (data.preferences) setPrefs({ ...DEFAULT_PREFS, ...data.preferences });
    } catch {
      // keep optimistic state
    } finally {
      setSavingPrefs(false);
    }
  };

  if (!isOpen) return null;

  const needsIOSInstallFirst = env.isIOS && !env.isStandalone;

  return (
    <div
      className="fixed inset-0 z-[580] flex items-center justify-center bg-black/75 backdrop-blur-xs p-4 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-zinc-950 border border-white/10 rounded-2xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <header className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
              <Bell className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-white tracking-tight">
                Notificaciones Push
              </h2>
              <p className="text-xs text-zinc-400 truncate">
                Avisos en tiempo real para tu iPhone y escritorio
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar notificaciones"
            className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* Content */}
        <div className="p-5 overflow-y-auto space-y-5">
          {/* iPhone non-standalone guide */}
          {needsIOSInstallFirst ? (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <Smartphone className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Paso previo obligatorio en iPhone
                  </h3>
                  <p className="text-xs text-zinc-300 mt-1 leading-relaxed">
                    Apple solo habilita notificaciones web cuando abrís la página desde tu pantalla de inicio:
                  </p>
                </div>
              </div>
              <ol className="space-y-2 text-xs text-zinc-200 pl-1">
                <li className="flex items-start gap-2">
                  <span className="w-5 h-5 rounded-md bg-zinc-900 border border-white/10 text-emerald-400 font-mono font-bold flex items-center justify-center shrink-0">
                    1
                  </span>
                  <span className="pt-0.5">
                    Tocá el botón <Share className="w-3.5 h-3.5 inline text-white mx-0.5" />{' '}
                    <strong>Compartir</strong> en la barra inferior de Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="w-5 h-5 rounded-md bg-zinc-900 border border-white/10 text-emerald-400 font-mono font-bold flex items-center justify-center shrink-0">
                    2
                  </span>
                  <span className="pt-0.5">
                    Elegí <PlusSquare className="w-3.5 h-3.5 inline text-white mx-0.5" />{' '}
                    <strong>«Agregar a inicio»</strong> (verás el ícono oficial de LyS Lavados).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="w-5 h-5 rounded-md bg-zinc-900 border border-white/10 text-emerald-400 font-mono font-bold flex items-center justify-center shrink-0">
                    3
                  </span>
                  <span className="pt-0.5">
                    Abrí <strong>LyS Lavados</strong> desde tu pantalla de inicio, entrá al Admin y tocá{' '}
                    <strong>Activar notificaciones</strong>.
                  </span>
                </li>
              </ol>
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-zinc-900 p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white flex items-center gap-2">
                    {loading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-zinc-400" />
                    ) : isSubscribed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <BellOff className="w-4 h-4 text-zinc-400 shrink-0" />
                    )}
                    <span>
                      {isSubscribed
                        ? `Activas en este ${env.deviceLabel}`
                        : `Desactivadas en este ${env.deviceLabel}`}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-1 tabular-nums">
                    Dispositivos vinculados: {totalDevices}
                    {permission === 'denied' && ' · Permiso bloqueado en el sistema'}
                  </p>
                </div>

                {isSubscribed ? (
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={handleDisable}
                    className="px-3 py-2 rounded-lg bg-zinc-950 border border-white/10 hover:border-rose-500/40 text-xs font-semibold text-zinc-300 hover:text-rose-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {actionLoading ? 'Quitando...' : 'Desactivar'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={actionLoading || !env.supportsPush}
                    onClick={handleEnable}
                    className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    {actionLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Bell className="w-3.5 h-3.5" />
                    )}
                    <span>{actionLoading ? actionStatusText || 'Activando...' : 'Activar ahora'}</span>
                  </button>
                )}
              </div>

              {isSubscribed && (
                <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-400">
                    Probá que lleguen bien a tu pantalla bloqueada
                  </span>
                  <button
                    type="button"
                    disabled={testLoading}
                    onClick={handleSendTest}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/25 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {testLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>Enviar prueba</span>
                  </button>
                </div>
              )}

              {!env.supportsPush && !needsIOSInstallFirst && (
                <div className="flex items-start gap-2 text-xs text-amber-300 pt-1">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Este navegador no soporta Web Push. Probá desde Safari en iPhone (agregado a inicio) o Chrome/Edge.
                  </span>
                </div>
              )}
            </div>
          )}

          {feedback && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                feedback.type === 'success'
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/35 bg-rose-500/10 text-rose-300'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* Alert preferences */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                Qué avisos querés recibir
              </h3>
              {savingPrefs && (
                <span className="text-[11px] text-zinc-500 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> Guardando
                </span>
              )}
            </div>

            <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-zinc-900 overflow-hidden">
              {/* 1. Turnos nuevos */}
              <label className="flex items-start justify-between gap-3 p-3.5 cursor-pointer hover:bg-white/[0.02]">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Calendar className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-white">Turnos nuevos</div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Aviso instantáneo cada vez que un cliente reserva online.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.newBooking}
                  onChange={(e) => updatePref({ newBooking: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                />
              </label>

              {/* 2. Recordatorio previo de turnos */}
              <div className="p-3.5 space-y-2.5">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Clock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-bold text-white">
                        Recordatorio antes de cada turno
                      </div>
                      <p className="text-[11px] text-zinc-400 mt-0.5">
                        Te avisa con cliente, vehículo y servicio antes de empezar.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={prefs.upcomingBooking}
                    onChange={(e) => updatePref({ upcomingBooking: e.target.checked })}
                    className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                  />
                </label>

                {prefs.upcomingBooking && (
                  <div className="pl-6 flex items-center gap-2">
                    <span className="text-[11px] text-zinc-400">Anticipación:</span>
                    {([30, 60] as const).map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => updatePref({ upcomingMinutes: mins })}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer ${
                          prefs.upcomingMinutes === mins
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-zinc-950 border border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {mins} min antes
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 3. Recordatorio de registrar lavados en Caja */}
              <label className="flex items-start justify-between gap-3 p-3.5 cursor-pointer hover:bg-white/[0.02]">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Wallet className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-white">
                      Recordatorio de registrar lavados en Caja
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Al terminar cada bloque, si todavía no cargaste ese cobro, te avisa para que no se te pase.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.logWashReminder}
                  onChange={(e) => updatePref({ logWashReminder: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                />
              </label>

              {/* 4. Resumen matutino */}
              <label className="flex items-start justify-between gap-3 p-3.5 cursor-pointer hover:bg-white/[0.02]">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Sun className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-white">
                      Resumen matutino de la agenda
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      07:00 hs (Mar–Sáb) y 10:30 hs (Lunes): cantidad de turnos, primer cliente y bloques libres.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.morningBriefing}
                  onChange={(e) => updatePref({ morningBriefing: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                />
              </label>

              {/* 5. Cierre de Caja nocturno */}
              <label className="flex items-start justify-between gap-3 p-3.5 cursor-pointer hover:bg-white/[0.02]">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Moon className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-white">
                      Cierre del día y pendientes de cobro
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      21:15 hs (Lun–Sáb): total cobrado hoy, turnos sin cargar y saldos pendientes.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.eveningCajaReminder}
                  onChange={(e) => updatePref({ eveningCajaReminder: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                />
              </label>

              {/* 6. Cancelaciones / bloques liberados */}
              <label className="flex items-start justify-between gap-3 p-3.5 cursor-pointer hover:bg-white/[0.02]">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Unlock className="w-4 h-4 text-zinc-300 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-white">
                      Aviso de turnos cancelados
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Te avisa al instante cuando se cancela un turno y se libera un horario.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.bookingCancelled}
                  onChange={(e) => updatePref({ bookingCancelled: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                />
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
