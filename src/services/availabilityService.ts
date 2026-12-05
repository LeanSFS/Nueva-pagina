/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { firestoreService, Booking, SlotConflictError } from './firestoreService.ts';
import {
  AvailabilitySnapshot,
  BookingModality,
  TimeSlot,
  computeCalendarDaysFromSnapshot,
  computeStartTimesFromSnapshot,
  generateIdempotencyKey,
  getArgentinaDate,
  getArgentinaDateIso,
  getAvailableStartTimesForDate,
} from './bookingEngine.ts';

export type { AvailabilitySnapshot, TimeSlot };
export {
  computeCalendarDaysFromSnapshot,
  computeStartTimesFromSnapshot,
  getArgentinaDate,
  getArgentinaDateIso,
};

export interface BookingData {
  fecha: string;
  hora: string;
  tipo: string;
  servicio: string;
  nombre: string;
  telefono: string;
  direccion: string;
  blockedSlots?: string[];
  modalidad?: BookingModality;
  recargoDomicilio?: number;
  precioTotal?: number;
  indicacionesDomicilio?: string;
  cumpleRequisitosDomicilio?: boolean;
  idempotencyKey?: string;
}

export interface AtomicBookingResult {
  ok: boolean;
  id?: string;
  booking?: Booking;
  deduplicated?: boolean;
  conflict?: boolean;
  conflictingSlots?: string[];
  error?: string;
}

const CACHE_TTL_MS = 25_000; // Shared freshness window across Portada, Cotizador & Express
const VISIBILITY_REFRESH_MIN_AGE_MS = 25_000;
const POLL_INTERVAL_MS = 30_000;

let cachedSnapshot: AvailabilitySnapshot | null = null;
let inFlightRequest: Promise<AvailabilitySnapshot> | null = null;
let latestRequestSeq = 0;

const listeners = new Set<(snap: AvailabilitySnapshot) => void>();
let activePollingCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let visibilityBound = false;
let lastVisibilityTrigger = 0;



function getWindowDates(days = 15): { today: Date; todayIso: string; endIso: string; dates: string[] } {
  const today = getArgentinaDate();
  const todayIso = getArgentinaDateIso(today);
  const dates: string[] = [];

  for (let i = 0; i < days; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i, 12, 0, 0);
    if (d.getDay() === 0) continue; // Domingo cerrado
    dates.push(getArgentinaDateIso(d));
  }

  const endDt = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days - 1, 12, 0, 0);
  const endIso = getArgentinaDateIso(endDt);
  return { today, todayIso, endIso, dates };
}

function notifyListeners(snap: AvailabilitySnapshot) {
  listeners.forEach((cb) => {
    try {
      cb(snap);
    } catch {}
  });
}

/**
 * Shared availability fetch across Portada, Cotizador, and Turno Express:
 * - Bounded 15-day window (O(15 days), constant regardless of booking history size)
 * - Deduplicates concurrent in-flight requests
 * - Monotonic sequence guard prevents stale responses from overwriting newer ones
 * - Keeps existing valid slots visible during refresh; surfaces honest errors on initial failure
 */
export async function fetchAvailabilitySnapshot(forceRefresh = false): Promise<AvailabilitySnapshot> {
  const now = Date.now();

  if (!forceRefresh && cachedSnapshot && cachedSnapshot.ok && now - cachedSnapshot.fetchedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }

  // Deduplicate concurrent calls (e.g. Portada + Cotizador + Express asking for same 15-day window)
  if (inFlightRequest) {
    return inFlightRequest;
  }

  const mySeq = ++latestRequestSeq;

  const task = (async (): Promise<AvailabilitySnapshot> => {
    try {
      const { today, todayIso, endIso, dates } = getWindowDates(15);
      const takenList = await firestoreService.getPublicTakenSlots(todayIso, endIso);

      // Discard stale response if a newer refresh already started/finished
      if (mySeq < latestRequestSeq && cachedSnapshot && cachedSnapshot.ok) {
        return cachedSnapshot;
      }

      const busyByDate: Record<string, string[]> = {};
      for (const ts of takenList) {
        if (!ts?.fecha || !ts?.hora) continue;
        if (!busyByDate[ts.fecha]) busyByDate[ts.fecha] = [];
        if (!busyByDate[ts.fecha].includes(ts.hora)) {
          busyByDate[ts.fecha].push(ts.hora);
        }
      }

      const slotsResult: TimeSlot[] = dates.map((fechaStr) => {
        const busyHours = busyByDate[fechaStr] || [];
        // Base 60-min taller slots for general overview (components compute exact duration+buffer via engine)
        const baseFree = getAvailableStartTimesForDate({
          dateIso: fechaStr,
          busyHours,
          workDurationMinutes: 60,
          modalidad: 'taller',
          nowArgentina: today,
          todayIso,
        });
        return {
          fecha: fechaStr,
          slots: baseFree,
          busyHours,
          count: baseFree.length,
        };
      });

      const snap: AvailabilitySnapshot = {
        ok: true,
        slots: slotsResult,
        busyByDate,
        fetchedAt: Date.now(),
        error: null,
        stale: false,
      };
      cachedSnapshot = snap;
      notifyListeners(snap);
      return snap;
    } catch (error) {
      const errMsg =
        error instanceof Error
          ? error.message
          : 'No pudimos actualizar los horarios. Revisá tu conexión e intentá de nuevo.';

      // If we ALREADY have valid loaded slots, keep them visible while indicating stale refresh
      if (cachedSnapshot && cachedSnapshot.ok) {
        const preserved: AvailabilitySnapshot = {
          ...cachedSnapshot,
          stale: true,
          error: errMsg,
        };
        notifyListeners(preserved);
        return preserved;
      }

      // First load failed -> NEVER turn error into "todo libre" or "no hay turnos"
      const failedSnap: AvailabilitySnapshot = {
        ok: false,
        slots: [],
        busyByDate: {},
        fetchedAt: 0,
        error: errMsg,
        stale: false,
      };
      notifyListeners(failedSnap);
      return failedSnap;
    } finally {
      inFlightRequest = null;
    }
  })();

  inFlightRequest = task;
  return task;
}

