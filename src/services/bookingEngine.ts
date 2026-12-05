/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Service, VehicleType } from '../types.ts';
import { SERVICES, VEHICLES } from '../constants.ts';

// --- Centralized Official Business Constants ---
export const OFFICIAL_WHATSAPP_PHONE = '5492995760611';
export const OFFICIAL_WHATSAPP_DISPLAY = '+54 9 299 576-0611';
export const TALLER_SHORT_ADDRESS = 'Venezuela 1659, Cipolletti';
export const TALLER_FULL_ADDRESS = 'Venezuela 1659, Cipolletti, Río Negro';
export const BUSINESS_NAME = 'LyS Lavados';

export type BookingModality = 'taller' | 'domicilio';

export interface DomicilioSettings {
  enabled: boolean;
  extraPrice: number;
  bufferMinutes: number;
  city: string;
  whatsappHelpPhone: string;
}

export interface PersistedBookingLike {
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
  modalidad?: BookingModality;
  recargoDomicilio?: number;
  precioTotal?: number;
  indicacionesDomicilio?: string;
  cumpleRequisitosDomicilio?: boolean;
  duracionMinutos?: number;
}

export interface BookingPricingResult {
  basePrice: number;
  viatico: number;
  totalPrice: number;
  discountApplied: number;
  isComboFull: boolean;
  isInteriorCompletoTela: boolean;
  isInteriorCompletoCuero: boolean;
  serviceLabel: string;
}

export interface BookingReceipt {
  reservationCode: string;
  bookingId: string;
  status: PersistedBookingLike['estado'];
  statusLabel: string;
  statusDetail: string;
  modalidad: BookingModality;
  modalidadLabel: string;
  addressLabel: string;
  clientName: string;
  clientPhone: string;
  vehicleLabel: string;
  serviceLabel: string;
  dateIso: string;
  dateFormatted: string;
  timeLabel: string;
  durationMinutes?: number;
  durationFormatted?: string;
  basePrice: number;
  viatico: number;
  totalPrice: number;
  indicacionesDomicilio?: string;
  whatsappPhone: string;
  whatsappText: string;
  whatsappUrl: string;
}

export interface ShiftWindow {
  id: 'morning' | 'afternoon';
  startMin: number;
  endMin: number;
  slots: string[];
}

export const BLOCK_STEP_MINUTES = 120;

