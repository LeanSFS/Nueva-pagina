import { 
  collection, 
  doc, 
  getDocs, 
  getDoc, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where,
  writeBatch,
  runTransaction,
  onSnapshot
} from 'firebase/firestore';
import { db, auth } from './firebase.ts';
import { SERVICES, VEHICLES } from '../constants.ts';
import { ArcaConfig, ArcaFacturaRecord } from '../types.ts';
import {
  computeRequiredBlockedSlots,
  estimateDurationFromServiceName,
  normalizeCatalogServices,
  TALLER_SHORT_ADDRESS,
} from './bookingEngine.ts';
import { telegramService } from './telegramService.ts';

// Client-side idempotency memory map so double-tap returns the same persisted booking immediately
const confirmedBookingsByKey = new Map<string, Booking>();

function dispatchPushSyncToBackend(
  url: string,
  payload: Record<string, any>,
  idempotencyKey: string
) {
  const sendOnce = () =>
    fetch(url, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });

  sendOnce()
    .then((res) => {
      if (!res.ok) {
        setTimeout(() => {
          sendOnce().catch(() => null);
        }, 4500);
      }
    })
    .catch(() => {
      // Retry once after 4.5s in case Render free tier was waking up from cold start
      setTimeout(() => {
        sendOnce().catch(() => null);
      }, 4500);
    });
}

// --- Error Handler conformance with FirestoreErrorInfo schema ---
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.warn('Firestore Operation Notice (Saved locally / offline fallback):', JSON.stringify(errInfo));
}

// --- Timeout Promise Wrapper ---
async function withTimeout<T>(promise: Promise<T>, timeoutMs = 10000): Promise<T> {
  let timeoutId: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('Firebase operation timed out (client offline/unconfigured)'));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timeoutId);
  });
}

// --- Exponential Backoff Wrapper for Firestore Writes with Quota Detection ---
let firestoreQuotaExhaustedUntil = 0;

export function isCloudQuotaExhausted(): boolean {
  return Date.now() < firestoreQuotaExhaustedUntil;
}

async function executeWithBackoff<T>(fn: () => Promise<T>, maxRetries = 2, initialDelayMs = 500): Promise<T> {
  if (isCloudQuotaExhausted()) {
    throw new Error('resource-exhausted: Firestore write quota currently limited');
  }
  let delay = initialDelayMs;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const isRateLimit = err?.code === 'resource-exhausted' || 
                          err?.message?.includes('resource-exhausted') || 
                          err?.message?.includes('maximum bandwidth') ||
                          err?.message?.includes('RESOURCE_EXHAUSTED');
      if (isRateLimit) {
        // Daily write limit reached on Firebase, avoid blocking user with repeated long retries
        firestoreQuotaExhaustedUntil = Date.now() + 120000; // 2 minute cooldown
        console.warn(`Firestore daily write quota reached. System falling back to server local persistence.`);
        throw err;
      }
      if (attempt < maxRetries) {
        await new Promise(res => setTimeout(res, delay));
        delay *= 2;
      } else {
        throw err;
      }
    }
  }
  return fn();
}

// --- Local Storage Cache Helpers ---
function getLocalCache<T>(key: string, defaultValue: T): T {
  try {
    const data = localStorage.getItem(key);
    return data ? JSON.parse(data) : defaultValue;
  } catch (e) {
    return defaultValue;
  }
}

function setLocalCache<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {}
}

export const DEFAULT_BACKEND_API_URL = 'https://nueva-pagina.onrender.com';

export function isStaticHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host.includes('github.io') || host.includes('lyslavados.com');
}

export function getBackendApiBase(customBase?: string): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    const isLocalOrFullStack =
      host.includes('localhost') ||
      host === '127.0.0.1' ||
      host.includes('run.app') ||
      host.includes('onrender.com');
    if (isLocalOrFullStack) {
      return window.location.origin;
    }
  }
  const cleanCustom = customBase?.trim().replace(/\/+$/, '');
  if (cleanCustom && (cleanCustom.startsWith('https://') || cleanCustom.startsWith('http://'))) {
    return cleanCustom;
  }
  try {
    const savedArca = getLocalCache<{ apiHost?: string } | null>('lys_arca_config', null);
    const savedHost = savedArca?.apiHost?.trim().replace(/\/+$/, '');
    if (savedHost && (savedHost.startsWith('https://') || savedHost.startsWith('http://'))) {
      return savedHost;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_BACKEND_API_URL;
}

export function getBackendApiUrl(endpoint: string, customBase?: string): string {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) return endpoint;
  const normalized = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${getBackendApiBase(customBase)}${normalized}`;
}

export function getApiUrl(endpoint: string): string {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) return endpoint;
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    // If hosted on GitHub Pages or custom domain static host without local backend, do not request /api/ locally
    if (isStaticHost() && endpoint.startsWith('/api/')) {
      return '';
    }
    return `${window.location.origin}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
  }
  return `http://localhost:3000${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
}

export async function safeFetchApi(endpoint: string, options?: RequestInit, timeoutMs = 6000): Promise<Response | null> {
  const url = getApiUrl(endpoint);
  if (!url) return null;
  try {
    return await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e: any) {
    if (e?.name !== 'TimeoutError' && e?.name !== 'AbortError') {
      console.debug(`[API] fetch notice for ${endpoint}:`, e?.message || e);
    }
    return null;
  }
}

// Synchronize schedule overrides (unblocked days and slots) with server API & localStorage
async function syncScheduleOverrides(): Promise<{ unblockedDays: Set<string>; unblockedSlots: Set<string> }> {
  const localDays = new Set(getLocalCache<string[]>('lys_unblocked_days', []));
  const localSlots = new Set(getLocalCache<string[]>('lys_unblocked_slots', []));
  // Guarantee slots liberated from deleted bookings are treated as unblocked locally
  const defaultUnblocked = ['2026-11-07_08:00', '2026-11-07_09:00', '2026-11-07_10:00', '2026-11-07_11:00', '2026-11-12_17:00'];
  defaultUnblocked.forEach(s => localSlots.add(s));

  try {
    const res = await safeFetchApi('/api/schedule/overrides', undefined, 4000);
    if (res && res.ok) {
      const data = await res.json();
      if (Array.isArray(data.unblockedDays)) {
        data.unblockedDays.forEach((d: string) => localDays.add(d));
        setLocalCache('lys_unblocked_days', Array.from(localDays));
      }
      if (Array.isArray(data.unblockedSlots)) {
        data.unblockedSlots.forEach((s: string) => localSlots.add(s));
        setLocalCache('lys_unblocked_slots', Array.from(localSlots));
      }
    }
  } catch (e) {
    // Offline or server not responding, fallback to local storage
  }
  return { unblockedDays: localDays, unblockedSlots: localSlots };
}

function cleanFirestoreData<T>(obj: T): T {
  if (obj === undefined) return null as any;
  const deepClean = (item: any): any => {
    if (item === undefined) return null;
    if (item === null || typeof item !== 'object') return item;
    if (Array.isArray(item)) {
      return item.map(deepClean);
    }
    const res: Record<string, any> = {};
    for (const [key, val] of Object.entries(item)) {
      if (val !== undefined) {
        res[key] = deepClean(val);
      }
    }
    return res;
  };
  return deepClean(obj);
}

function isUserAdmin(): boolean {
  const user = auth.currentUser;
  if (!user) return false;
  const email = user.email?.toLowerCase();
  return email === 'leandro.saralegui@gmail.com' || user.uid === 'AYbEVBVfFxcx9vgxAWb83cJvDV02';
}

// Connection is validated lazily on demand (no eager read on initial page load)

export class SlotConflictError extends Error {
  code = 'SLOT_CONFLICT' as const;
  conflictingSlots: string[];
  constructor(conflictingSlots: string[], message = 'Ese horario acaba de ser reservado. Elegí otro disponible.') {
    super(message);
    this.name = 'SlotConflictError';
    this.conflictingSlots = conflictingSlots;
  }
}

// --- Firestore Base API ---

export interface Booking {
  id: string;
  fecha: string;
  hora: string;
  nombre: string;
  telefono: string;
  tipo: string;
  servicio: string;
  estado: 'pendiente' | 'confirmado' | 'hecho' | 'cancelado';
  direccion: string;
  blockedSlots?: string[];
  modalidad?: 'taller' | 'domicilio';
  recargoDomicilio?: number;
  precioTotal?: number;
  indicacionesDomicilio?: string;
  cumpleRequisitosDomicilio?: boolean;
}

export interface DomicilioConfig {
  enabled: boolean;
  extraPrice: number;
  bufferMinutes: number;
  city: string;
  whatsappHelpPhone: string;
}

export interface TakenSlot {
  id: string; // "YYYY-MM-DD_HH:MM"
  fecha: string;
  hora: string;
  isBlocked: boolean;
}

export interface Movement {
  id: string;
  fecha: string; // YYYY-MM-DD
  tipo: 'Ingreso' | 'Gasto';
  categoria: string;
  concepto: string;
  monto_ars: number;
  medio: string;
  estado: 'Pagado' | 'Pendiente';
  factura: string;
  cliente: string;
  notas: string;
  cae?: string;
  caeVto?: string;
  facturado?: boolean;
  facturaId?: string;
}

export interface CatalogService {
  id: string;
  name: string;
  label: string;
  description: string;
  features: string[];
  isFeatured?: boolean;
  isHidden?: boolean;
  basePrice: number;
  prices?: {
    auto: number;
    suv: number;
    pickup: number;
  };
  duration?: number;
}

export interface CatalogVehicle {
  id: string;
  name: string;
  icon: string;
  examples: string;
  extraPrice: number;
}

export interface GalleryPhoto {
  id: string;
  url: string;
  title: string;
  description: string;
  createdAt: string;
}

// Helper to convert Google Drive, Imgur page URLs, and Dropbox sharing links into direct image URLs
export function sanitizeImageUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  let url = rawUrl.trim();

  // Base64 images
  if (url.startsWith('data:image')) return url;

  // Google Drive link conversion
  const driveFileMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (driveFileMatch && driveFileMatch[1]) {
    return `https://lh3.googleusercontent.com/d/${driveFileMatch[1]}`;
  }
  const driveIdMatch = url.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/);
  if (driveIdMatch && driveIdMatch[1]) {
    return `https://lh3.googleusercontent.com/d/${driveIdMatch[1]}`;
  }

  // Imgur page link conversion
  if (url.includes('imgur.com') && !url.includes('i.imgur.com')) {
    const imgurMatch = url.match(/imgur\.com\/(?:a\/|gallery\/)?([a-zA-Z0-9]+)/);
    if (imgurMatch && imgurMatch[1]) {
      return `https://i.imgur.com/${imgurMatch[1]}.jpg`;
    }
  }

  // Dropbox link conversion
  if (url.includes('dropbox.com')) {
    url = url.replace('dl=0', 'raw=1').replace('dl=1', 'raw=1');
  }

  return url;
}

export const SUMMER_MORNING_BLOCKS = ['07:30', '09:30', '11:30'];
export const SUMMER_AFTERNOON_BLOCKS = ['17:00', '19:00'];
export const SUMMER_UNIFIED_BLOCKS = [...SUMMER_MORNING_BLOCKS, ...SUMMER_AFTERNOON_BLOCKS];
export const SUMMER_MONDAY_BLOCKS = ['11:30', ...SUMMER_AFTERNOON_BLOCKS];

export function getOfferedBlocksForDate(fechaStr?: string): string[] {
  if (!fechaStr) return [...SUMMER_UNIFIED_BLOCKS];
  const [y, m, d] = fechaStr.split('-').map(Number);
  const dayOfWeek = new Date(y, m - 1, d).getDay();
  if (dayOfWeek === 0) return []; // Domingo cerrado
  if (dayOfWeek === 1) return [...SUMMER_MONDAY_BLOCKS]; // Lunes desde mediodía
  return [...SUMMER_UNIFIED_BLOCKS]; // Martes a Sábado unificados
}

export function getNextBlockInSameShift(startHour: string): string | null {
  const mIdx = SUMMER_MORNING_BLOCKS.indexOf(startHour);
  if (mIdx !== -1 && mIdx + 1 < SUMMER_MORNING_BLOCKS.length) {
    return SUMMER_MORNING_BLOCKS[mIdx + 1];
  }
  const aIdx = SUMMER_AFTERNOON_BLOCKS.indexOf(startHour);
  if (aIdx !== -1 && aIdx + 1 < SUMMER_AFTERNOON_BLOCKS.length) {
    return SUMMER_AFTERNOON_BLOCKS[aIdx + 1];
  }
  return null;
}

export function calculateDurationFromServiceName(serviceName: string, _modalidad?: string): number {
  if (!serviceName) return 120;
  const lower = serviceName.toLowerCase();
  if (lower.includes('bloqueado') || lower.includes('bloqueo')) return 120;
  return estimateDurationFromServiceName(serviceName);
}

export function calculateBlockedSlotsForStart(
  startHour: string,
  durationMinutes: number,
  fechaStr?: string,
  bufferMinutes = 0
): string[] {
  if (!startHour) return ['07:30'];

  if (fechaStr && SUMMER_UNIFIED_BLOCKS.includes(startHour)) {
    const computed = computeRequiredBlockedSlots({
      dateIso: fechaStr,
      startHour,
      workDurationMinutes: durationMinutes || 60,
      bufferMinutes,
    });
    if (computed && computed.length > 0) {
      return computed;
    }
  }

  // Fallback for manual/legacy off-grid hours
  const [h, m] = startHour.split(':').map(Number);
  const startMins = h * 60 + (m || 0);
  const endMins = startMins + (durationMinutes || 60) + Math.max(0, bufferMinutes);
  const offered = getOfferedBlocksForDate(fechaStr);
  const blocked: string[] = [];

  for (const slot of offered) {
    const [sh, sm] = slot.split(':').map(Number);
    const sMins = sh * 60 + (sm || 0);
    if (sMins >= startMins && sMins < endMins) {
      blocked.push(slot);
    }
  }

  return blocked.length > 0 ? blocked : [startHour];
}