/**
 * Legacy-compatible helper returning TimeSlot[].
 */
export async function fetchSlots(forceRefresh = false): Promise<TimeSlot[]> {
  const snap = await fetchAvailabilitySnapshot(forceRefresh);
  return snap.slots;
}

export function getCachedAvailabilitySnapshot(): AvailabilitySnapshot | null {
  return cachedSnapshot;
}



function handleVisibilityOrFocus() {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  if (activePollingCount <= 0) return;

  const now = Date.now();
  // Coalesce visibilitychange + focus firing together when returning from WhatsApp
  if (now - lastVisibilityTrigger < 2000) return;
  lastVisibilityTrigger = now;

  // Only refresh if data is stale (>25s) or missing — never spam network on brief app switch
  if (!cachedSnapshot || !cachedSnapshot.ok || now - cachedSnapshot.fetchedAt >= VISIBILITY_REFRESH_MIN_AGE_MS) {
    fetchAvailabilitySnapshot(true).catch(() => null);
  }
}

function ensurePollingStarted() {
  if (typeof window === 'undefined') return;
  if (!visibilityBound) {
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    visibilityBound = true;
  }
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      // Strictly pause periodic refresh when tab is hidden (e.g. user is in WhatsApp)
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (activePollingCount <= 0) return;
      fetchAvailabilitySnapshot(true).catch(() => null);
    }, POLL_INTERVAL_MS);
  }
}

function stopPollingIfIdle() {
  if (activePollingCount > 0) return;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (visibilityBound && typeof window !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    window.removeEventListener('focus', handleVisibilityOrFocus);
    visibilityBound = false;
  }
}

/**
 * Subscribe a component to shared availability snapshots with optional smart visibility-aware polling.
 */
export function subscribeAvailability(
  onUpdate: (snap: AvailabilitySnapshot) => void,
  options?: { enablePolling?: boolean; immediateFetch?: boolean }
): () => void {
  listeners.add(onUpdate);
  if (cachedSnapshot) {
    onUpdate(cachedSnapshot);
  }
  const polling = Boolean(options?.enablePolling);
  if (polling) {
    activePollingCount++;
    ensurePollingStarted();
  }
  if (options?.immediateFetch !== false) {
    fetchAvailabilitySnapshot(false).catch(() => null);
  }

  return () => {
    listeners.delete(onUpdate);
    if (polling) {
      activePollingCount = Math.max(0, activePollingCount - 1);
      stopPollingIfIdle();
    }
  };
}

export function clearCache() {
  cachedSnapshot = null;
  latestRequestSeq++;
}

/**
 * Atomic booking submission with server/Firestore revalidation and idempotency.
 */
export async function createBooking(data: BookingData): Promise<AtomicBookingResult> {
  const idempotencyKey = data.idempotencyKey || generateIdempotencyKey();
  try {
    const { booking, deduplicated } = await firestoreService.createBookingAtomic(
      {
        fecha: data.fecha,
        hora: data.hora,
        tipo: data.tipo,
        servicio: data.servicio,
        nombre: data.nombre,
        telefono: data.telefono,
        direccion: data.direccion,
        estado: 'pendiente',
        blockedSlots: data.blockedSlots,
        modalidad: data.modalidad || 'taller',
        recargoDomicilio: typeof data.recargoDomicilio === 'number' ? data.recargoDomicilio : 0,
        precioTotal: typeof data.precioTotal === 'number' ? data.precioTotal : 0,
        indicacionesDomicilio: data.indicacionesDomicilio,
        cumpleRequisitosDomicilio: data.cumpleRequisitosDomicilio,
      },
      { idempotencyKey, isBlocked: false }
    );

    clearCache();
    // Trigger quiet background refresh so all open views update immediately
    fetchAvailabilitySnapshot(true).catch(() => null);

    return { ok: true, id: booking.id, booking, deduplicated };
  } catch (error: any) {
    if (error instanceof SlotConflictError || error?.code === 'SLOT_CONFLICT') {
      clearCache();
      await fetchAvailabilitySnapshot(true).catch(() => null);
      return {
        ok: false,
        conflict: true,
        conflictingSlots: error.conflictingSlots || data.blockedSlots || [data.hora],
        error: error.message || 'Ese horario acaba de ser reservado. Elegí otro disponible.',
      };
    }

    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Error de conexión al guardar la reserva. Intentá nuevamente.',
    };
  }
}