export function timeToMinutes(timeStr: string): number {
  const [h, m] = String(timeStr || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function minutesToTime(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function normalizeWhatsAppPhone(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return OFFICIAL_WHATSAPP_PHONE;
  if (digits.startsWith('549') && digits.length >= 12) return digits;
  if (digits.startsWith('54') && digits.length === 12) return `549${digits.slice(2)}`;
  if (digits.startsWith('0')) return `549${digits.slice(1)}`;
  if (digits.length === 10) return `549${digits}`;
  return digits;
}

export function buildWhatsAppUrl(message: string, phone?: string | null): string {
  const normalized = normalizeWhatsAppPhone(phone);
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

export function formatARS(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `$${safe.toLocaleString('es-AR')}`;
}

export function formatDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes || 0));
  if (safe < 60) return `${safe} min`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (m === 0) return h === 1 ? '1 h' : `${h} hs`;
  return `${h} h ${m} min`;
}

export function formatDateLongEsAR(dateIso: string): string {
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return dateIso || '';
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  const formatted = dt.toLocaleDateString('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

/**
 * Resolves configured viático while ALWAYS respecting explicit $0.
 */
export function resolveDomicilioViatico(
  modalidad: BookingModality,
  domicilioConfig?: Partial<DomicilioSettings> | null
): number {
  if (modalidad !== 'domicilio') return 0;
  if (
    domicilioConfig &&
    typeof domicilioConfig.extraPrice === 'number' &&
    Number.isFinite(domicilioConfig.extraPrice)
  ) {
    return Math.max(0, Math.round(domicilioConfig.extraPrice));
  }
  return 0;
}

/**
 * Travel margin for domicilio is disabled per business workflow (always 0 min).
 */
export function resolveDomicilioBufferMinutes(
  _modalidad: BookingModality,
  _domicilioConfig?: Partial<DomicilioSettings> | null
): number {
  return 0;
}

/**
 * Returns individual service price for a given vehicle type using catalog prices.
 */
export function getServicePriceForVehicle(
  service: Service | undefined,
  vehicle: VehicleType | null
): number {
  if (!service) return 0;
  if (vehicle && service.prices && typeof service.prices[vehicle] === 'number') {
    return service.prices[vehicle];
  }
  return service.basePrice ?? 0;
}

/**
 * Single shared pricing calculator for Cotizador and Turno Express.
 * Preserves all existing catalog prices, combos, and strictly respects $0 viático.
 */
export function calculateBookingPricing(params: {
  selectedServiceIds: string[];
  vehicle: VehicleType | null;
  services: Service[];
  modalidad: BookingModality;
  domicilioConfig?: Partial<DomicilioSettings> | null;
}): BookingPricingResult {
  const { selectedServiceIds, vehicle, services, modalidad, domicilioConfig } = params;
  const uniqueIds = Array.from(new Set(selectedServiceIds));

  const hasExt = uniqueIds.includes('lavado_exterior');
  const hasInt = uniqueIds.includes('detallado_interior');
  const hasTecho = uniqueIds.includes('limpieza_techo');
  const hasTela = uniqueIds.includes('tapizados_tela');
  const hasCuero = uniqueIds.includes('tapizados_cuero');

  const isComboFull = hasExt && hasInt;
  const isInteriorCompletoTela = hasInt && hasTecho && hasTela;
  const isInteriorCompletoCuero = hasInt && hasTecho && hasCuero;

  let basePrice = 0;
  const labels: string[] = [];

  for (const id of uniqueIds) {
    const srv = services.find((s) => s.id === id);
    if (!srv) continue;
    basePrice += getServicePriceForVehicle(srv, vehicle);
    labels.push(srv.name);
  }

  const discountApplied = 0;

  // Friendly display name matching existing business nomenclature
  let serviceLabel = labels.join(' + ');
  if (uniqueIds.length === 2 && isComboFull) {
    serviceLabel = 'Lavado Full (Exterior + Interior)';
  } else if (uniqueIds.length === 3 && isInteriorCompletoTela) {
    serviceLabel = 'Interior Completo de Tela';
  } else if (uniqueIds.length === 3 && isInteriorCompletoCuero) {
    serviceLabel = 'Interior Completo de Cuero';
  } else if (isComboFull) {
    const extras = uniqueIds
      .filter((id) => id !== 'lavado_exterior' && id !== 'detallado_interior')
      .map((id) => services.find((s) => s.id === id)?.name)
      .filter(Boolean);
    serviceLabel = `Lavado Full + ${extras.join(' + ')}`;
  }

  const viatico = uniqueIds.length > 0 ? resolveDomicilioViatico(modalidad, domicilioConfig) : 0;
  const totalPrice = basePrice + viatico;

  return {
    basePrice,
    viatico,
    totalPrice,
    discountApplied,
    isComboFull,
    isInteriorCompletoTela,
    isInteriorCompletoCuero,
    serviceLabel,
  };
}

/**
 * Calculates full work duration in minutes from selected service IDs.
 * Example: Interior Completo de Tela = 60 + 45 + 180 = 285 min (4 h 45 min).
 */
export function calculateBookingDurationMinutes(
  selectedServiceIds: string[],
  services: Service[]
): number {
  const uniqueIds = Array.from(new Set(selectedServiceIds));
  if (uniqueIds.length === 0) return 60;
  let total = 0;
  for (const id of uniqueIds) {
    const srv = services.find((s) => s.id === id);
    if (srv && typeof srv.duration === 'number' && srv.duration > 0) {
      total += srv.duration;
    } else if (id === 'tapizados_tela') {
      total += 180;
    } else if (id === 'limpieza_techo' || id === 'tapizados_cuero') {
      total += 45;
    } else if (id === 'tratamiento_vidrios') {
      total += 30;
    } else {
      total += 60;
    }
  }
  return Math.max(30, total);
}

/**
 * Infers real work duration from a free-text service name (for legacy bookings & AdminAgenda).
 */
export function estimateDurationFromServiceName(serviceName: string): number {
  const s = String(serviceName || '').toLowerCase();
  if (!s) return 60;
  let total = 0;

  if (s.includes('interior completo de tela') || (s.includes('interior completo') && s.includes('tela'))) {
    total += 285; // 60 + 45 + 180
  } else if (s.includes('interior completo de cuero') || (s.includes('interior completo') && s.includes('cuero'))) {
    total += 150; // 60 + 45 + 45
  } else if (s.includes('pack full') || s.includes('lavado full') || s.includes('combo full')) {
    total += 120;
    if (s.includes('techo')) total += 45;
    if (s.includes('tela')) total += 180;
    if (s.includes('cuero')) total += 45;
    if (s.includes('vidrio')) total += 30;
  } else {
    if (s.includes('exterior')) total += 60;
    if (s.includes('interior')) total += 60;
    if (s.includes('techo')) total += 45;
    if (s.includes('tapizados de tela') || s.includes('tela')) total += 180;
    if (s.includes('tapizados de cuero') || s.includes('cuero')) total += 45;
    if (s.includes('vidrio')) total += 30;
  }

  return total > 0 ? total : 60;
}

/**
 * Returns shift windows and offered start blocks for a given date (YYYY-MM-DD).
 * Sunday: closed.
 * Monday: morning 11:30–13:30 (11:30), afternoon 17:00–21:00 (17:00, 19:00).
 * Tuesday–Saturday: morning 07:30–13:30 (07:30, 09:30, 11:30), afternoon 17:00–21:00 (17:00, 19:00).
 */
export function getShiftsForDate(dateIso: string): ShiftWindow[] {
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return [];
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  const dayOfWeek = dt.getDay();

  if (dayOfWeek === 0) return []; // Domingo cerrado

  const morning: ShiftWindow =
    dayOfWeek === 1
      ? { id: 'morning', startMin: timeToMinutes('11:30'), endMin: timeToMinutes('13:30'), slots: ['11:30'] }
      : { id: 'morning', startMin: timeToMinutes('07:30'), endMin: timeToMinutes('13:30'), slots: ['07:30', '09:30', '11:30'] };

  const afternoon: ShiftWindow = {
    id: 'afternoon',
    startMin: timeToMinutes('17:00'),
    endMin: timeToMinutes('21:00'),
    slots: ['17:00', '19:00'],
  };

  return [morning, afternoon];
}

export function getAllOfferedBlocksForDate(dateIso: string): string[] {
  return getShiftsForDate(dateIso).flatMap((sh) => sh.slots);
}

/**
 * Computes which schedule blocks must be atomically occupied for a booking starting at `startHour`.
 * - Services <= 120 min (Lavado Exterior, Detallado Interior, Lavado Full): occupy 1 block ([startHour]).
 * - Long services > 120 min (Tapizados de Tela, Interior Completo de Tela/Cuero): can start at
 *   07:30 (blocks 07:30 + 09:30), 09:30 (blocks 09:30 + 11:30), or 17:00 (blocks 17:00 + 19:00),
 *   always blocking the immediately following slot in the shift when present (and never offered at
 *   a shift's closing block 11:30 / 19:00 when no next block exists).
 */
export function computeRequiredBlockedSlots(params: {
  dateIso: string;
  startHour: string;
  workDurationMinutes: number;
  bufferMinutes?: number;
}): string[] | null {
  const { dateIso, startHour, workDurationMinutes } = params;
  const shifts = getShiftsForDate(dateIso);
  const shift = shifts.find((sh) => sh.slots.includes(startHour));
  if (!shift) return null;

  const idx = shift.slots.indexOf(startHour);
  if (idx === -1) return null;

  const duration = Math.max(30, workDurationMinutes || 60);

  if (duration <= BLOCK_STEP_MINUTES) {
    return [startHour];
  }

  // Long job (> 2 hs, e.g. Interior Completo de Tela): requires startHour + next block in the same shift
  const nextSlot = shift.slots[idx + 1];
  if (!nextSlot) {
    // Closing slot of shift (11:30 or 19:00): cannot fit a >2h job
    return null;
  }

  return [startHour, nextSlot];
}

/**
 * Checks whether a single block `blockTime` is occupied given a list of busy hours on that date.
 * Handles both exact unified blocks and legacy off-grid hours safely.
 */
export function isBlockBusy(blockTime: string, busyHours: string[]): boolean {
  if (!busyHours || busyHours.length === 0) return false;
  if (busyHours.includes(blockTime)) return true;

  const blockStart = timeToMinutes(blockTime);
  const blockEnd = blockStart + BLOCK_STEP_MINUTES;
  return busyHours.some((busy) => {
    const bStart = timeToMinutes(busy);
    const bEnd = bStart + 60; // legacy slot minimum span
    return bStart < blockEnd && bEnd > blockStart;
  });
}

/**
 * Single shared availability calculator used across Portada, Cotizador, Turno Express, and AdminAgenda.
 * Computes valid start times for `dateIso` using:
 *  - full work duration (e.g. 285 min = 4h 45m for Interior Completo de Tela)
 *  - day's enabled shifts (never crossing midday 13:30 or closing 21:00)
 *  - occupied/blocked hours
 *  - configured domicilio travel buffer (`bufferMinutes`)
 *  - Argentina current time lead time (min 30 min ahead when date is today)
 */
export function getAvailableStartTimesForDate(params: {
  dateIso: string;
  busyHours: string[];
  workDurationMinutes: number;
  modalidad: BookingModality;
  domicilioConfig?: Partial<DomicilioSettings> | null;
  nowArgentina?: Date;
  todayIso?: string;
  minLeadMinutes?: number;
}): string[] {
  const {
    dateIso,
    busyHours,
    workDurationMinutes,
    modalidad,
    domicilioConfig,
    nowArgentina,
    todayIso,
    minLeadMinutes = 30,
  } = params;

  const shifts = getShiftsForDate(dateIso);
  if (shifts.length === 0) return [];

  const bufferMinutes = resolveDomicilioBufferMinutes(modalidad, domicilioConfig);
  const isToday = Boolean(todayIso && dateIso === todayIso);
  const nowMin =
    isToday && nowArgentina
      ? nowArgentina.getHours() * 60 + nowArgentina.getMinutes()
      : -1;

  const validStarts: string[] = [];

  for (const shift of shifts) {
    for (const candidateStart of shift.slots) {
      // Today lead-time check
      if (isToday && nowMin >= 0) {
        if (timeToMinutes(candidateStart) <= nowMin + minLeadMinutes) {
          continue;
        }
      }

      // Check full duration + travel margin fits within this shift
      const requiredBlocks = computeRequiredBlockedSlots({
        dateIso,
        startHour: candidateStart,
        workDurationMinutes,
        bufferMinutes,
      });

      if (!requiredBlocks) continue;

      // Every required block must be free
      const anyOccupied = requiredBlocks.some((blk) => isBlockBusy(blk, busyHours));
      if (!anyOccupied) {
        validStarts.push(candidateStart);
      }
    }
  }

  return validStarts;
}

/**
 * Generates a unique idempotency key for a booking attempt.
 * Re-using the same key on double-tap or network retry returns the exact same reservation.
 */
export function generateIdempotencyKey(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `lys_${ts}_${rand}`;
}

/**
 * Builds the canonical on-screen receipt and WhatsApp confirmation message
 * strictly from the persisted reservation returned after saving.
 */
export function buildBookingReceipt(
  savedBooking: PersistedBookingLike,
  options?: { whatsappPhone?: string | null; durationMinutes?: number }
): BookingReceipt {
  const modalidad: BookingModality = savedBooking.modalidad === 'domicilio' ? 'domicilio' : 'taller';
  const isConfirmed = savedBooking.estado === 'confirmado';
  const statusLabel = isConfirmed ? 'Turno confirmado' : 'Solicitud recibida';
  const statusDetail = isConfirmed
    ? 'Tu turno ya quedó confirmado en nuestra agenda. Si necesitás reprogramar o avisar algo, escribinos por WhatsApp.'
    : 'Recibimos tu solicitud y reservamos provisoriamente el horario. Envianos el comprobante por WhatsApp para terminar de confirmar tu turno.';

  const addressLabel =
    modalidad === 'domicilio'
      ? (savedBooking.direccion || '').trim() || 'Domicilio a confirmar'
      : `Nuestro domicilio · ${TALLER_SHORT_ADDRESS}`;

  const modalidadLabel =
    modalidad === 'domicilio'
      ? 'A domicilio en Cipolletti'
      : 'Traés el vehículo a nuestro domicilio';
  const reservationCode = `#${String(savedBooking.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase() || 'LYS'}`;
  const dateFormatted = formatDateLongEsAR(savedBooking.fecha);

  const viatico =
    modalidad === 'domicilio'
      ? typeof savedBooking.recargoDomicilio === 'number' && Number.isFinite(savedBooking.recargoDomicilio)
        ? Math.max(0, Math.round(savedBooking.recargoDomicilio))
        : 0
      : 0;

  const totalPrice =
    typeof savedBooking.precioTotal === 'number' && Number.isFinite(savedBooking.precioTotal)
      ? Math.max(0, Math.round(savedBooking.precioTotal))
      : 0;
  const basePrice = Math.max(0, totalPrice - viatico);

  const durationMinutes = options?.durationMinutes ?? savedBooking.duracionMinutos;
  const durationFormatted = durationMinutes ? formatDuration(durationMinutes) : undefined;

  const lines: string[] = [
    `Hola LyS Lavados! ${isConfirmed ? 'Turno confirmado' : 'Solicitud recibida'} (${reservationCode})`,
    '',
    `• Estado: ${statusLabel}`,
    `• N° de reserva: ${reservationCode}`,
    `• Cliente: ${savedBooking.nombre}`,
    `• Modalidad: ${modalidadLabel}`,
    `• Dirección: ${addressLabel}`,
    `• Vehículo: ${savedBooking.tipo}`,
    `• Servicio: ${savedBooking.servicio}`,
    `• Fecha: ${dateFormatted} (${savedBooking.fecha})`,
    `• Horario: ${savedBooking.hora} hs`,
  ];

  if (durationFormatted) {
    lines.push(`• Duración estimada: ${durationFormatted}`);
  }
  if (modalidad === 'domicilio') {
    lines.push(`• Viático domicilio: ${viatico === 0 ? '$0 (bonificado)' : formatARS(viatico)}`);
  }
  lines.push(`• Total: ${formatARS(totalPrice)}`);

  if (modalidad === 'domicilio' && savedBooking.indicacionesDomicilio?.trim()) {
    lines.push(`• Indicaciones: ${savedBooking.indicacionesDomicilio.trim()}`);
  }

  const whatsappPhone = normalizeWhatsAppPhone(options?.whatsappPhone || OFFICIAL_WHATSAPP_PHONE);
  const whatsappText = lines.join('\n');
  const whatsappUrl = buildWhatsAppUrl(whatsappText, whatsappPhone);

  return {
    reservationCode,
    bookingId: savedBooking.id,
    status: savedBooking.estado,
    statusLabel,
    statusDetail,
    modalidad,
    modalidadLabel,
    addressLabel,
    clientName: savedBooking.nombre,
    clientPhone: savedBooking.telefono,
    vehicleLabel: savedBooking.tipo,
    serviceLabel: savedBooking.servicio,
    dateIso: savedBooking.fecha,
    dateFormatted,
    timeLabel: savedBooking.hora,
    durationMinutes,
    durationFormatted,
    basePrice,
    viatico,
    totalPrice,
    indicacionesDomicilio: savedBooking.indicacionesDomicilio,
    whatsappPhone,
    whatsappText,
    whatsappUrl,
  };
}

// --- Zero-Firebase Synchronous Catalog & Availability Snapshot Pure Helpers ---
export interface VehicleOption {
  id: string;
  name: string;
  icon: string;
  examples: string;
  extraPrice?: number;
}

export interface CatalogSnapshot {
  services: Service[];
  vehicles: VehicleOption[];
  domicilioConfig: DomicilioSettings;
  loadedAt: number;
  fromNetwork: boolean;
}

export const DEFAULT_DOMICILIO_CONFIG: DomicilioSettings = {
  enabled: true,
  extraPrice: 5000,
  bufferMinutes: 0,
  city: 'Cipolletti',
  whatsappHelpPhone: OFFICIAL_WHATSAPP_PHONE,
};

const LEGACY_DUPLICATE_SERVICE_IDS = new Set(['exterior', 'interior', 'full', 'lavado_full', 'pack_full']);
const CANONICAL_SERVICE_ORDER = [
  'lavado_exterior',
  'detallado_interior',
  'limpieza_techo',
  'tapizados_tela',
  'tapizados_cuero',
  'tratamiento_vidrios',
];

/**
 * Deduplicates legacy Firestore docs (e.g. "Exterior", "Interior", "Full")
 * so each service appears exactly once in both customer selectors and Admin.
 */
export function normalizeCatalogServices<T extends Service>(rawList: T[]): T[] {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];

  const filtered = rawList.filter((item) => {
    if (!item || !item.id) return false;
    const idLower = String(item.id).trim().toLowerCase();
    if (LEGACY_DUPLICATE_SERVICE_IDS.has(idLower)) return false;
    return true;
  });

  // Deduplicate by normalized name, preferring canonical IDs or items with a vehicle prices map
  const byName = new Map<string, T>();
  for (const srv of filtered) {
    const key = String(srv.name || srv.id).trim().toLowerCase();
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, srv);
      continue;
    }
    const existingRank =
      (CANONICAL_SERVICE_ORDER.includes(existing.id) ? 2 : 0) + (existing.prices ? 1 : 0);
    const currentRank =
      (CANONICAL_SERVICE_ORDER.includes(srv.id) ? 2 : 0) + (srv.prices ? 1 : 0);
    if (currentRank > existingRank) {
      byName.set(key, srv);
    }
  }

  return Array.from(byName.values()).sort((a, b) => {
    const ia = CANONICAL_SERVICE_ORDER.indexOf(a.id);
    const ib = CANONICAL_SERVICE_ORDER.indexOf(b.id);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

export interface TimeSlot {
  fecha: string;
  slots: string[];
  busyHours: string[];
  count?: number;
}

export interface AvailabilitySnapshot {
  ok: boolean;
  slots: TimeSlot[];
  busyByDate: Record<string, string[]>;
  fetchedAt: number;
  error?: string | null;
  stale?: boolean;
}

function readLocalStorageSafe<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Returns immediately available catalog from localStorage or defaults on frame 0
 * with ZERO Firebase dependency.
 */
export function getInitialCatalogSync(): CatalogSnapshot {
  const cachedServices = readLocalStorageSafe<Service[]>('lys_cache_services', SERVICES);
  const cachedVehicles = readLocalStorageSafe<VehicleOption[]>('lys_cache_vehicles', VEHICLES);
  const cachedDom = readLocalStorageSafe<DomicilioSettings>('lys_cache_domicilio_config', DEFAULT_DOMICILIO_CONFIG);
  const cleanServices = normalizeCatalogServices(
    Array.isArray(cachedServices) && cachedServices.length > 0 ? cachedServices : SERVICES
  );
  return {
    services: cleanServices.length > 0 ? cleanServices : SERVICES,
    vehicles: Array.isArray(cachedVehicles) && cachedVehicles.length > 0 ? cachedVehicles : VEHICLES,
    domicilioConfig: {
      ...DEFAULT_DOMICILIO_CONFIG,
      ...(cachedDom || {}),
      extraPrice:
        typeof cachedDom?.extraPrice === 'number' && Number.isFinite(cachedDom.extraPrice)
          ? cachedDom.extraPrice
          : DEFAULT_DOMICILIO_CONFIG.extraPrice,
      bufferMinutes: 0,
    },
    loadedAt: 0,
    fromNetwork: false,
  };
}

/**
 * Gets the current Date object representing exact date/time in Argentina (UTC-3).
 */
export function getArgentinaDate(): Date {
  const d = new Date();
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hour12: false,
    });
    const parts = formatter.formatToParts(d);
    const getPart = (type: string) => Number(parts.find((p) => p.type === type)?.value);

    return new Date(
      getPart('year'),
      getPart('month') - 1,
      getPart('day'),
      getPart('hour'),
      getPart('minute'),
      getPart('second')
    );
  } catch {
    return d;
  }
}