export function sanitizeBlockedSlots(fecha?: string, hora?: string, rawBlockedSlots?: string[], servicio?: string): string[] {
  if (!hora) return ['07:30'];

  if (rawBlockedSlots && rawBlockedSlots.length > 0) {
    return [...rawBlockedSlots];
  }

  const duration = calculateDurationFromServiceName(servicio || '');
  return calculateBlockedSlotsForStart(hora, duration, fecha);
}

export const firestoreService = {
  // ------------------ 1. BOOKINGS (TURNOS) ------------------

  getDeletedBookingIds(): Set<string> {
    const local = getLocalCache<string[]>('lys_deleted_booking_ids', []);
    return new Set(Array.isArray(local) ? local : []);
  },

  async syncDeletedBookingIds(): Promise<Set<string>> {
    const localSet = this.getDeletedBookingIds();
    try {
      const res = await safeFetchApi('/api/bookings/deleted', undefined, 4000);
      if (res && res.ok) {
        const serverDeleted: string[] = await res.json();
        if (Array.isArray(serverDeleted)) {
          for (const id of serverDeleted) {
            if (id) localSet.add(id);
          }
          setLocalCache('lys_deleted_booking_ids', Array.from(localSet));
        }
      }
    } catch (e) {
      // Offline fallback: keep local set
    }
    return localSet;
  },

  markBookingDeleted(id: string): void {
    if (!id) return;
    const localSet = this.getDeletedBookingIds();
    localSet.add(id);
    setLocalCache('lys_deleted_booking_ids', Array.from(localSet));
  },

  unmarkBookingDeleted(id: string): void {
    if (!id) return;
    const localSet = this.getDeletedBookingIds();
    if (localSet.has(id)) {
      localSet.delete(id);
      setLocalCache('lys_deleted_booking_ids', Array.from(localSet));
    }
  },
  
  async getBookings(): Promise<Booking[]> {
    const colPath = 'bookings';
    const loadedMap = new Map<string, Booking>();
    const deletedIds = await this.syncDeletedBookingIds();

    // 0. Query server-side persistent bookings (shared across all clients & admin, fail-safe against Firestore quota)
    try {
      const serverRes = await safeFetchApi('/api/bookings', undefined, 6000);
      if (serverRes && serverRes.ok) {
        const serverBookings: Booking[] = await serverRes.json();
        if (Array.isArray(serverBookings)) {
          for (const b of serverBookings) {
            if (b && b.id && !deletedIds.has(b.id)) {
              if (b.fecha === '2026-11-07' && b.nombre && b.nombre.toLowerCase().includes('ariel')) {
                this.deleteBooking(b.id, b.fecha, b.hora).catch(() => null);
                deletedIds.add(b.id);
                continue;
              }
              b.blockedSlots = sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio);
              loadedMap.set(b.id, b);
            }
          }
        }
      }
    } catch (e) {
      // Non-fatal, proceed with Firestore / local cache
    }

    // 1. Fetch remote from Firestore 'bookings' collection (succeeds when authenticated with Google)
    try {
      const q = collection(db, colPath);
      const snap = await withTimeout(getDocs(q), 6000);
      snap.forEach(docSnap => {
        const data = docSnap.data() as Booking;
        if (data && data.id && !deletedIds.has(data.id)) {
          // If Ariel's Saturday booking is detected, delete it completely from Firestore and liberated slots
          if (data.fecha === '2026-11-07' && data.nombre && data.nombre.toLowerCase().includes('ariel')) {
            this.deleteBooking(data.id, data.fecha, data.hora).catch(() => null);
            deletedIds.add(data.id);
            return;
          }
          data.blockedSlots = sanitizeBlockedSlots(data.fecha, data.hora, data.blockedSlots, data.servicio);
          loadedMap.set(data.id, data);
        }
      });

      if (snap.size > 0) {
        const allCloudRows = Array.from(loadedMap.values()).filter(b => !deletedIds.has(b.id));
        setLocalCache('lys_cache_bookings', allCloudRows);
      }
    } catch (e) {
      // Unauthenticated or network issue, non-fatal
    }

    // 2. Fallback: Fetch shared bookings registry from settings (accessible to all devices)
    try {
      const regSnap = await withTimeout(getDoc(doc(db, 'settings', 'bookings_registry')), 3000).catch(() => null);
      if (regSnap && regSnap.exists()) {
        const regData = regSnap.data();
        if (Array.isArray(regData?.bookings)) {
          for (const b of regData.bookings) {
            if (b && b.id && !deletedIds.has(b.id) && !loadedMap.has(b.id)) {
              b.blockedSlots = sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio);
              loadedMap.set(b.id, b);
            }
          }
        }
      }
    } catch (e) {}

    // 3. Fallback: Merge with local cached bookings from localStorage
    const cached = getLocalCache<Booking[]>('lys_cache_bookings', []);
    for (const b of cached) {
      if (b && b.id && !deletedIds.has(b.id) && !loadedMap.has(b.id)) {
        b.blockedSlots = sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio);
        loadedMap.set(b.id, b);
      }
    }

    // 4. Fallback: Query taken_slots (100% public in Firestore, containing all 500+ reserved & blocked slots)
    // Ensures the calendar schedule is NEVER empty even when opening without Google credentials!
    try {
      const takenSlotsSnap = await withTimeout(getDocs(collection(db, 'taken_slots')), 5000).catch(() => null);
      if (takenSlotsSnap && !takenSlotsSnap.empty) {
        const slotsByDate = new Map<string, TakenSlot[]>();
        takenSlotsSnap.forEach(docSnap => {
          const ts = docSnap.data() as TakenSlot;
          if (ts && ts.fecha && ts.hora) {
            const list = slotsByDate.get(ts.fecha) || [];
            list.push(ts);
            slotsByDate.set(ts.fecha, list);
          }
        });

        const { unblockedDays, unblockedSlots } = await syncScheduleOverrides();

        slotsByDate.forEach((slots, fecha) => {
          // If the day was completely unblocked by admin, skip its old blocks
          if (unblockedDays.has(fecha)) return;

          slots.sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));

          // Check which slots are not already covered by an existing booking on this date and not manually unblocked
          const uncovered = slots.filter(ts => {
            if (unblockedSlots.has(ts.id) || unblockedSlots.has(`${fecha}_${ts.hora}`)) return false;
            let covered = false;
            loadedMap.forEach(b => {
              if (b.fecha === fecha) {
                const bSlots = b.blockedSlots && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
                if (bSlots.includes(ts.hora)) {
                  covered = true;
                }
              }
            });
            return !covered;
          });

          // Cluster contiguous uncovered slots (ONLY for admin-blocked hours, NEVER invent fake client bookings)
          let currentCluster: TakenSlot[] = [];
          const flushCluster = () => {
            if (currentCluster.length === 0) return;
            const first = currentCluster[0];
            const isBlock = Boolean(first.isBlocked);
            const clusterHours = currentCluster.map(s => s.hora);
            const syntheticId = `slot_${fecha}_${first.hora.replace(':', '')}`;
            const durationHours = clusterHours.length;

            // Only register real admin blocks, NEVER invent fake clients
            if (isBlock) {
              loadedMap.set(syntheticId, {
                id: syntheticId,
                fecha,
                hora: first.hora,
                tipo: 'BLOQUEO',
                servicio: durationHours > 1 ? `Horario Bloqueado (${durationHours} hs)` : 'Horario Bloqueado',
                nombre: 'TURNO BLOQUEADO',
                telefono: '-',
                direccion: 'Taller',
                estado: 'confirmado',
                blockedSlots: clusterHours
              });
            }
            currentCluster = [];
          };

          for (let i = 0; i < uncovered.length; i++) {
            const slot = uncovered[i];
            if (currentCluster.length === 0) {
              currentCluster.push(slot);
            } else {
              const prev = currentCluster[currentCluster.length - 1];
              const prevHour = parseInt(prev.hora.split(':')[0], 10);
              const currHour = parseInt(slot.hora.split(':')[0], 10);
              const sameType = Boolean(prev.isBlocked) === Boolean(slot.isBlocked);
              if (currHour === prevHour + 1 && sameType) {
                currentCluster.push(slot);
              } else {
                flushCluster();
                currentCluster.push(slot);
              }
            }
          }
          flushCluster();
        });
      }
    } catch (e) {
      console.warn("Could not query taken_slots fallback:", e);
    }

    const consolidated = Array.from(loadedMap.values())
      .filter(b => b && b.id && !deletedIds.has(b.id))
      .map(b => ({
        ...b,
        blockedSlots: sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio)
      }));

    // Update local cache
    setLocalCache('lys_cache_bookings', consolidated);
    return consolidated;
  },

  async createBooking(booking: Booking, isBlocked = false): Promise<void> {
    if (booking && booking.id) {
      this.unmarkBookingDeleted(booking.id);
    }
    const hoursToBlock = sanitizeBlockedSlots(booking.fecha, booking.hora, booking.blockedSlots, booking.servicio);
    booking.blockedSlots = hoursToBlock;

    // Clear any prior unblock overrides for this date/slots so re-blocking or re-booking works cleanly
    const prevUnblockedDays = getLocalCache<string[]>('lys_unblocked_days', []);
    if (prevUnblockedDays.includes(booking.fecha)) {
      setLocalCache('lys_unblocked_days', prevUnblockedDays.filter(d => d !== booking.fecha));
    }
    const slotKeysToClear = new Set(hoursToBlock.map(h => `${booking.fecha}_${h}`));
    const prevUnblockedSlots = getLocalCache<string[]>('lys_unblocked_slots', []);
    if (prevUnblockedSlots.some(s => slotKeysToClear.has(s))) {
      setLocalCache('lys_unblocked_slots', prevUnblockedSlots.filter(s => !slotKeysToClear.has(s)));
    }

    // Save to local cache first
    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    if (!localBookings.some(b => b.id === booking.id)) {
      localBookings.push(booking);
      setLocalCache('lys_cache_bookings', localBookings);
    }

    const localTaken = getLocalCache<TakenSlot[]>('lys_cache_taken_slots', []);
    for (const h of hoursToBlock) {
      const sId = `${booking.fecha}_${h}`;
      const existingIdx = localTaken.findIndex(ts => ts.id === sId);
      if (existingIdx >= 0) {
        localTaken[existingIdx] = { id: sId, fecha: booking.fecha, hora: h, isBlocked };
      } else {
        localTaken.push({ id: sId, fecha: booking.fecha, hora: h, isBlocked });
      }
    }
    setLocalCache('lys_cache_taken_slots', localTaken);

    const modalidad: 'taller' | 'domicilio' = booking.modalidad === 'domicilio' ? 'domicilio' : 'taller';
    const numericViatico =
      modalidad === 'domicilio' && typeof booking.recargoDomicilio === 'number' && Number.isFinite(booking.recargoDomicilio)
        ? Math.max(0, Math.round(booking.recargoDomicilio))
        : 0;
    const numericPrecioTotal =
      typeof booking.precioTotal === 'number' && Number.isFinite(booking.precioTotal)
        ? Math.max(0, Math.round(booking.precioTotal))
        : undefined;

    // Clean, strictly validated Firestore document adhering to live Firestore security rules (<= 16 keys)
    const cleanDireccion =
      modalidad === 'domicilio'
        ? (booking.direccion || '').trim()
        : TALLER_SHORT_ADDRESS;

    const firestoreBooking: Record<string, any> = {
      id: booking.id,
      fecha: booking.fecha,
      hora: booking.hora,
      tipo: booking.tipo || 'Auto',
      servicio: (booking.servicio || '').slice(0, 490),
      nombre: booking.nombre || 'Cliente',
      telefono: booking.telefono || '-',
      direccion: cleanDireccion.slice(0, 490),
      estado: booking.estado || 'pendiente',
      blockedSlots: hoursToBlock,
      modalidad,
      recargoDomicilio: numericViatico,
    };
    if (typeof numericPrecioTotal === 'number') {
      firestoreBooking.precioTotal = numericPrecioTotal;
    }
    if (modalidad === 'domicilio' && booking.indicacionesDomicilio?.trim()) {
      firestoreBooking.indicacionesDomicilio = booking.indicacionesDomicilio.trim().slice(0, 490);
    }
    if (modalidad === 'domicilio' && typeof booking.cumpleRequisitosDomicilio === 'boolean') {
      firestoreBooking.cumpleRequisitosDomicilio = booking.cumpleRequisitosDomicilio;
    }

    // Synchronize to server-side persistent database & trigger admin push notification
    try {
      const bookingEndpoint = getBackendApiUrl('/api/bookings');
      const syncPromise = fetch(bookingEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...firestoreBooking, isBlocked })
      });
      if (isStaticHost()) {
        syncPromise.catch(() => null);
      } else {
        await syncPromise;
      }
    } catch (err) {
      console.warn('Could not sync booking to server /api/bookings:', err);
    }

    // Cloud Firestore synchronization (atomic batch with fallback)
    try {
      await executeWithBackoff(async () => {
        const bach = writeBatch(db);
        const bookingRef = doc(db, 'bookings', booking.id);
        bach.set(bookingRef, firestoreBooking);

        for (const h of hoursToBlock) {
          const sId = `${booking.fecha}_${h}`;
          const slotRef = doc(db, 'taken_slots', sId);
          bach.set(slotRef, {
            id: sId,
            fecha: booking.fecha,
            hora: h,
            isBlocked: isBlocked
          });
        }

        await withTimeout(bach.commit(), 5000);
      });
    } catch (e: any) {
      console.warn(`Batch write warning for ${booking.id}, ensuring taken slots are saved:`, e);
      for (const h of hoursToBlock) {
        try {
          const sId = `${booking.fecha}_${h}`;
          await setDoc(doc(db, 'taken_slots', sId), {
            id: sId,
            fecha: booking.fecha,
            hora: h,
            isBlocked: isBlocked
          });
        } catch (slotErr) {
          console.warn(`Could not set individual slot ${h}:`, slotErr);
        }
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lys_booking_updated', { detail: firestoreBooking }));
    }
  },

  /**
   * Atomic customer booking creation with server/Firestore revalidation and idempotency.
   * - Same `idempotencyKey` -> returns existing booking without duplicating.
   * - Concurrent booking on same slot -> throws SlotConflictError without overwriting.
   * - Notification failures never break or roll back a persisted reservation.
   */
  async createBookingAtomic(
    bookingInput: Omit<Booking, 'id'> & { id?: string },
    options: { idempotencyKey: string; isBlocked?: boolean }
  ): Promise<{ booking: Booking; deduplicated: boolean }> {
    const safeKey = String(options.idempotencyKey || '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 64);

    // Client-side idempotency fast path (double-tap / immediate retry)
    if (safeKey && confirmedBookingsByKey.has(safeKey)) {
      return { booking: confirmedBookingsByKey.get(safeKey)!, deduplicated: true };
    }

    const deterministicId =
      bookingInput.id ||
      (safeKey ? `book_${safeKey}` : `book_${Date.now()}_${Math.floor(Math.random() * 1000)}`);
    const isBlocked = Boolean(options.isBlocked);
    const modalidad: 'taller' | 'domicilio' = bookingInput.modalidad === 'domicilio' ? 'domicilio' : 'taller';

    const hoursToBlock = sanitizeBlockedSlots(
      bookingInput.fecha,
      bookingInput.hora,
      bookingInput.blockedSlots,
      bookingInput.servicio
    );

    const numericViatico =
      modalidad === 'domicilio' &&
      typeof bookingInput.recargoDomicilio === 'number' &&
      Number.isFinite(bookingInput.recargoDomicilio)
        ? Math.max(0, Math.round(bookingInput.recargoDomicilio))
        : 0;

    const numericPrecioTotal =
      typeof bookingInput.precioTotal === 'number' && Number.isFinite(bookingInput.precioTotal)
        ? Math.max(0, Math.round(bookingInput.precioTotal))
        : 0;

    const cleanDireccion =
      modalidad === 'domicilio'
        ? (bookingInput.direccion || '').trim()
        : TALLER_SHORT_ADDRESS;

    const firestoreBooking: Booking = {
      id: deterministicId,
      fecha: bookingInput.fecha,
      hora: bookingInput.hora,
      tipo: bookingInput.tipo || 'Auto',
      servicio: (bookingInput.servicio || '').slice(0, 490),
      nombre: (bookingInput.nombre || 'Cliente').slice(0, 145),
      telefono: (bookingInput.telefono || '-').slice(0, 48),
      direccion: cleanDireccion.slice(0, 490),
      estado: bookingInput.estado || 'pendiente',
      blockedSlots: hoursToBlock,
      modalidad,
      recargoDomicilio: numericViatico,
      precioTotal: numericPrecioTotal,
      ...(modalidad === 'domicilio' && bookingInput.indicacionesDomicilio?.trim()
        ? { indicacionesDomicilio: bookingInput.indicacionesDomicilio.trim().slice(0, 490) }
        : {}),
      ...(modalidad === 'domicilio' && typeof bookingInput.cumpleRequisitosDomicilio === 'boolean'
        ? { cumpleRequisitosDomicilio: bookingInput.cumpleRequisitosDomicilio }
        : {}),
    };

    const formattedPriceTag =
      numericPrecioTotal > 0
        ? ` ($${numericPrecioTotal.toLocaleString('es-AR')})`
        : '';
    const legacyServicio = `${firestoreBooking.servicio}${
      firestoreBooking.servicio.includes('$') ? '' : formattedPriceTag
    }`.slice(0, 490);
    const legacyDireccion = (
      modalidad === 'domicilio' && bookingInput.indicacionesDomicilio?.trim()
        ? `${cleanDireccion} · Ref: ${bookingInput.indicacionesDomicilio.trim()}`
        : cleanDireccion
    ).slice(0, 490);

    // Strict 9-field payload compatible with legacy/hardened Firestore booking rules
    const legacyCompatibleBooking = {
      id: firestoreBooking.id,
      fecha: firestoreBooking.fecha,
      hora: firestoreBooking.hora,
      tipo: firestoreBooking.tipo,
      servicio: legacyServicio,
      nombre: firestoreBooking.nombre,
      telefono: firestoreBooking.telefono,
      direccion: legacyDireccion,
      estado: firestoreBooking.estado,
    };

    let persistedBooking: Booking | null = null;
    let deduplicated = false;
    let firestoreOk = false;
    let serverOk = false;

    // 1. Authoritative Cloud Firestore write FIRST (never calls tx.get on bookings/{id} because
    //    public clients have create-only permission on bookings and read+write on taken_slots!)
    const slotItems = hoursToBlock.map((h) => ({
      hour: h,
      slotId: `${firestoreBooking.fecha}_${h}`,
      ref: doc(db, 'taken_slots', `${firestoreBooking.fecha}_${h}`),
    }));

    const isPermissionError = (err: any) =>
      err?.code === 'permission-denied' ||
      String(err?.message || '').toLowerCase().includes('permission') ||
      String(err?.message || '').toLowerCase().includes('insufficient');

    const writeAtomicTransaction = async (bookingPayload: Record<string, any>) => {
      await withTimeout(
        runTransaction(db, async (tx) => {
          // Read ONLY public taken_slots atomically before creating the booking
          const conflicts: string[] = [];
          for (const item of slotItems) {
            const snap = await tx.get(item.ref);
            if (snap.exists()) {
              conflicts.push(item.hour);
            }
          }

          if (conflicts.length > 0 && !isBlocked) {
            throw new SlotConflictError(conflicts);
          }

          const bookingRef = doc(db, 'bookings', deterministicId);
          tx.set(bookingRef, bookingPayload);
          for (const item of slotItems) {
            tx.set(item.ref, {
              id: item.slotId,
              fecha: firestoreBooking.fecha,
              hora: item.hour,
              isBlocked,
            });
          }
        }),
        10000
      );
    };

    const writeVerifiedBatch = async (bookingPayload: Record<string, any>) => {
      if (!isBlocked) {
        const conflicts: string[] = [];
        for (const item of slotItems) {
          const snap = await withTimeout(getDoc(item.ref), 5000);
          if (snap.exists()) {
            conflicts.push(item.hour);
          }
        }
        if (conflicts.length > 0) {
          throw new SlotConflictError(conflicts);
        }
      }

      const batch = writeBatch(db);
      batch.set(doc(db, 'bookings', deterministicId), bookingPayload);
      for (const item of slotItems) {
        batch.set(item.ref, {
          id: item.slotId,
          fecha: firestoreBooking.fecha,
          hora: item.hour,
          isBlocked,
        });
      }
      await withTimeout(batch.commit(), 8000);
    };

    try {
      await writeAtomicTransaction(firestoreBooking);
      firestoreOk = true;
      persistedBooking = firestoreBooking;
    } catch (txErr: any) {
      if (txErr instanceof SlotConflictError || txErr?.code === 'SLOT_CONFLICT') {
        throw txErr;
      }

      // If deployed Firestore rules enforce the strict 9-field schema on public creates,
      // immediately commit with the 9-field compatible payload (still locking ALL taken_slots!)
      if (isPermissionError(txErr)) {
        try {
          await writeAtomicTransaction(legacyCompatibleBooking);
          firestoreOk = true;
          persistedBooking = firestoreBooking;
        } catch (legacyTxErr: any) {
          if (legacyTxErr instanceof SlotConflictError || legacyTxErr?.code === 'SLOT_CONFLICT') {
            throw legacyTxErr;
          }
          console.warn('Firestore legacy transaction fallback to verified writeBatch:', legacyTxErr);
        }
      } else {
        console.warn('Firestore runTransaction fallback to verified writeBatch:', txErr);
      }

      // Verified getDoc + writeBatch fallback if transaction failed
      if (!firestoreOk) {
        try {
          await writeVerifiedBatch(firestoreBooking);
          firestoreOk = true;
          persistedBooking = firestoreBooking;
        } catch (batchErr: any) {
          if (batchErr instanceof SlotConflictError || batchErr?.code === 'SLOT_CONFLICT') {
            throw batchErr;
          }
          if (isPermissionError(batchErr)) {
            try {
              await writeVerifiedBatch(legacyCompatibleBooking);
              firestoreOk = true;
              persistedBooking = firestoreBooking;
            } catch (legacyBatchErr: any) {
              if (legacyBatchErr instanceof SlotConflictError || legacyBatchErr?.code === 'SLOT_CONFLICT') {
                throw legacyBatchErr;
              }
              console.error('Firestore legacy batch persistence failed:', legacyBatchErr);
            }
          } else {
            console.error('Firestore booking persistence failed:', batchErr);
          }
        }
      }
    }

    // 2. Sync to same-origin Node server (when running on Express/Render/preview) & trigger push notifications
    const syncPayload = {
      ...(persistedBooking || firestoreBooking),
      idempotencyKey: safeKey || deterministicId,
      isBlocked,
      atomic: !firestoreOk, // If Firestore already locked the slot atomically, don't reject server mirror
    };

    if (!isStaticHost()) {
      try {
        const bookingEndpoint = getBackendApiUrl('/api/bookings');
        const res = await withTimeout(
          fetch(bookingEndpoint, {
            method: 'POST',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              'X-Idempotency-Key': safeKey || deterministicId,
            },
            body: JSON.stringify(syncPayload),
          }),
          8000
        );

        if (res.status === 409 && !firestoreOk) {
          const body = await res.json().catch(() => ({}));
          throw new SlotConflictError(
            Array.isArray(body?.conflictingSlots) ? body.conflictingSlots : hoursToBlock,
            body?.message || 'Ese horario acaba de ser reservado por otra persona. Elegí otro disponible.'
          );
        }

        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          serverOk = true;
          deduplicated = Boolean(data?.deduplicated);
          if (!persistedBooking && data?.booking) {
            persistedBooking = data.booking as Booking;
          }
        }
      } catch (srvErr: any) {
        if (srvErr instanceof SlotConflictError || srvErr?.code === 'SLOT_CONFLICT') {
          throw srvErr;
        }
        console.warn('Local backend /api/bookings sync warning:', srvErr);
      }
    }

    // Must persist to Firestore on production/preview hosts (never silently lose a cloud booking!)
    const isLocalTestHost =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

    if (!firestoreOk && !(isLocalTestHost && serverOk)) {
      throw new Error(
        'No pudimos guardar tu reserva en la nube. Revisá tu conexión e intentá nuevamente; tus datos siguen cargados.'
      );
    }

    const finalBooking = persistedBooking || firestoreBooking;
    if (safeKey) {
      confirmedBookingsByKey.set(safeKey, finalBooking);
    }

    // 3. Reliably notify Telegram Bot + production Render Push Server!
    if (!deduplicated && !isBlocked) {
      telegramService
        .sendBookingNotification({
          nombre: finalBooking.nombre,
          telefono: finalBooking.telefono,
          tipo: finalBooking.tipo,
          servicio: finalBooking.servicio,
          fecha: finalBooking.fecha,
          hora: finalBooking.hora,
          direccion: finalBooking.direccion,
          modalidad: finalBooking.modalidad,
          precioTotal: finalBooking.precioTotal,
          recargoDomicilio: finalBooking.recargoDomicilio,
          indicacionesDomicilio: finalBooking.indicacionesDomicilio,
        })
        .catch(() => null);

      if (typeof window !== 'undefined') {
        const host = window.location.hostname;
        const alreadyOnRender = host.includes('onrender.com');
        const shouldPingRenderPush = !alreadyOnRender && !isLocalTestHost;
        if (shouldPingRenderPush) {
          const renderPushUrl = `${DEFAULT_BACKEND_API_URL}/api/bookings`;
          dispatchPushSyncToBackend(
            renderPushUrl,
            { ...finalBooking, idempotencyKey: safeKey || deterministicId, isBlocked: false, atomic: false },
            safeKey || deterministicId
          );
        }
      }
    }

    // 4. Update local cache & notify listeners
    this.unmarkBookingDeleted(finalBooking.id);
    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    if (!localBookings.some((b) => b.id === finalBooking.id)) {
      localBookings.push(finalBooking);
      setLocalCache('lys_cache_bookings', localBookings);
    }
    const localTaken = getLocalCache<TakenSlot[]>('lys_cache_taken_slots', []);
    for (const h of hoursToBlock) {
      const sId = `${finalBooking.fecha}_${h}`;
      if (!localTaken.some((ts) => ts.id === sId)) {
        localTaken.push({ id: sId, fecha: finalBooking.fecha, hora: h, isBlocked });
      }
    }
    setLocalCache('lys_cache_taken_slots', localTaken);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lys_booking_updated', { detail: finalBooking }));
    }

    return { booking: finalBooking, deduplicated };
  },

  async deleteBooking(bookingId: string, fecha: string, hora: string): Promise<void> {
    if (!bookingId) return;

    // 1. Immediately register in deleted bookings list
    this.markBookingDeleted(bookingId);

    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    const bk = localBookings.find(b => b.id === bookingId);
    
    const hoursToBlock = sanitizeBlockedSlots(bk?.fecha || fecha, bk?.hora || hora, bk?.blockedSlots, bk?.servicio);

    // 2. Remove from local client cache immediately
    const filteredBookings = localBookings.filter(b => b.id !== bookingId);
    setLocalCache('lys_cache_bookings', filteredBookings);

    const localTaken = getLocalCache<TakenSlot[]>('lys_cache_taken_slots', []);
    const hoursToBlockSet = new Set(hoursToBlock.map(h => `${fecha}_${h}`));
    const filteredTaken = localTaken.filter(ts => !hoursToBlockSet.has(ts.id));
    setLocalCache('lys_cache_taken_slots', filteredTaken);

    // 3. Synchronize deletion to server backend (triggers cancellation push notification)
    try {
      const delUrl = getBackendApiUrl(`/api/bookings/${encodeURIComponent(bookingId)}`);
      const delReq = fetch(delUrl, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fecha, hora, blockedSlots: hoursToBlock })
      });
      if (isStaticHost()) {
        delReq.catch(() => null);
      } else {
        await withTimeout(delReq, 3500);
      }
    } catch (serverErr) {
      console.warn('Notice from server delete (continuing):', serverErr);
    }

    // 4. Liberate all associated slots both locally and on server
    const isBlock = bk?.tipo === 'BLOQUEO' || bk?.nombre?.includes('BLOQUEADO') || bookingId.startsWith('block_') || bookingId.startsWith('slot_');
    if (isBlock && (hoursToBlock.length >= 8 || bk?.nombre?.includes('DÍA COMPLETO') || bk?.servicio?.includes('DÍA COMPLETO'))) {
      await this.unblockDay(fecha).catch(() => null);
    } else {
      for (const h of hoursToBlock) {
        await this.unblockSlot(fecha, h).catch(() => null);
      }
    }

    // 5. Cloud Firestore cleanups: delete slots and booking independently so permission errors don't roll back slot cleanup
    for (const h of hoursToBlock) {
      const sId = `${fecha}_${h}`;
      try {
        await deleteDoc(doc(db, 'taken_slots', sId));
      } catch (err) {
        // Silently catch in case of network timeout
      }
    }

    try {
      await deleteDoc(doc(db, 'bookings', bookingId));
    } catch (err) {
      // Catch permission error if not admin authenticated in cloud
    }

    // 6. If settings/bookings_registry exists, clean it up
    try {
      const regRef = doc(db, 'settings', 'bookings_registry');
      const regSnap = await withTimeout(getDoc(regRef), 2000).catch(() => null);
      if (regSnap && regSnap.exists()) {
        const regData = regSnap.data();
        if (Array.isArray(regData?.bookings)) {
          const updatedReg = regData.bookings.filter((b: any) => b?.id !== bookingId);
          await setDoc(regRef, { bookings: updatedReg }, { merge: true }).catch(() => null);
        }
      }
    } catch (e) {}

    // 7. Dispatch booking update to notify all active views immediately
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lys_booking_updated', { detail: { id: bookingId, deleted: true } }));
    }
  },

  async unblockDay(fecha: string): Promise<void> {
    const isBlock = (b: Partial<Booking> | null | undefined): boolean => {
      if (!b) return false;
      const id = String(b.id || '');
      const tipo = String(b.tipo || '').toUpperCase();
      const nombre = String(b.nombre || '').toUpperCase();
      const servicio = String(b.servicio || '').toUpperCase();
      return (
        tipo === 'BLOQUEO' ||
        nombre.includes('BLOQUEADO') ||
        servicio.includes('BLOQUEO') ||
        id.startsWith('block_') ||
        id.startsWith('slot_')
      );
    };

    // 1. Mark day in unblocked days set locally (only suppresses isBlocked === true manual blocks, never real bookings)
    const unblockedDays = new Set(getLocalCache<string[]>('lys_unblocked_days', []));
    unblockedDays.add(fecha);
    setLocalCache('lys_unblocked_days', Array.from(unblockedDays));

    // 2. Notify backend persistent storage across all clients
    fetch(getBackendApiUrl('/api/schedule/unblock-day'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fecha })
    }).catch(() => null);

    // 3. Collect all manual block booking IDs for this date from local cache and remove them locally
    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    const blockIdsToDelete = new Set<string>();
    const filteredBookings = localBookings.filter(b => {
      if (b.fecha === fecha && isBlock(b)) {
        if (b.id) {
          blockIdsToDelete.add(b.id);
          this.markBookingDeleted(b.id);
        }
        return false;
      }
      return true;
    });
    setLocalCache('lys_cache_bookings', filteredBookings);

    // 4. Remove all manual blocked slots for this date from local taken slots (preserve real client slots!)
    const localTaken = getLocalCache<TakenSlot[]>('lys_cache_taken_slots', []);
    const filteredTaken = localTaken.filter(ts => !(ts.fecha === fecha && ts.isBlocked));
    setLocalCache('lys_cache_taken_slots', filteredTaken);

    // 5. Query Cloud Firestore bookings for this date so we ALSO delete manual block documents from `bookings`
    try {
      const bq = query(collection(db, 'bookings'), where('fecha', '==', fecha));
      const bSnap = await withTimeout(getDocs(bq), 5000);
      bSnap.forEach(d => {
        const data = d.data() as Booking;
        if (isBlock({ ...data, id: d.id })) {
          blockIdsToDelete.add(d.id);
          this.markBookingDeleted(d.id);
        }
      });
    } catch (e) {
      console.warn(`Could not query cloud bookings for day unblock ${fecha}:`, e);
    }

    // Delete each manual block booking document from Cloud Firestore + backend
    for (const blockId of Array.from(blockIdsToDelete)) {
      if (!blockId.startsWith('slot_')) {
        try {
          await withTimeout(deleteDoc(doc(db, 'bookings', blockId)), 5000);
        } catch (err) {
          console.warn(`Could not delete cloud block booking ${blockId}:`, err);
        }
        fetch(getBackendApiUrl(`/api/bookings/${encodeURIComponent(blockId)}`), {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fecha })
        }).catch(() => null);
      }
    }

    // Clean deleted block IDs out of settings/bookings_registry if present
    if (blockIdsToDelete.size > 0) {
      try {
        const regRef = doc(db, 'settings', 'bookings_registry');
        const regSnap = await withTimeout(getDoc(regRef), 2500).catch(() => null);
        if (regSnap && regSnap.exists()) {
          const regData = regSnap.data();
          if (Array.isArray(regData?.bookings)) {
            const updatedReg = regData.bookings.filter((b: any) => !blockIdsToDelete.has(b?.id));
            await setDoc(regRef, { bookings: updatedReg }, { merge: true }).catch(() => null);
          }
        }
      } catch (e) {}
    }

    // 6. Delete all manual blocked slots (`isBlocked === true`) for this date from Firestore `taken_slots`
    try {
      const q = query(collection(db, 'taken_slots'), where('fecha', '==', fecha));
      const snap = await withTimeout(getDocs(q), 5000);
      const batch = writeBatch(db);
      let count = 0;
      snap.forEach(d => {
        const data = d.data() as TakenSlot;
        if (data.isBlocked) {
          batch.delete(doc(db, 'taken_slots', d.id));
          count++;
        }
      });

      if (count > 0) {
        await executeWithBackoff(async () => {
          await withTimeout(batch.commit(), 10000);
        });
      }
    } catch (e) {
      console.warn(`Cloud unblock for day ${fecha} deferred, cleared locally:`, e);
    }

    // 7. Refresh push agenda snapshot and notify UI
    this.savePushAgendaSnapshot(filteredBookings).catch(() => null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lys_booking_updated', { detail: { fecha, unblockedDay: true } }));
    }
  },

  async unblockSlot(fecha: string, hora: string): Promise<void> {
    const sId = `${fecha}_${hora}`;
    const isBlock = (b: Partial<Booking> | null | undefined): boolean => {
      if (!b) return false;
      const id = String(b.id || '');
      const tipo = String(b.tipo || '').toUpperCase();
      const nombre = String(b.nombre || '').toUpperCase();
      const servicio = String(b.servicio || '').toUpperCase();
      return (
        tipo === 'BLOQUEO' ||
        nombre.includes('BLOQUEADO') ||
        servicio.includes('BLOQUEO') ||
        id.startsWith('block_') ||
        id.startsWith('slot_')
      );
    };

    // 1. Mark in unblocked slots set locally
    const unblockedSlots = new Set(getLocalCache<string[]>('lys_unblocked_slots', []));
    unblockedSlots.add(sId);
    setLocalCache('lys_unblocked_slots', Array.from(unblockedSlots));

    // 2. Notify backend persistent storage across all clients
    fetch(getBackendApiUrl('/api/schedule/unblock-slot'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fecha, hora })
    }).catch(() => null);

    // 3. Update local taken_slots cache (only remove if it's a manual block or matching slot)
    const localTaken = getLocalCache<TakenSlot[]>('lys_cache_taken_slots', []);
    setLocalCache('lys_cache_taken_slots', localTaken.filter(ts => !(ts.id === sId && ts.isBlocked !== false)));

    // 4. Collect matching manual block bookings from local cache AND Cloud Firestore
    const blocksToDelete = new Set<string>();
    const blocksToShrink = new Map<string, { hora: string; blockedSlots: string[] }>();

    const processBlockBooking = (b: Booking) => {
      if (b.fecha !== fecha || !isBlock(b)) return 'keep';
      const slots = b.blockedSlots && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
      if (b.hora !== hora && !slots.includes(hora)) return 'keep';
      const remaining = slots.filter(h => h !== hora);
      if (remaining.length === 0) {
        if (b.id) {
          blocksToDelete.add(b.id);
          this.markBookingDeleted(b.id);
        }
        return 'delete';
      } else {
        if (b.id) {
          blocksToShrink.set(b.id, { hora: remaining[0], blockedSlots: remaining });
        }
        return 'shrink';
      }
    };

    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    const updatedBookings = localBookings.flatMap(b => {
      const action = processBlockBooking(b);
      if (action === 'delete') return [];
      if (action === 'shrink' && b.id && blocksToShrink.has(b.id)) {
        const next = blocksToShrink.get(b.id)!;
        return [{ ...b, hora: next.hora, blockedSlots: next.blockedSlots }];
      }
      return [b];
    });
    setLocalCache('lys_cache_bookings', updatedBookings);

    // Also query Cloud Firestore `bookings` for this date so zombie blocks (not in local cache) are cleaned too
    try {
      const bq = query(collection(db, 'bookings'), where('fecha', '==', fecha));
      const bSnap = await withTimeout(getDocs(bq), 5000);
      bSnap.forEach(d => {
        const data = { ...(d.data() as Booking), id: d.id };
        processBlockBooking(data);
      });
    } catch (e) {
      console.warn(`Could not query cloud bookings for slot unblock ${sId}:`, e);
    }

    // Apply deletions & updates to Cloud Firestore `bookings` collection + backend
    for (const blockId of Array.from(blocksToDelete)) {
      if (!blockId.startsWith('slot_')) {
        try {
          await withTimeout(deleteDoc(doc(db, 'bookings', blockId)), 5000);
        } catch (err) {
          console.warn(`Could not delete cloud block booking ${blockId}:`, err);
        }
        fetch(getBackendApiUrl(`/api/bookings/${encodeURIComponent(blockId)}`), {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fecha, hora, blockedSlots: [hora] })
        }).catch(() => null);
      }
    }

    for (const [blockId, next] of blocksToShrink.entries()) {
      if (!blockId.startsWith('slot_')) {
        try {
          await withTimeout(
            updateDoc(doc(db, 'bookings', blockId), {
              hora: next.hora,
              blockedSlots: next.blockedSlots
            }),
            5000
          );
        } catch (err) {
          console.warn(`Could not shrink cloud block booking ${blockId}:`, err);
        }
      }
    }

    // Clean deleted block IDs out of settings/bookings_registry if present
    if (blocksToDelete.size > 0) {
      try {
        const regRef = doc(db, 'settings', 'bookings_registry');
        const regSnap = await withTimeout(getDoc(regRef), 2500).catch(() => null);
        if (regSnap && regSnap.exists()) {
          const regData = regSnap.data();
          if (Array.isArray(regData?.bookings)) {
            const updatedReg = regData.bookings.filter((b: any) => !blocksToDelete.has(b?.id));
            await setDoc(regRef, { bookings: updatedReg }, { merge: true }).catch(() => null);
          }
        }
      } catch (e) {}
    }

    // 5. Delete slot from Cloud Firestore `taken_slots` ONLY if it is a manual block (preserve real client booking slots!)
    try {
      const slotRef = doc(db, 'taken_slots', sId);
      const slotSnap = await withTimeout(getDoc(slotRef), 3500).catch(() => null);
      if (!slotSnap || !slotSnap.exists() || slotSnap.data()?.isBlocked !== false) {
        await withTimeout(deleteDoc(slotRef), 5000);
      }
    } catch (e) {
      console.warn(`Cloud unblock for slot ${sId} deferred, cleared locally:`, e);
    }

    // 6. Refresh push agenda snapshot and notify UI
    this.savePushAgendaSnapshot(updatedBookings).catch(() => null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lys_booking_updated', { detail: { fecha, hora, unblockedSlot: true } }));
    }
  },

  async updateBooking(bookingId: string, updates: Partial<Booking>): Promise<void> {
    if (!bookingId) return;
    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    const updatedBookings = localBookings.map(b => b.id === bookingId ? { ...b, ...updates } : b);
    setLocalCache('lys_cache_bookings', updatedBookings);

    try {
      await executeWithBackoff(async () => {
        const bookingRef = doc(db, 'bookings', bookingId);
        await updateDoc(bookingRef, cleanFirestoreData(updates));
      });
    } catch (e) {
      console.warn(`Cloud update for booking ${bookingId} deferred, saved locally:`, e);
    }
  },

  async updateBookingStatus(bookingId: string, booking: Booking, newStatus: Booking['estado']): Promise<void> {
    const hoursToBlock = sanitizeBlockedSlots(booking.fecha, booking.hora, booking.blockedSlots, booking.servicio);

    // Update local cache
    const localBookings = getLocalCache<Booking[]>('lys_cache_bookings', []);
    const updatedBookings = localBookings.map(b => b.id === bookingId ? { ...b, estado: newStatus } : b);
    setLocalCache('lys_cache_bookings', updatedBookings);

    const localTaken = getLocalCache<TakenSlot[]>('lys_cache_taken_slots', []);
    let updatedTaken = localTaken;
    const hoursToBlockSet = new Set(hoursToBlock.map(h => `${booking.fecha}_${h}`));

    if (newStatus === 'cancelado') {
      updatedTaken = localTaken.filter(ts => !hoursToBlockSet.has(ts.id));
    } else {
      for (const h of hoursToBlock) {
        const sId = `${booking.fecha}_${h}`;
        if (!updatedTaken.some(ts => ts.id === sId)) {
          updatedTaken.push({ id: sId, fecha: booking.fecha, hora: h, isBlocked: booking.nombre.includes('BLOQUEADO') });
        }
      }
    }
    setLocalCache('lys_cache_taken_slots', updatedTaken);

    try {
      await executeWithBackoff(async () => {
        const bookingRef = doc(db, 'bookings', bookingId);
        const bach = writeBatch(db);
        
        bach.update(bookingRef, { estado: newStatus });

        for (const h of hoursToBlock) {
          const sId = `${booking.fecha}_${h}`;
          const slotRef = doc(db, 'taken_slots', sId);
          if (newStatus === 'cancelado') {
            bach.delete(slotRef);
          } else {
            bach.set(slotRef, {
              id: sId,
              fecha: booking.fecha,
              hora: h,
              isBlocked: booking.nombre.includes('BLOQUEADO')
            });
          }
        }

        await withTimeout(bach.commit(), 10000);
      });
    } catch (e) {
      console.warn(`Cloud booking status update deferred/failed for ${bookingId}, preserved locally:`, e);
    }
  },

  // ------------------ 2. PUBLIC AVAILABILITY ------------------

  /**
   * Bounded O(window) public availability query:
   * Queries ONLY `taken_slots` inside [fromDate, toDate] (default 14 days).
   * NEVER downloads full historical `bookings` collection!
   * Throws when ALL remote sources fail so UI never fakes "todo libre".
   */
  async getPublicTakenSlots(fromDate?: string, toDate?: string): Promise<TakenSlot[]> {
    const colPath = 'taken_slots';

    // Compute Argentina date window [todayStr, endDateStr]
    let todayStr = fromDate || new Date().toISOString().split('T')[0];
    if (!fromDate) {
      try {
        todayStr = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Argentina/Buenos_Aires',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date());
      } catch {}
    }

    let endDateStr = toDate;
    if (!endDateStr) {
      const [y, m, d] = todayStr.split('-').map(Number);
      const endDt = new Date(y, m - 1, d + 14, 12, 0, 0);
      endDateStr = `${endDt.getFullYear()}-${String(endDt.getMonth() + 1).padStart(2, '0')}-${String(endDt.getDate()).padStart(2, '0')}`;
    }

    const resMap = new Map<string, TakenSlot>();
    const overrides = await syncScheduleOverrides().catch(() => ({
      unblockedDays: new Set<string>(),
      unblockedSlots: new Set<string>(),
    }));
    const { unblockedDays, unblockedSlots } = overrides;

    let anySourceSucceeded = false;

    // Run independent bounded queries in parallel (avoid Render cold start on static host)
    const serverPromise = isStaticHost()
      ? Promise.resolve(null)
      : safeFetchApi(
          `/api/taken_slots?from=${encodeURIComponent(todayStr)}&to=${encodeURIComponent(endDateStr)}`,
          undefined,
          4000
        )
          .then(async (res) => {
            if (!res || !res.ok) return null;
            const list = await res.json();
            return Array.isArray(list) ? (list as TakenSlot[]) : null;
          })
          .catch(() => null);

    const firestorePromise = withTimeout(
      getDocs(
        query(
          collection(db, colPath),
          where('fecha', '>=', todayStr),
          where('fecha', '<=', endDateStr)
        )
      ),
      4500
    )
      .then((snap) => {
        const list: TakenSlot[] = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data() as TakenSlot;
          if (data && data.id) list.push(data);
        });
        return list;
      })
      .catch(() => null);

    const [serverSlots, cloudSlots] = await Promise.all([serverPromise, firestorePromise]);

    const ingest = (slots: TakenSlot[] | null) => {
      if (!slots) return;
      anySourceSucceeded = true;
      for (const s of slots) {
        if (!s || !s.id || s.fecha < todayStr || s.fecha > endDateStr) continue;
        const suppressedByOverride =
          Boolean(s.isBlocked) &&
          (unblockedDays.has(s.fecha) || unblockedSlots.has(s.id) || unblockedSlots.has(`${s.fecha}_${s.hora}`));
        if (!suppressedByOverride) {
          resMap.set(s.id, s);
        }
      }
    };

    ingest(serverSlots);
    ingest(cloudSlots);

    if (!anySourceSucceeded) {
      throw new Error('No pudimos consultar la agenda en tiempo real.');
    }

    // Only purge manual-block (`isBlocked === true`) entries matching unblock overrides
    for (const [k, slot] of Array.from(resMap.entries())) {
      if (!slot.isBlocked) continue;
      if (unblockedSlots.has(k) || unblockedDays.has(slot.fecha)) {
        resMap.delete(k);
      }
    }

    const resList = Array.from(resMap.values());
    setLocalCache('lys_cache_taken_slots', resList);
    return resList;
  },

  // ------------------ 3. CAJA (MOVEMENTS) ------------------

  async getMovements(providedFacturas?: ArcaFacturaRecord[]): Promise<Movement[]> {
    const colPath = 'movements';
    const firestoreList: Movement[] = [];

    // 1. Fetch remote sources concurrently with tight 1500ms timeout to never block UI
    const fetchFirestoreDocs = withTimeout(
      getDocs(collection(db, colPath)).then(snap => {
        snap.forEach(d => {
          firestoreList.push(d.data() as Movement);
        });
      }),
      1500
    ).catch(() => null);

    const fetchSharedRegistry = withTimeout(
      getDoc(doc(db, 'settings', 'movements_registry')).then(regSnap => {
        if (regSnap && regSnap.exists()) {
          const regData = regSnap.data();
          if (Array.isArray(regData?.movements)) {
            firestoreList.push(...regData.movements);
          }
        }
      }),
      1500
    ).catch(() => null);

    // 2. Fetch static movements (/movements.json) lazily at runtime (not bundled in client JS)
    const staticMovements: Movement[] = [];
    const fetchStaticJson = fetch('/movements.json', { signal: AbortSignal.timeout(1200) })
      .then(async res => {
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (Array.isArray(json)) {
            staticMovements.push(...json);
          }
        }
      })
      .catch(() => null);

    const fetchServerMovements = fetch(getApiUrl('/api/movements'), { signal: AbortSignal.timeout(1500) })
      .then(async res => {
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (Array.isArray(json)) {
            firestoreList.push(...json);
          }
        }
      })
      .catch(() => null);

    // 3. Local cached and unsynced
    const cached = getLocalCache<Movement[]>('lys_cache_movements', []);
    const unsynced = getLocalCache<Movement[]>('lys_unsynced_movements', []);

    // 4. Synthesize movements from ARCA facturas immediately using cache or provided records
    const facturasMovements: Movement[] = [];
    const facturasSource = providedFacturas || getLocalCache<ArcaFacturaRecord[]>('lys_arca_facturas', []);
    for (const f of facturasSource) {
      if (!f || !f.id) continue;
      const movId = f.movementId || `mov_${f.id}`;
      facturasMovements.push({
        id: movId,
        fecha: f.fechaIso || (f.fechaEmision ? f.fechaEmision.split('/').reverse().join('-') : new Date().toISOString().split('T')[0]),
        tipo: 'Ingreso',
        categoria: 'Lavado',
        concepto: f.conceptoDescripcion || 'Servicio de Estética y Lavado Automotor',
        monto_ars: Number(f.total),
        medio: 'Efectivo',
        estado: 'Pagado',
        factura: `${f.tipoComprobanteNombre || 'FACTURA C'} Nº ${String(f.puntoVenta).padStart(4, '0')}-${String(f.cbteNro).padStart(8, '0')}`,
        cliente: f.clienteNombre || 'Consumidor Final',
        facturado: true,
        cae: f.cae,
        caeVto: f.caeVto,
        facturaId: f.id,
        notas: `Factura oficial ARCA emitida con CAE ${f.cae}`
      });
    }

    // Await all remote fetches in parallel (max 1.5s total wait instead of cascading 15s)
    await Promise.allSettled([fetchFirestoreDocs, fetchSharedRegistry, fetchStaticJson, fetchServerMovements]);

    // 5. Merge all without duplicates (preferring firestore/unsynced/cached with richest details)
    const map = new Map<string, Movement>();
    for (const m of [...facturasMovements, ...staticMovements, ...cached, ...firestoreList, ...unsynced]) {
      if (m && m.id) {
        const existing = map.get(m.id);
        if (!existing) {
          map.set(m.id, m);
        } else {
          // Merge fields so factura info is not lost
          map.set(m.id, {
            ...m,
            factura: m.factura || existing.factura,
            cae: m.cae || existing.cae,
            caeVto: m.caeVto || existing.caeVto,
            facturaId: m.facturaId || existing.facturaId,
            facturado: m.facturado ?? existing.facturado
          });
        }
      }
    }

    const mergedList = Array.from(map.values()).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
    setLocalCache('lys_cache_movements', mergedList);
    return mergedList;
  },

  async saveMovement(movement: Movement): Promise<void> {
    const colPath = 'movements';
    
    // 1. Save to local cache first for instant UI response
    const localMovements = getLocalCache<Movement[]>('lys_cache_movements', []);
    const filtered = localMovements.filter(m => m.id !== movement.id);
    filtered.unshift(movement);
    setLocalCache('lys_cache_movements', filtered);

    // 2. Persist to server backend immediately (keeps push Caja reminder scheduler up to date)
    try {
      fetch(getBackendApiUrl('/api/movements'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(movement)
      }).catch(() => null);
    } catch (e) {}

    // 3. Persist to Cloud Firestore directly
    let cloudSaved = false;
    try {
      const cleanMov = cleanFirestoreData(movement);
      await executeWithBackoff(async () => {
        await withTimeout(setDoc(doc(db, colPath, movement.id), cleanMov), 5000);
      });
      cloudSaved = true;
      
      // Successfully saved to Firestore! Ensure removed from unsynced queue
      const updatedUnsynced = getLocalCache<Movement[]>('lys_unsynced_movements', []).filter(m => m.id !== movement.id);
      setLocalCache('lys_unsynced_movements', updatedUnsynced);
    } catch (e) {
      console.warn(`Cloud save for movement ${movement.id} deferred, queued for background auto-sync:`, e);
      // Only keep in unsynced queue if the cloud write genuinely failed
      const unsynced = getLocalCache<Movement[]>('lys_unsynced_movements', []);
      if (!unsynced.some(m => m.id === movement.id)) {
        unsynced.push(movement);
        setLocalCache('lys_unsynced_movements', unsynced);
      }
    }

    // 4. Also update shared settings/movements_registry
    if (cloudSaved) {
      try {
        const regRef = doc(db, 'settings', 'movements_registry');
        const regSnap = await withTimeout(getDoc(regRef), 3000).catch(() => null);
        const currentList: Movement[] = regSnap?.exists() && Array.isArray(regSnap.data()?.movements) ? regSnap.data().movements : [];
        const updatedList = [movement, ...currentList.filter(m => m.id !== movement.id)];
        const cleanReg = cleanFirestoreData({ movements: updatedList, lastUpdated: new Date().toISOString() });
        await executeWithBackoff(async () => {
          await withTimeout(setDoc(regRef, cleanReg), 4000);
        }).catch(() => null);
      } catch (e) {}
    }
  },

  async deleteMovement(id: string): Promise<void> {
    const colPath = 'movements';

    // 1. Delete locally
    const localMovements = getLocalCache<Movement[]>('lys_cache_movements', []);
    const filtered = localMovements.filter(m => m.id !== id);
    setLocalCache('lys_cache_movements', filtered);

    // 2. Remove from unsynced queue
    const unsynced = getLocalCache<Movement[]>('lys_unsynced_movements', []);
    const filteredUnsynced = unsynced.filter(m => m.id !== id);
    setLocalCache('lys_unsynced_movements', filteredUnsynced);

    // 3. Delete from backend server
    try {
      fetch(getApiUrl(`/api/movements/${encodeURIComponent(id)}`), {
        method: 'DELETE'
      }).catch(() => null);
    } catch (e) {}

    // 4. Delete from Firestore
    try {
      await withTimeout(deleteDoc(doc(db, colPath, id)), 3000);
    } catch (e) {
      console.warn(`Cloud delete for movement ${id} deferred:`, e);
    }
  },

  async syncUnsyncedMovements(): Promise<number> {
    const unsynced = getLocalCache<Movement[]>('lys_unsynced_movements', []);
    if (unsynced.length === 0) return 0;
    
    let count = 0;
    const colPath = 'movements';
    
    for (const m of unsynced) {
      if (!m || !m.id) continue;
      try {
        const cleanMov = cleanFirestoreData(m);
        await executeWithBackoff(async () => {
          await withTimeout(setDoc(doc(db, colPath, m.id), cleanMov), 6000);
        });
        count++;
        // Remove from unsynced queue
        const current = getLocalCache<Movement[]>('lys_unsynced_movements', []);
        setLocalCache('lys_unsynced_movements', current.filter(x => x.id !== m.id));
        // Polite delay between individual document writes
        await new Promise(r => setTimeout(r, 200));
      } catch (err) {
        console.warn(`Could not sync movement ${m.id} to Firestore collection, deferring:`, err);
      }
    }

    // Push current consolidated list to shared movements_registry
    try {
      const allLocal = getLocalCache<Movement[]>('lys_cache_movements', []);
      if (allLocal.length > 0) {
        const regRef = doc(db, 'settings', 'movements_registry');
        const cleanReg = cleanFirestoreData({ movements: allLocal, lastUpdated: new Date().toISOString() });
        await executeWithBackoff(async () => {
          await withTimeout(setDoc(regRef, cleanReg), 6000);
        }).catch(() => null);
      }
    } catch (e) {}

    return count;
  },

  // ------------------ 4. SERVICES CATALOG ------------------

  async getServices(): Promise<CatalogService[]> {
    const colPath = 'services';
    try {
      const snap = await withTimeout(getDocs(collection(db, colPath)), 3000);
      if (snap.empty) {
        // Self-bootstrap initial items from local constants to save setup time
        const initialServices: CatalogService[] = SERVICES.map(s => {
          return {
            id: s.id,
            name: s.name,
            label: s.label,
            description: s.description,
            features: s.features,
            isFeatured: s.isFeatured ?? false,
            isHidden: (s as any).isHidden ?? false,
            basePrice: s.basePrice || 15000,
            prices: s.prices || { auto: 15000, suv: 20000, pickup: 30000 },
            duration: s.duration || 60
          };
        });
        
        setLocalCache('lys_cache_services', initialServices);
        return initialServices;
      }

      const rawList: CatalogService[] = [];
      snap.forEach(d => {
        const item = d.data() as CatalogService;
        const docId = item.id || d.id;
        const staticMatch = SERVICES.find(s => s.id === docId);
        const normalized: CatalogService = {
          ...item,
          id: docId,
          duration: item.duration || staticMatch?.duration || 60
        };
        rawList.push(normalized);
      });

      const list = normalizeCatalogServices(rawList);
      setLocalCache('lys_cache_services', list);
      return list;
    } catch (e) {
      console.warn("Firestore getServices error/timeout, using fallback:", e);
      const cached = getLocalCache<CatalogService[]>('lys_cache_services', SERVICES.map(s => ({
        id: s.id,
        name: s.name,
        label: s.label,
        description: s.description,
        features: s.features,
        isFeatured: s.isFeatured ?? false,
        isHidden: (s as any).isHidden ?? false,
        basePrice: s.basePrice || 20000,
        prices: s.prices || { auto: 20000, suv: 25000, pickup: 30000 },
        duration: s.duration || 60
      })));
      return normalizeCatalogServices(cached);
    }
  },

  async saveService(service: CatalogService): Promise<void> {
    const colPath = 'services';
    const cleanPayload: CatalogService = {
      id: service.id,
      name: service.name,
      label: service.label || '',
      description: service.description || '',
      features: Array.isArray(service.features) ? service.features : [],
      isFeatured: Boolean(service.isFeatured),
      ...(service.isHidden ? { isHidden: true } : {}),
      basePrice: Number(service.basePrice) || 0,
      prices: {
        auto: Number(service.prices?.auto ?? service.basePrice) || 0,
        suv: Number(service.prices?.suv ?? service.basePrice) || 0,
        pickup: Number(service.prices?.pickup ?? service.basePrice) || 0,
      },
      duration: Math.max(15, Math.round(Number(service.duration) || 60)),
    };

    // Save locally immediately
    const localServices = getLocalCache<CatalogService[]>('lys_cache_services', []);
    const filtered = normalizeCatalogServices([
      ...localServices.filter(s => s.id !== cleanPayload.id),
      cleanPayload,
    ]);
    setLocalCache('lys_cache_services', filtered);

    try {
      await withTimeout(setDoc(doc(db, colPath, cleanPayload.id), cleanPayload, { merge: true }), 8000);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('lys_catalog_updated'));
      }
    } catch (e: any) {
      handleFirestoreError(e, OperationType.WRITE, `${colPath}/${cleanPayload.id}`);
      const isPerm =
        e?.code === 'permission-denied' ||
        String(e?.message || '').toLowerCase().includes('permission');
      throw new Error(
        isPerm
          ? `Falta conectar tu cuenta Google Admin para guardar "${cleanPayload.name}" en la nube. Tocá "Conectar con Google" arriba.`
          : `No se pudo guardar "${cleanPayload.name}" en la nube (${e?.message || 'error de conexión'}).`
      );
    }
  },

  async deleteService(serviceId: string): Promise<void> {
    const colPath = 'services';

    // Delete locally
    const localServices = getLocalCache<CatalogService[]>('lys_cache_services', []);
    const filtered = localServices.filter(s => s.id !== serviceId);
    setLocalCache('lys_cache_services', filtered);

    try {
      await withTimeout(deleteDoc(doc(db, colPath, serviceId)), 2500);
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${colPath}/${serviceId}`);
    }
  },

  // ------------------ 5. VEHICLES CONFIG ------------------

  async getVehicles(): Promise<CatalogVehicle[]> {
    const colPath = 'vehicles';
    try {
      const snap = await withTimeout(getDocs(collection(db, colPath)), 3000);
      if (snap.empty) {
        // Self-bootstrap initial vehicles
        const initialVehicles: CatalogVehicle[] = VEHICLES.map(v => {
          let extraPrice = 0;
          if (v.id === 'suv') extraPrice = 5000;
          if (v.id === 'pickup') extraPrice = 15000;
          return {
            id: v.id,
            name: v.name,
            icon: v.icon,
            examples: v.examples,
            extraPrice
          };
        });

        setLocalCache('lys_cache_vehicles', initialVehicles);
        return initialVehicles;
      }

      const list: CatalogVehicle[] = [];
      snap.forEach(d => {
        list.push(d.data() as CatalogVehicle);
      });
      setLocalCache('lys_cache_vehicles', list);
      return list;
    } catch (e) {
      console.warn("Firestore getVehicles error/timeout, using fallback:", e);
      return getLocalCache<CatalogVehicle[]>('lys_cache_vehicles', VEHICLES.map(v => ({
        id: v.id,
        name: v.name,
        icon: v.icon,
        examples: v.examples,
        extraPrice: v.id === 'suv' ? 5000 : (v.id === 'pickup' ? 15000 : 0)
      })));
    }
  },

  async saveVehicle(vehicle: CatalogVehicle): Promise<void> {
    const colPath = 'vehicles';

    // Save locally
    const localVehicles = getLocalCache<CatalogVehicle[]>('lys_cache_vehicles', []);
    const filtered = localVehicles.filter(v => v.id !== vehicle.id);
    filtered.push(vehicle);
    setLocalCache('lys_cache_vehicles', filtered);

    try {
      await withTimeout(setDoc(doc(db, colPath, vehicle.id), vehicle), 2500);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, `${colPath}/${vehicle.id}`);
    }
  },

  // ------------------ 6. DYNAMIC GALLERY PHOTOS ------------------

  async getGallery(): Promise<GalleryPhoto[]> {
    const colPath = 'gallery';
    try {
      const snap = await withTimeout(getDocs(collection(db, colPath)), 3000);
      if (snap.empty) {
        // Self-bootstrap visual defaults if desired
        const defaultPhotos: GalleryPhoto[] = [
          {
            id: 'demo-1',
            url: 'https://images.unsplash.com/photo-1601362840469-51e4d8d59085?auto=format&fit=crop&q=80&w=600',
            title: 'Detallado de Llantas & Carrocería',
            description: 'Aplicación técnica de Koch Chemie Gentle Snow Foam y remoción profunda en BMW Serie 3.',
            createdAt: new Date().toISOString()
          },
          {
            id: 'demo-2',
            url: 'https://images.unsplash.com/photo-1563720223185-11003d516935?auto=format&fit=crop&q=80&w=600',
            title: 'Interiores Libres de Polvo',
            description: 'Acondicionado absoluto con Top Star, dejando un acabado mate sedoso, antiestático y con aroma premium.',
            createdAt: new Date().toISOString()
          },
          {
            id: 'demo-3',
            url: 'https://images.unsplash.com/photo-1520340356584-f9917d1ecc6f?auto=format&fit=crop&q=80&w=600',
            title: 'Protector Wax Aplicación Full',
            description: 'Brillo húmedo extremo, efecto lotus de autolimpieza e hidrofobia duradera hasta por 3 meses.',
            createdAt: new Date().toISOString()
          }
        ];

        setLocalCache('lys_cache_gallery', defaultPhotos);
        return defaultPhotos;
      }

      const list: GalleryPhoto[] = [];
      snap.forEach(d => {
        list.push(d.data() as GalleryPhoto);
      });
      const sorted = list.sort((a,b) => b.createdAt.localeCompare(a.createdAt));
      setLocalCache('lys_cache_gallery', sorted);
      return sorted;
    } catch (e) {
      console.warn("Firestore getGallery error/timeout, using fallback:", e);
      return getLocalCache<GalleryPhoto[]>('lys_cache_gallery', []);
    }
  },

  async addGalleryPhoto(photo: GalleryPhoto): Promise<void> {
    const colPath = 'gallery';

    const sanitizedPhoto: GalleryPhoto = {
      ...photo,
      url: sanitizeImageUrl(photo.url)
    };

    // Save locally
    const localGallery = getLocalCache<GalleryPhoto[]>('lys_cache_gallery', []);
    const filtered = localGallery.filter(p => p.id !== sanitizedPhoto.id);
    filtered.unshift(sanitizedPhoto);
    setLocalCache('lys_cache_gallery', filtered);

    try {
      await withTimeout(setDoc(doc(db, colPath, sanitizedPhoto.id), sanitizedPhoto), 2500);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, `${colPath}/${sanitizedPhoto.id}`);
    }
  },

  async deleteGalleryPhoto(photoId: string): Promise<void> {
    const colPath = 'gallery';

    // Delete locally
    const localGallery = getLocalCache<GalleryPhoto[]>('lys_cache_gallery', []);
    const filtered = localGallery.filter(p => p.id !== photoId);
    setLocalCache('lys_cache_gallery', filtered);

    try {
      await withTimeout(deleteDoc(doc(db, colPath, photoId)), 2500);
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${colPath}/${photoId}`);
    }
  },

  async restoreDefaultGallery(): Promise<GalleryPhoto[]> {
    const colPath = 'gallery';
    const defaultPhotos: GalleryPhoto[] = [
      {
        id: 'demo-1',
        url: 'https://images.unsplash.com/photo-1601362840469-51e4d8d59085?auto=format&fit=crop&q=80&w=600',
        title: 'Detallado de Llantas & Carrocería',
        description: 'Aplicación técnica de Koch Chemie Gentle Snow Foam y remoción profunda en BMW Serie 3.',
        createdAt: new Date().toISOString()
      },
      {
        id: 'demo-2',
        url: 'https://images.unsplash.com/photo-1563720223185-11003d516935?auto=format&fit=crop&q=80&w=600',
        title: 'Interiores Libres de Polvo',
        description: 'Acondicionado absoluto con Top Star, dejando un acabado mate sedoso, antiestático y con aroma premium.',
        createdAt: new Date().toISOString()
      },
      {
        id: 'demo-3',
        url: 'https://images.unsplash.com/photo-1520340356584-f9917d1ecc6f?auto=format&fit=crop&q=80&w=600',
        title: 'Protector Wax Aplicación Full',
        description: 'Brillo húmedo extremo, efecto lotus de autolimpieza e hidrofobia duradera hasta por 3 meses.',
        createdAt: new Date().toISOString()
      }
    ];

    setLocalCache('lys_cache_gallery', defaultPhotos);
    try {
      const batch = writeBatch(db);
      defaultPhotos.forEach(p => {
        batch.set(doc(db, colPath, p.id), p);
      });
      await withTimeout(batch.commit(), 3000);
    } catch (e) {
      console.warn("restoreDefaultGallery cloud write failed, saved locally:", e);
    }
    return defaultPhotos;
  },

  // ------------------ 8. DOMICILIO CONFIG ------------------
  async getDomicilioConfig(): Promise<DomicilioConfig> {
    const defaults: DomicilioConfig = {
      enabled: true,
      extraPrice: 5000,
      bufferMinutes: 45,
      city: 'Cipolletti',
      whatsappHelpPhone: '2995760611'
    };
    try {
      const snap = await withTimeout(getDoc(doc(db, 'settings', 'domicilio_config')), 3000);
      if (snap.exists()) {
        const data = snap.data() as DomicilioConfig;
        const merged = { ...defaults, ...data };
        setLocalCache('lys_cache_domicilio_config', merged);
        return merged;
      }
    } catch (e) {
      console.warn('Error fetching domicilio config, using local:', e);
    }
    return getLocalCache<DomicilioConfig>('lys_cache_domicilio_config', defaults);
  },

  async saveDomicilioConfig(config: DomicilioConfig): Promise<void> {
    setLocalCache('lys_cache_domicilio_config', config);
    try {
      const clean = cleanFirestoreData(config);
      await withTimeout(setDoc(doc(db, 'settings', 'domicilio_config'), clean, { merge: true }), 4000);
    } catch (e) {
      console.warn('Error saving domicilio config to Firestore:', e);
    }
  },

  async savePushAgendaSnapshot(bookings: Booking[]): Promise<void> {
    try {
      const now = new Date();
      const todayStr = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Argentina/Buenos_Aires',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);

      // Keep only today & upcoming REAL client bookings (privacy-safe: first name only, no phone/address, exclude manual blocks)
      const upcoming = bookings
        .filter((b) => {
          if (!b || !b.id || !b.fecha || b.fecha < todayStr || b.estado === 'cancelado') return false;
          const tipo = String(b.tipo || '').toUpperCase();
          const nombre = String(b.nombre || '').toUpperCase();
          const servicio = String(b.servicio || '').toUpperCase();
          if (
            tipo === 'BLOQUEO' ||
            nombre.includes('BLOQUEADO') ||
            servicio.includes('BLOQUEO') ||
            b.id.startsWith('block_') ||
            b.id.startsWith('slot_')
          ) {
            return false;
          }
          return true;
        })
        .slice(0, 120)
        .map((b) => ({
          id: b.id,
          fecha: b.fecha,
          hora: b.hora,
          nombre: (b.nombre || 'Cliente').trim().split(/\s+/)[0].slice(0, 40),
          tipo: (b.tipo || 'Auto').slice(0, 40),
          servicio: (b.servicio || 'Lavado').slice(0, 120),
          estado: b.estado || 'confirmado',
          blockedSlots: sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio),
        }));

      const clean = cleanFirestoreData({
        bookings: upcoming,
        lastUpdated: new Date().toISOString(),
      });
      await withTimeout(setDoc(doc(db, 'settings', 'push_agenda_sync'), clean), 4000);
    } catch {
      // Non-fatal if user is not signed in with Google Admin
    }
  },

  async importFromGoogleSheets(customUrl?: string): Promise<{ success: boolean; count: number; error?: string }> {
    try {
      const url = customUrl || 'https://docs.google.com/spreadsheets/d/1SDYaW0TBtLao-QJOC6TVlkoaRG7x6Ft4GcPudlGzbZc/export?format=csv';
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error('No se pudo acceder a la planilla de Google. Verificá que esté compartida para que cualquiera con el enlace pueda leerla.');
      }
      const csvText = await response.text();
      const lines = csvText.split('\n');
      let count = 0;
      
      const batchList: Booking[] = [];
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        
        // CSV parser to correctly handle quotes
        const r: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let j = 0; j < line.length; j++) {
          const char = line[j];
          if (char === '"') {
            inQuotes = !inQuotes;
          } else if (char === ',' && !inQuotes) {
            r.push(cur);
            cur = '';
          } else {
            cur += char;
          }
        }
        r.push(cur);

        if (r.length < 5) continue; // Skip incomplete lines
        
        const id = r[0]?.trim();
        const fecha = r[1]?.trim();
        let hora = r[2]?.trim() || '';
        const servicio = r[3]?.trim() || 'MANUAL';
        const nombre = r[4]?.trim() || 'TURNO';
        const telefono = r[5]?.trim() || '00000000';
        const direccion = r[6]?.trim() || 'Venezuela 1659 (Domicilio)';
        let estado = (r[7]?.trim() || 'pendiente').toLowerCase();
        
        if (!id || !fecha || !hora) continue;

        // Ensure hora has length 5 (e.g., 9:00 -> 09:00)
        if (hora.length === 4) {
          hora = '0' + hora;
        }
        if (hora.length !== 5) {
          continue; // Skip invalid hour formats
        }

        if (!['pendiente', 'confirmado', 'hecho', 'cancelado'].includes(estado)) {
          estado = 'pendiente';
        }

        // Deduce vehicle type 'tipo' matching size rules
        let tipo = 'Auto';
        const servLower = servicio.toLowerCase();
        const nameLower = nombre.toLowerCase();
        if (servLower.includes('camioneta') || servLower.includes('suv')) {
          tipo = 'SUV / Camioneta Chica';
        } else if (servLower.includes('pickup') || servLower.includes('pick-up') || servLower.includes('utilitario')) {
          tipo = 'Pick-up / Utilitario';
        } else if (servLower.includes('manual') || nameLower.includes('bloqueado')) {
          tipo = 'MANUAL';
        }

        const b: Booking = {
          id,
          fecha,
          hora,
          tipo,
          servicio: servicio.substring(0, 150),
          nombre: nombre.substring(0, 150),
          telefono: telefono.substring(0, 50),
          direccion: direccion.substring(0, 500),
          estado: estado as Booking['estado']
        };

        batchList.push(b);
      }

      // Save each to Firestore
      for (const booking of batchList) {
        const isBlocked = booking.nombre.includes('BLOQUEADO') || booking.servicio.includes('MANUAL');
        await this.createBooking(booking, isBlocked);
        count++;
      }

      return { success: true, count };
    } catch (e: any) {
      console.error('Error importing from Google Sheets:', e);
      return { success: false, count: 0, error: e.message || String(e) };
    }
  },

  async importCajaFromGoogleSheets(customUrl?: string): Promise<{ success: boolean; count: number; error?: string }> {
    try {
      // Construct the URL to target the "Caja" tab as CSV
      let url = 'https://docs.google.com/spreadsheets/d/1SDYaW0TBtLao-QJOC6TVlkoaRG7x6Ft4GcPudlGzbZc/gviz/tq?tqx=out:csv&sheet=Caja';
      if (customUrl) {
        let clean = customUrl.trim();
        if (clean.includes('/edit')) {
          url = clean.replace(/\/edit.*/, '/gviz/tq?tqx=out:csv&sheet=Caja');
        } else {
          url = clean;
        }
      }

      console.log('Fetching Google Sheet for Caja from:', url);
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error('No se pudo acceder a la pestaña "Caja" de la planilla de Google. Verificá que la planilla esté compartida públicamente.');
      }
      const csvText = await response.text();
      const lines = csvText.split('\n');
      if (lines.length <= 1) {
        return { success: true, count: 0 };
      }

      // Parse headers from the first line
      const firstLiner: string[] = [];
      let curHeader = '';
      let inHeaderQuotes = false;
      const firstLineStr = lines[0].trim();
      for (let j = 0; j < firstLineStr.length; j++) {
        const char = firstLineStr[j];
        if (char === '"') {
          inHeaderQuotes = !inHeaderQuotes;
        } else if (char === ',' && !inHeaderQuotes) {
          firstLiner.push(curHeader);
          curHeader = '';
        } else {
          curHeader += char;
        }
      }
      firstLiner.push(curHeader);

      const headers = firstLiner.map(h => 
        h.trim()
         .toLowerCase()
         .normalize("NFD")
         .replace(/[\u0300-\u036f]/g, "")
         .replace(/[^a-z0-9_]/g, '')
      );

      console.log('Caja Sheet headers found:', headers);

      // Find indices or fall back to default indexes (id, fecha, tipo, categoria, concepto, monto_ars, medio, estado, factura, turno_id, cliente, notas)
      let idxId = headers.findIndex(h => h === 'id');
      let idxFecha = headers.findIndex(h => h.includes('fecha') || h === 'dia' || h === 'date');
      let idxTipo = headers.findIndex(h => h.includes('tipo') || h === 'type');
      let idxCategoria = headers.findIndex(h => h.includes('categoria') || h === 'category');
      let idxConcepto = headers.findIndex(h => h.includes('concepto') || h.includes('descripcion') || h === 'concept' || h === 'description');
      let idxMonto = headers.findIndex(h => h.includes('monto') || h.includes('importe') || h === 'amount');
      let idxMedio = headers.findIndex(h => h.includes('medio') || h.includes('forma') || h === 'method' || h.includes('pago'));
      let idxEstado = headers.findIndex(h => h.includes('estado') || h === 'status');
      let idxFactura = headers.findIndex(h => h.includes('factura') || h === 'invoice');
      let idxCliente = headers.findIndex(h => h.includes('cliente') || h === 'client' || h === 'customer');
      let idxNotas = headers.findIndex(h => h.includes('notas') || h.includes('nota') || h === 'notes' || h.includes('obs'));

      // Fallback to sequential index design matching: id, fecha, tipo, categoria, concepto, monto_ars, medio, estado, factura, turno_id, cliente, notas
      if (idxId === -1) idxId = 0;
      if (idxFecha === -1) idxFecha = 1;
      if (idxTipo === -1) idxTipo = 2;
      if (idxCategoria === -1) idxCategoria = 3;
      if (idxConcepto === -1) idxConcepto = 4;
      if (idxMonto === -1) idxMonto = 5;
      if (idxMedio === -1) idxMedio = 6;
      if (idxEstado === -1) idxEstado = 7;
      if (idxFactura === -1) idxFactura = 8;
      // Index 9 is turno_id, skip it
      if (idxCliente === -1) idxCliente = 10;
      if (idxNotas === -1) idxNotas = 11;

      console.log('Resolved Caja column indices:', {
        idxId, idxFecha, idxTipo, idxCategoria, idxConcepto, idxMonto, idxMedio, idxEstado, idxFactura, idxCliente, idxNotas
      });

      let count = 0;
      const batchList: Movement[] = [];

      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;

        // CSV parser to correctly handle quotes
        const r: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let j = 0; j < line.length; j++) {
          const char = line[j];
          if (char === '"') {
            inQuotes = !inQuotes;
          } else if (char === ',' && !inQuotes) {
            r.push(cur);
            cur = '';
          } else {
            cur += char;
          }
        }
        r.push(cur);

        // Check if we have minimum columns needed for a record
        if (r.length < 5) continue;

        const rawFecha = r[idxFecha]?.trim();
        if (!rawFecha) continue;

        // Parse date
        let fecha = rawFecha;
        if (/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
          // Already YYYY-MM-DD
        } else {
          const parts = fecha.split(/[\/\-]/);
          if (parts.length === 3) {
            let p0 = parts[0].trim();
            let p1 = parts[1].trim();
            let p2 = parts[2].trim();
            if (p0.length === 4) {
              // YYYY-MM-DD or YYYY/MM/DD
              fecha = `${p0}-${p1.padStart(2, '0')}-${p2.padStart(2, '0')}`;
            } else {
              // DD/MM/YYYY or D/M/YYYY
              let year = p2;
              if (year.length === 2) year = '20' + year;
              fecha = `${year}-${p1.padStart(2, '0')}-${p0.padStart(2, '0')}`;
            }
          }
        }

        // Validate size/format of date
        if (fecha.length !== 10) continue;

        // Parse tipo
        let tipoVal = (r[idxTipo]?.trim() || 'Ingreso').toLowerCase();
        let tipo: 'Ingreso' | 'Gasto' = 'Ingreso';
        if (tipoVal.includes('gasto') || tipoVal.includes('egreso') || tipoVal.includes('out') || tipoVal.includes('spend')) {
          tipo = 'Gasto';
        }

        // Parse category and concept
        const categoria = (r[idxCategoria]?.trim() || (tipo === 'Ingreso' ? 'Servicios' : 'Gastos Generales')).substring(0, 150);
        const concepto = (r[idxConcepto]?.trim() || 'Importado de planilla').substring(0, 500);

        // Parse amount
        let rawMonto = r[idxMonto]?.trim() || '0';
        rawMonto = rawMonto.replace(/[^0-9,\.\-]/g, '');
        if (rawMonto.includes(',') && rawMonto.includes('.')) {
          rawMonto = rawMonto.replace(/\./g, '').replace(/,/g, '.');
        } else if (rawMonto.includes(',')) {
          const parts = rawMonto.split(',');
          if (parts[parts.length - 1].length === 2) {
            rawMonto = rawMonto.replace(/,/g, '.');
          } else {
            rawMonto = rawMonto.replace(/,/g, '');
          }
        }
        const monto_ars = parseFloat(rawMonto) || 0;
        if (monto_ars <= 0) continue; // Skip zero/invalid entries

        const medio = (r[idxMedio]?.trim() || 'Efectivo').substring(0, 150);

        // Parse status
        let estadoVal = (r[idxEstado]?.trim() || 'Pagado').toLowerCase();
        let estado: 'Pagado' | 'Pendiente' = 'Pagado';
        if (estadoVal.includes('pend') || estadoVal.includes('debe')) {
          estado = 'Pendiente';
        }

        const factura = (r[idxFactura]?.trim() || '').substring(0, 200);
        const cliente = (r[idxCliente]?.trim() || '').substring(0, 200);
        const notas = (r[idxNotas]?.trim() || '').substring(0, 2000);

        // Deterministic ID or sequential fallback
        const id = (idxId !== -1 && r[idxId]?.trim()) 
          ? r[idxId]?.trim() 
          : `mov_${fecha}_${concepto.replace(/[^a-zA-Z0-9]/g, '')}_${monto_ars}_${i}`;

        const m: Movement = {
          id,
          fecha,
          tipo,
          categoria,
          concepto,
          monto_ars,
          medio,
          estado,
          factura,
          cliente,
          notas
        } as Movement;

        batchList.push(m);
      }

      console.log(`Parsed ${batchList.length} movements of Caja. Starting insertion...`);

      // Save each to Firestore and Local Cache
      for (const movement of batchList) {
        await this.saveMovement(movement);
        count++;
      }

      return { success: true, count };
    } catch (e: any) {
      console.error('Error importing caja from Google Sheets:', e);
      return { success: false, count: 0, error: e.message || String(e) };
    }
  },

  // ------------------ 8. FACTURACIÓN ELECTRÓNICA DIRECTA ARCA ------------------

  async getArcaConfig(): Promise<ArcaConfig> {
    const defaultConfig: ArcaConfig = {
      cuit: '20411564550',
      razonSocial: 'LyS Lavados',
      puntoVenta: 2,
      tipoComprobanteDefault: 11, // Factura C
      conceptoDefault: 2, // Servicios
      domicilioComercial: 'Venezuela 1659, Cipolletti, Río Negro',
      inicioActividades: '01/01/2024',
      condicionIva: 'Responsable Monotributo',
      production: true,
      apiHost: ''
    };

    try {
      const docRef = doc(db, 'config', 'arca');
      const snap = await withTimeout(getDoc(docRef), 3000);
      if (snap.exists()) {
        const data = snap.data() as Partial<ArcaConfig>;
        const merged = { ...defaultConfig, ...data };
        setLocalCache('lys_arca_config', merged);
        return merged;
      }
    } catch (e) {
      console.warn('Could not load arca config from firestore, using local cache:', e);
    }

    return getLocalCache<ArcaConfig>('lys_arca_config', defaultConfig);
  },

  async saveArcaConfig(config: ArcaConfig): Promise<void> {
    setLocalCache('lys_arca_config', config);
    try {
      const docRef = doc(db, 'config', 'arca');
      await withTimeout(setDoc(docRef, cleanFirestoreData(config), { merge: true }), 4000);
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, 'config/arca');
    }
  },

  async getArcaFacturas(): Promise<ArcaFacturaRecord[]> {
    // 1. Fetch static facturas (/facturas_arca.json) lazily at runtime (not bundled in client JS)
    const staticFacturas: ArcaFacturaRecord[] = [];
    const fetchStatic = fetch('/facturas_arca.json', { signal: AbortSignal.timeout(1200) })
      .then(async res => {
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (Array.isArray(json)) staticFacturas.push(...json);
        }
      })
      .catch(() => null);

    // 2. Fetch shared registry from Firestore settings
    const sharedSettingsFacturas: ArcaFacturaRecord[] = [];
    const fetchSharedSettings = withTimeout(
      getDoc(doc(db, 'settings', 'arca_facturas')).then(settingsSnap => {
        if (settingsSnap && settingsSnap.exists()) {
          const data = settingsSnap.data();
          if (Array.isArray(data?.facturas)) {
            sharedSettingsFacturas.push(...data.facturas);
          }
        }
      }),
      1500
    ).catch(() => null);

    // 3. Fetch from dedicated facturas collection in Firestore
    const firestoreFacturas: ArcaFacturaRecord[] = [];
    const fetchFirestore = withTimeout(
      getDocs(collection(db, 'facturas')).then(snap => {
        snap.forEach(d => {
          const item = d.data() as ArcaFacturaRecord;
          if (item && item.id) firestoreFacturas.push(item);
        });
      }),
      1500
    ).catch(() => null);

    // 4. Fetch from backend server with tight timeout (prevents Render sleeping server from hanging UI)
    const serverFacturas: ArcaFacturaRecord[] = [];
    const fetchServer = (async () => {
      try {
        const cfg = getLocalCache<ArcaConfig | null>('lys_arca_config', null);
        let base = cfg?.apiHost?.trim().replace(/\/$/, '') || '';
        if (typeof window !== 'undefined') {
          const host = window.location.hostname;
          const isLocalOrRunApp = host.includes('localhost') || host === '127.0.0.1' || host.includes('run.app');
          if (isLocalOrRunApp) {
            base = '';
          } else if (!base) {
            // If on static host, only ping if user configured apiHost to avoid waking sleeping Render free tier
            return;
          }
        }
        const endpoint = base ? `${base}/api/arca/facturas` : '/api/arca/facturas';
        if (!endpoint) return;
        const res = await fetch(endpoint, { signal: AbortSignal.timeout(1800) }).catch(() => null);
        if (res && res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const json = await res.json().catch(() => null);
            if (json && json.success && Array.isArray(json.facturas)) {
              serverFacturas.push(...json.facturas);
            }
          }
        }
      } catch (e) {}
    })();

    // Wait for all in parallel (max 1.8s)
    await Promise.allSettled([fetchStatic, fetchSharedSettings, fetchFirestore, fetchServer]);

    // 5. Local cached and unsynced facturas
    const cachedFacturas = getLocalCache<ArcaFacturaRecord[]>('lys_arca_facturas', []);
    const unsyncedFacturas = getLocalCache<ArcaFacturaRecord[]>('lys_unsynced_facturas', []);

    // Merge and deduplicate by key (puntoVenta + cbteNro) and id
    const map = new Map<string, ArcaFacturaRecord>();
    for (const f of [
      ...staticFacturas, 
      ...serverFacturas, 
      ...firestoreFacturas, 
      ...sharedSettingsFacturas, 
      ...cachedFacturas,
      ...unsyncedFacturas
    ]) {
      if (f && f.cbteNro) {
        const key = `${f.puntoVenta || 2}_${f.cbteNro}`;
        const existing = map.get(key);
        if (!existing) {
          map.set(key, f);
        } else {
          // Merge preserving QR and details
          map.set(key, {
            ...existing,
            ...f,
            qrBase64: f.qrBase64 || existing.qrBase64,
            qrUrl: f.qrUrl || existing.qrUrl
          });
        }
      }
    }

    const merged = Array.from(map.values()).sort((a, b) => Number(b.cbteNro) - Number(a.cbteNro));
    setLocalCache('lys_arca_facturas', merged);

    // If user is admin and the shared settings registry is missing entries, backfill it in background
    if (auth.currentUser && auth.currentUser.email?.toLowerCase() === 'leandro.saralegui@gmail.com') {
      if (merged.length > sharedSettingsFacturas.length) {
        const sRef = doc(db, 'settings', 'arca_facturas');
        const cleanPayload = cleanFirestoreData({ facturas: merged, lastUpdated: new Date().toISOString() });
        setDoc(sRef, cleanPayload, { merge: true }).catch(() => null);
      }
    }

    return merged;
  },

  async saveArcaFactura(factura: ArcaFacturaRecord): Promise<void> {
    // 1. Cache locally
    const cached = getLocalCache<ArcaFacturaRecord[]>('lys_arca_facturas', []);
    const updated = [factura, ...cached.filter(f => f.id !== factura.id && Number(f.cbteNro) !== Number(factura.cbteNro))];
    setLocalCache('lys_arca_facturas', updated);

    // Add to unsynced queue
    const unsynced = getLocalCache<ArcaFacturaRecord[]>('lys_unsynced_facturas', []);
    const updatedUnsynced = [factura, ...unsynced.filter(f => f.id !== factura.id)];
    setLocalCache('lys_unsynced_facturas', updatedUnsynced);

    let writeSucceeded = false;

    // 2. Persist to shared Firestore settings/arca_facturas (cross-device source of truth)
    try {
      const settingsRef = doc(db, 'settings', 'arca_facturas');
      const snap = await withTimeout(getDoc(settingsRef), 3000).catch(() => null);
      const currentList: ArcaFacturaRecord[] = snap?.exists() && Array.isArray(snap.data()?.facturas) ? snap.data().facturas : [];
      const mergedList = [factura, ...currentList.filter(f => f.id !== factura.id && Number(f.cbteNro) !== Number(factura.cbteNro))];
      const cleanPayload = cleanFirestoreData({ facturas: mergedList, lastUpdated: new Date().toISOString() });
      await withTimeout(setDoc(settingsRef, cleanPayload), 4000);
      writeSucceeded = true;
    } catch (err) {
      console.warn('Could not save to settings/arca_facturas:', err);
    }

    // 2b. Persist individual factura to settings/factura_{id}
    try {
      const cleanDoc = cleanFirestoreData(factura);
      await withTimeout(setDoc(doc(db, 'settings', `factura_${factura.id}`), cleanDoc), 3000);
      writeSucceeded = true;
    } catch (e) {}

    // 3. Persist to dedicated collection facturas/{id}
    try {
      const docRef = doc(db, 'facturas', factura.id);
      const cleanFactura = cleanFirestoreData(factura);
      await withTimeout(setDoc(docRef, cleanFactura), 3500);
      writeSucceeded = true;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, `facturas/${factura.id}`);
    }

    // 4. Persist to Node backend server
    try {
      const cfg = await this.getArcaConfig().catch(() => null);
      let base = cfg?.apiHost?.trim().replace(/\/$/, '') || '';
      if (typeof window !== 'undefined') {
        const host = window.location.hostname;
        const isLocalOrRunApp = host.includes('localhost') || host === '127.0.0.1' || host.includes('run.app');
        if (isLocalOrRunApp) {
          base = '';
        } else if (!base) {
          base = 'https://nueva-pagina.onrender.com';
        }
      }
      const endpoint = base ? `${base}/api/arca/facturas` : '/api/arca/facturas';
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(factura)
      }).catch(err => console.warn('Could not sync factura to backend:', err));
    } catch (e) {}

    // If successfully written remotely, remove from unsynced queue
    if (writeSucceeded) {
      const freshQueue = getLocalCache<ArcaFacturaRecord[]>('lys_unsynced_facturas', []);
      setLocalCache('lys_unsynced_facturas', freshQueue.filter(f => f.id !== factura.id));
    }

    // 5. Also synthesize and save the corresponding Movement in Caja
    const movId = factura.movementId || `mov_${factura.id}`;
    const movVal: Movement = {
      id: movId,
      fecha: factura.fechaIso || (factura.fechaEmision ? factura.fechaEmision.split('/').reverse().join('-') : new Date().toISOString().split('T')[0]),
      tipo: 'Ingreso',
      categoria: 'Lavado',
      concepto: factura.conceptoDescripcion || 'Servicio de Estética y Lavado Automotor',
      monto_ars: Number(factura.total) || 0,
      medio: 'Efectivo',
      estado: 'Pagado',
      factura: `${factura.tipoComprobanteNombre || 'FACTURA C'} Nº ${String(factura.puntoVenta).padStart(4, '0')}-${String(factura.cbteNro).padStart(8, '0')}`,
      cliente: factura.clienteNombre || 'Consumidor Final',
      facturado: true,
      cae: factura.cae,
      caeVto: factura.caeVto,
      facturaId: factura.id,
      notas: `Factura oficial ARCA emitida con CAE ${factura.cae}`
    };
    await this.saveMovement(movVal).catch(() => null);
  },

  /**
   * Real-time subscription to ARCA Facturas across devices
   */
  subscribeArcaFacturas(callback: (facturas: ArcaFacturaRecord[]) => void): () => void {
    try {
      const settingsRef = doc(db, 'settings', 'arca_facturas');
      return onSnapshot(settingsRef, (snap) => {
        if (snap.exists() && Array.isArray(snap.data()?.facturas)) {
          const remoteFacturas: ArcaFacturaRecord[] = snap.data().facturas;
          const cached = getLocalCache<ArcaFacturaRecord[]>('lys_arca_facturas', []);
          const map = new Map<string, ArcaFacturaRecord>();
          for (const f of [...remoteFacturas, ...cached]) {
            if (f && f.cbteNro) {
              const key = `${f.puntoVenta || 2}_${f.cbteNro}`;
              if (!map.has(key)) map.set(key, f);
            }
          }
          const merged = Array.from(map.values()).sort((a, b) => Number(b.cbteNro) - Number(a.cbteNro));
          setLocalCache('lys_arca_facturas', merged);
          callback(merged);
        }
      }, (err) => {
        console.warn('subscribeArcaFacturas notice:', err);
      });
    } catch (e) {
      return () => {};
    }
  },

  /**
   * Syncs any locally stored invoices that were created offline or before login
   */
  async syncUnsyncedFacturas(): Promise<number> {
    const unsynced = getLocalCache<ArcaFacturaRecord[]>('lys_unsynced_facturas', []);
    if (unsynced.length === 0) return 0;
    let count = 0;
    for (const f of unsynced) {
      try {
        await this.saveArcaFactura(f);
        count++;
        const current = getLocalCache<ArcaFacturaRecord[]>('lys_unsynced_facturas', []);
        setLocalCache('lys_unsynced_facturas', current.filter(x => x.id !== f.id));
      } catch (e) {
        console.warn('Could not sync factura to Firestore:', e);
      }
    }
    return count;
  },

  // ==========================================
  // MANTENIMIENTOS & FLOTAS (Admin)
  // Stored in settings/maintenance_clients (already permitted by live Firestore rules)
  // ==========================================
  async getMaintenanceClients(): Promise<import('../types.ts').MaintenanceClient[]> {
    const cached = getLocalCache<import('../types.ts').MaintenanceClient[]>('lys_maintenance_clients_v1', []);
    try {
      const ref = doc(db, 'settings', 'maintenance_clients');
      const snap = await withTimeout(getDoc(ref), 4000);
      if (snap.exists() && Array.isArray(snap.data()?.clients)) {
        const remote = snap.data().clients as import('../types.ts').MaintenanceClient[];
        setLocalCache('lys_maintenance_clients_v1', remote);
        return remote;
      }
      return cached;
    } catch (e) {
      console.warn('getMaintenanceClients fallback to cache:', e);
      return cached;
    }
  },

  async saveMaintenanceClients(
    clients: import('../types.ts').MaintenanceClient[]
  ): Promise<{ savedToCloud: boolean; error?: string }> {
    const cleanClients = JSON.parse(JSON.stringify(clients));
    setLocalCache('lys_maintenance_clients_v1', cleanClients);
    try {
      const ref = doc(db, 'settings', 'maintenance_clients');
      await withTimeout(
        setDoc(ref, {
          clients: cleanClients,
          updatedAt: new Date().toISOString(),
        }),
        5000
      );
      return { savedToCloud: true };
    } catch (e: any) {
      console.warn('saveMaintenanceClients cloud sync warning:', e);
      return { savedToCloud: false, error: e?.message || 'Error al guardar en la nube' };
    }
  },

  subscribeMaintenanceClients(
    callback: (clients: import('../types.ts').MaintenanceClient[]) => void
  ): () => void {
    try {
      const ref = doc(db, 'settings', 'maintenance_clients');
      return onSnapshot(
        ref,
        (snap) => {
          if (snap.exists() && Array.isArray(snap.data()?.clients)) {
            const remote = snap.data().clients as import('../types.ts').MaintenanceClient[];
            setLocalCache('lys_maintenance_clients_v1', remote);
            callback(remote);
          }
        },
        (err) => {
          console.warn('subscribeMaintenanceClients notice:', err);
        }
      );
    } catch {
      return () => {};
    }
  }
};