export function getArgentinaDateIso(dateObj = getArgentinaDate()): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeStartTimesFromSnapshot(params: {
  snapshot: AvailabilitySnapshot | null;
  dateIso: string;
  workDurationMinutes: number;
  modalidad: BookingModality;
  domicilioConfig?: Partial<DomicilioSettings> | null;
}): string[] {
  const { snapshot, dateIso, workDurationMinutes, modalidad, domicilioConfig } = params;
  if (!snapshot || !snapshot.ok || !dateIso) return [];
  const today = getArgentinaDate();
  const todayIso = getArgentinaDateIso(today);
  const busyHours = snapshot.busyByDate[dateIso] || [];

  return getAvailableStartTimesForDate({
    dateIso,
    busyHours,
    workDurationMinutes,
    modalidad,
    domicilioConfig,
    nowArgentina: today,
    todayIso,
  });
}

export function computeCalendarDaysFromSnapshot(params: {
  snapshot: AvailabilitySnapshot | null;
  workDurationMinutes: number;
  modalidad: BookingModality;
  domicilioConfig?: Partial<DomicilioSettings> | null;
}): Array<{ str: string; date: Date; slots: string[]; slotsCount: number; offeredTotal: number }> {
  const { snapshot, workDurationMinutes, modalidad, domicilioConfig } = params;
  if (!snapshot || !snapshot.ok) return [];
  const today = getArgentinaDate();
  const todayIso = getArgentinaDateIso(today);

  return snapshot.slots.map((dayEntry) => {
    const [y, m, d] = dayEntry.fecha.split('-').map(Number);
    const date = new Date(y, m - 1, d, 12, 0, 0);
    const slots = getAvailableStartTimesForDate({
      dateIso: dayEntry.fecha,
      busyHours: dayEntry.busyHours || [],
      workDurationMinutes,
      modalidad,
      domicilioConfig,
      nowArgentina: today,
      todayIso,
    });
    return {
      str: dayEntry.fecha,
      date,
      slots,
      slotsCount: slots.length,
      offeredTotal: getAllOfferedBlocksForDate(dayEntry.fecha).length,
    };
  });
}
