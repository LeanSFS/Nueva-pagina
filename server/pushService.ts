import fs from "fs";
import path from "path";
import * as webpushPkg from "web-push";

const webpush: typeof webpushPkg = (webpushPkg as any).default || webpushPkg;

const DATA_DIR = path.join(process.cwd(), "data");
const VAPID_FILE = path.join(DATA_DIR, "vapid_keys.json");
const SUBSCRIPTIONS_FILE = path.join(DATA_DIR, "push_subscriptions.json");
const PREFS_FILE = path.join(DATA_DIR, "push_prefs.json");
const SENT_LOG_FILE = path.join(DATA_DIR, "push_sent_log.json");
const SYNCED_BOOKINGS_FILE = path.join(DATA_DIR, "push_synced_bookings.json");
const SYNCED_MOVEMENTS_FILE = path.join(DATA_DIR, "push_synced_movements.json");

function getFirebaseProjectId(): string {
  try {
    const cfgPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      if (cfg?.projectId && typeof cfg.projectId === "string") {
        return cfg.projectId;
      }
    }
  } catch {
    // fallback below
  }
  return "lyslavados-41b48";
}

const FIRESTORE_PROJECT_ID = getFirebaseProjectId();
const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents`;

export interface PushPreferences {
  newBooking: boolean;
  bookingCancelled: boolean;
  upcomingBooking: boolean;
  upcomingMinutes: 30 | 60;
  logWashReminder: boolean;
  morningBriefing: boolean;
  eveningCajaReminder: boolean;
}

export interface StoredSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceLabel?: string;
  createdAt: string;
}

export interface PushBookingLike {
  id: string;
  fecha: string;
  hora: string;
  nombre: string;
  telefono?: string;
  tipo?: string;
  servicio?: string;
  estado?: string;
  blockedSlots?: string[];
  syntheticFromCloudSlot?: boolean;
}

export interface PushMovementLike {
  id: string;
  fecha: string;
  tipo: string;
  concepto?: string;
  monto_ars: number;
  estado?: string;
  cliente?: string;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

interface CloudTakenSlot {
  id: string;
  fecha: string;
  hora: string;
  isBlocked: boolean;
  createTime: string;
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

let vapidConfigured = false;
let cachedPublicKey = "";
let schedulerTimer: NodeJS.Timeout | null = null;

// Mirrored context from Admin Firestore sync (persisted to disk + refreshed from Firestore Cloud)
let mirroredBookings: PushBookingLike[] = [];
let mirroredMovements: PushMovementLike[] = [];
let loadedMirrorsFromDisk = false;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadMirrorsFromDiskOnce() {
  if (loadedMirrorsFromDisk) return;
  loadedMirrorsFromDisk = true;
  try {
    if (fs.existsSync(SYNCED_BOOKINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SYNCED_BOOKINGS_FILE, "utf-8"));
      if (Array.isArray(parsed)) mirroredBookings = parsed;
    }
  } catch {
    // ignore
  }
  try {
    if (fs.existsSync(SYNCED_MOVEMENTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SYNCED_MOVEMENTS_FILE, "utf-8"));
      if (Array.isArray(parsed)) mirroredMovements = parsed;
    }
  } catch {
    // ignore
  }
}

function initVapid(): { publicKey: string; privateKey: string; subject: string } {
  const subject =
    process.env.VAPID_SUBJECT?.trim() || "mailto:leandro.saralegui@gmail.com";

  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    const publicKey = process.env.VAPID_PUBLIC_KEY.trim();
    const privateKey = process.env.VAPID_PRIVATE_KEY.trim();
    if (!vapidConfigured) {
      webpush.setVapidDetails(subject, publicKey, privateKey);
      cachedPublicKey = publicKey;
      vapidConfigured = true;
    }
    return { publicKey, privateKey, subject };
  }

  ensureDataDir();
  if (fs.existsSync(VAPID_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(VAPID_FILE, "utf-8"));
      if (saved?.publicKey && saved?.privateKey) {
        if (!vapidConfigured) {
          webpush.setVapidDetails(subject, saved.publicKey, saved.privateKey);
          cachedPublicKey = saved.publicKey;
          vapidConfigured = true;
        }
        return { publicKey: saved.publicKey, privateKey: saved.privateKey, subject };
      }
    } catch {
      // Regenerate below if corrupted
    }
  }

  const keys = webpush.generateVAPIDKeys();
  try {
    fs.writeFileSync(
      VAPID_FILE,
      JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }, null, 2),
      { encoding: "utf-8", mode: 0o600 }
    );
  } catch (err) {
    console.error("Error persisting generated VAPID keys:", err);
  }
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
  cachedPublicKey = keys.publicKey;
  vapidConfigured = true;
  return { publicKey: keys.publicKey, privateKey: keys.privateKey, subject };
}

function isSafePushEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    // Block loopback, link-local, and private network ranges (SSRF protection)
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.startsWith("169.254.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      return false;
    }
    return host.includes(".");
  } catch {
    return false;
  }
}

// ==========================================
// DIRECT GOOGLE CLOUD FIRESTORE REST READER
// ==========================================

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== "object") return undefined;
  if ("stringValue" in val) return val.stringValue;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("nullValue" in val) return null;
  if ("arrayValue" in val) {
    const arr = val.arrayValue?.values;
    return Array.isArray(arr) ? arr.map(decodeFirestoreValue) : [];
  }
  if ("mapValue" in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreFields(fields?: Record<string, any>): Record<string, any> {
  if (!fields || typeof fields !== "object") return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

async function fetchCloudTakenSlotsForDate(fechaStr: string): Promise<CloudTakenSlot[]> {
  try {
    const res = await fetch(`${FIRESTORE_BASE_URL}:runQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "taken_slots" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "fecha" },
              op: "EQUAL",
              value: { stringValue: fechaStr },
            },
          },
        },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];
    const slots: CloudTakenSlot[] = [];
    for (const row of rows) {
      const doc = row?.document;
      if (!doc?.fields) continue;
      const decoded = decodeFirestoreFields(doc.fields);
      if (decoded.fecha && decoded.hora) {
        slots.push({
          id: String(decoded.id || `${decoded.fecha}_${decoded.hora}`),
          fecha: String(decoded.fecha),
          hora: String(decoded.hora),
          isBlocked: Boolean(decoded.isBlocked),
          createTime: String(doc.createTime || ""),
        });
      }
    }
    return slots.sort((a, b) => a.hora.localeCompare(b.hora));
  } catch (err) {
    console.warn("Cloud Firestore taken_slots fetch notice:", err);
    return [];
  }
}

async function fetchCloudSettingsDoc(docId: string): Promise<Record<string, any> | null> {
  try {
    const res = await fetch(`${FIRESTORE_BASE_URL}/settings/${encodeURIComponent(docId)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const doc = await res.json();
    if (!doc?.fields) return null;
    return decodeFirestoreFields(doc.fields);
  } catch {
    return null;
  }
}

async function fetchCloudBookingsForDate(fechaStr: string): Promise<PushBookingLike[]> {
  const result = new Map<string, PushBookingLike>();

  // 1. Dedicated privacy-safe push agenda snapshot synced by Admin
  const pushSnap = await fetchCloudSettingsDoc("push_agenda_sync");
  if (pushSnap && Array.isArray(pushSnap.bookings)) {
    for (const b of pushSnap.bookings) {
      if (b && b.id && b.fecha === fechaStr) {
        result.set(String(b.id), {
          id: String(b.id),
          fecha: String(b.fecha),
          hora: String(b.hora || ""),
          nombre: String(b.nombre || "Cliente"),
          tipo: b.tipo ? String(b.tipo) : undefined,
          servicio: b.servicio ? String(b.servicio) : undefined,
          estado: b.estado ? String(b.estado) : "confirmado",
          blockedSlots: Array.isArray(b.blockedSlots) ? b.blockedSlots.map(String) : undefined,
        });
      }
    }
  }

  // 2. Fallback: legacy bookings_registry if it has entries for today
  const legacyReg = await fetchCloudSettingsDoc("bookings_registry");
  if (legacyReg && Array.isArray(legacyReg.bookings)) {
    for (const b of legacyReg.bookings) {
      if (b && b.id && b.fecha === fechaStr && !result.has(String(b.id))) {
        result.set(String(b.id), {
          id: String(b.id),
          fecha: String(b.fecha),
          hora: String(b.hora || ""),
          nombre: String(b.nombre || "Cliente"),
          tipo: b.tipo ? String(b.tipo) : undefined,
          servicio: b.servicio ? String(b.servicio) : undefined,
          estado: b.estado ? String(b.estado) : "confirmado",
          blockedSlots: Array.isArray(b.blockedSlots) ? b.blockedSlots.map(String) : undefined,
        });
      }
    }
  }

  return Array.from(result.values());
}

async function fetchCloudMovements(): Promise<PushMovementLike[]> {
  const reg = await fetchCloudSettingsDoc("movements_registry");
  if (!reg || !Array.isArray(reg.movements)) return [];
  const list: PushMovementLike[] = [];
  for (const m of reg.movements) {
    if (m && m.id && m.fecha) {
      list.push({
        id: String(m.id),
        fecha: String(m.fecha),
        tipo: String(m.tipo || "Ingreso"),
        concepto: m.concepto ? String(m.concepto) : "",
        monto_ars: Number(m.monto_ars) || 0,
        estado: m.estado ? String(m.estado) : "Pagado",
        cliente: m.cliente ? String(m.cliente) : "",
      });
    }
  }
  return list;
}

/**
 * Clusters uncovered Cloud Firestore `taken_slots` (isBlocked === false) into
 * distinct client appointments using their exact batch `createTime` timestamp.
 */
function clusterUncoveredCloudSlots(
  fechaStr: string,
  cloudSlots: CloudTakenSlot[],
  knownBookings: PushBookingLike[]
): PushBookingLike[] {
  const coveredHours = new Set<string>();
  for (const b of knownBookings) {
    if (b.fecha !== fechaStr || b.estado === "cancelado") continue;
    const slots = b.blockedSlots && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
    slots.forEach((h) => coveredHours.add(h));
  }

  const uncoveredClientSlots = cloudSlots.filter(
    (s) => !s.isBlocked && !coveredHours.has(s.hora)
  );
  if (uncoveredClientSlots.length === 0) return [];

  // Group slots created in the same Firestore batch (same createTime to the second)
  const groups = new Map<string, CloudTakenSlot[]>();
  for (const s of uncoveredClientSlots) {
    const batchKey = s.createTime ? s.createTime.slice(0, 19) : `single_${s.hora}`;
    const list = groups.get(batchKey) || [];
    list.push(s);
    groups.set(batchKey, list);
  }

  const syntheticBookings: PushBookingLike[] = [];
  groups.forEach((groupSlots) => {
    groupSlots.sort((a, b) => a.hora.localeCompare(b.hora));
    const first = groupSlots[0];
    const hours = groupSlots.map((x) => x.hora);
    syntheticBookings.push({
      id: `cloud_slot_${fechaStr}_${first.hora.replace(":", "")}`,
      fecha: fechaStr,
      hora: first.hora,
      nombre: `Turno ${first.hora} hs`,
      servicio: hours.length > 1 ? `Reserva en agenda (${hours.length} bloques)` : "Turno agendado",
      estado: "confirmado",
      blockedSlots: hours,
      syntheticFromCloudSlot: true,
    });
  });

  return syntheticBookings.sort((a, b) => a.hora.localeCompare(b.hora));
}

function readSubscriptions(): StoredSubscription[] {
  try {
    if (fs.existsSync(SUBSCRIPTIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SUBSCRIPTIONS_FILE, "utf-8"));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.error("Error reading push subscriptions:", err);
  }
  return [];
}

function writeSubscriptions(subs: StoredSubscription[]) {
  try {
    ensureDataDir();
    fs.writeFileSync(SUBSCRIPTIONS_FILE, JSON.stringify(subs, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
  } catch (err) {
    console.error("Error writing push subscriptions:", err);
  }
}

export function getPreferences(): PushPreferences {
  try {
    if (fs.existsSync(PREFS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, "utf-8"));
      return {
        ...DEFAULT_PREFS,
        ...parsed,
        upcomingMinutes: parsed?.upcomingMinutes === 60 ? 60 : 30,
      };
    }
  } catch {
    // fallback to defaults
  }
  return { ...DEFAULT_PREFS };
}

export function updatePreferences(partial: Partial<PushPreferences>): PushPreferences {
  const current = getPreferences();
  const next: PushPreferences = {
    newBooking: typeof partial.newBooking === "boolean" ? partial.newBooking : current.newBooking,
    bookingCancelled:
      typeof partial.bookingCancelled === "boolean"
        ? partial.bookingCancelled
        : current.bookingCancelled,
    upcomingBooking:
      typeof partial.upcomingBooking === "boolean"
        ? partial.upcomingBooking
        : current.upcomingBooking,
    upcomingMinutes:
      partial.upcomingMinutes === 60
        ? 60
        : partial.upcomingMinutes === 30
        ? 30
        : current.upcomingMinutes,
    logWashReminder:
      typeof partial.logWashReminder === "boolean"
        ? partial.logWashReminder
        : current.logWashReminder,
    morningBriefing:
      typeof partial.morningBriefing === "boolean"
        ? partial.morningBriefing
        : current.morningBriefing,
    eveningCajaReminder:
      typeof partial.eveningCajaReminder === "boolean"
        ? partial.eveningCajaReminder
        : current.eveningCajaReminder,
  };
  try {
    ensureDataDir();
    fs.writeFileSync(PREFS_FILE, JSON.stringify(next, null, 2), "utf-8");
  } catch (err) {
    console.error("Error writing push preferences:", err);
  }
  return next;
}

function readSentLog(): Record<string, number> {
  try {
    if (fs.existsSync(SENT_LOG_FILE)) {
      const data = JSON.parse(fs.readFileSync(SENT_LOG_FILE, "utf-8"));
      if (data && typeof data === "object") return data;
    }
  } catch {
    // ignore
  }
  return {};
}

function markSent(key: string) {
  const log = readSentLog();
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  const pruned: Record<string, number> = {};
  for (const [k, ts] of Object.entries(log)) {
    if (typeof ts === "number" && ts >= sevenDaysAgo) {
      pruned[k] = ts;
    }
  }
  pruned[key] = now;
  try {
    ensureDataDir();
    fs.writeFileSync(SENT_LOG_FILE, JSON.stringify(pruned, null, 2), "utf-8");
  } catch {
    // ignore
  }
}

function wasAlreadySent(key: string): boolean {
  const log = readSentLog();
  return Boolean(log[key]);
}

export function getPublicKey(): string {
  if (!cachedPublicKey) {
    initVapid();
  }
  return cachedPublicKey;
}

export function getStatus(endpoint?: string) {
  initVapid();
  const subs = readSubscriptions();
  const isSubscribed = endpoint ? subs.some((s) => s.endpoint === endpoint) : false;
  return {
    publicKey: cachedPublicKey,
    totalDevices: subs.length,
    isSubscribed,
    preferences: getPreferences(),
  };
}

export function subscribe(
  rawSub: any,
  deviceLabel?: string
): { ok: boolean; totalDevices: number; error?: string } {
  initVapid();
  const endpoint = typeof rawSub?.endpoint === "string" ? rawSub.endpoint.trim() : "";
  const p256dh = typeof rawSub?.keys?.p256dh === "string" ? rawSub.keys.p256dh.trim() : "";
  const auth = typeof rawSub?.keys?.auth === "string" ? rawSub.keys.auth.trim() : "";

  if (!endpoint || !p256dh || !auth) {
    return { ok: false, totalDevices: readSubscriptions().length, error: "Suscripción push inválida." };
  }
  if (!isSafePushEndpoint(endpoint)) {
    return { ok: false, totalDevices: readSubscriptions().length, error: "Endpoint push no permitido." };
  }

  const subs = readSubscriptions();
  const cleanSub: StoredSubscription = {
    endpoint,
    expirationTime: rawSub.expirationTime ?? null,
    keys: { p256dh, auth },
    deviceLabel: typeof deviceLabel === "string" ? deviceLabel.trim().slice(0, 80) : "Dispositivo Admin",
    createdAt: new Date().toISOString(),
  };

  const idx = subs.findIndex((s) => s.endpoint === endpoint);
  if (idx >= 0) {
    subs[idx] = cleanSub;
  } else {
    subs.push(cleanSub);
  }
  writeSubscriptions(subs);
  return { ok: true, totalDevices: subs.length };
}

export function unsubscribe(endpoint: string): { ok: boolean; totalDevices: number } {
  const subs = readSubscriptions();
  const updated = subs.filter((s) => s.endpoint !== endpoint);
  writeSubscriptions(updated);
  return { ok: true, totalDevices: updated.length };
}

export function syncAdminContext(bookings: PushBookingLike[], movements: PushMovementLike[]) {
  loadMirrorsFromDiskOnce();
  ensureDataDir();
  if (Array.isArray(bookings) && bookings.length > 0) {
    mirroredBookings = bookings.slice(0, 300);
    try {
      fs.writeFileSync(SYNCED_BOOKINGS_FILE, JSON.stringify(mirroredBookings, null, 2), "utf-8");
    } catch {
      // ignore disk write errors
    }
  }
  if (Array.isArray(movements) && movements.length > 0) {
    mirroredMovements = movements.slice(0, 300);
    try {
      fs.writeFileSync(SYNCED_MOVEMENTS_FILE, JSON.stringify(mirroredMovements, null, 2), "utf-8");
    } catch {
      // ignore disk write errors
    }
  }
}

export async function sendPushToAll(
  payload: PushPayload,
  targetEndpoint?: string
): Promise<{ sent: number; failed: number }> {
  initVapid();
  const allSubs = readSubscriptions();
  const targets = targetEndpoint
    ? allSubs.filter((s) => s.endpoint === targetEndpoint)
    : allSubs;

  if (targets.length === 0) {
    return { sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();

  const serialized = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || "/admin?tab=agenda",
    tag: payload.tag || "lys-notification",
  });

  await Promise.all(
    targets.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            expirationTime: sub.expirationTime ?? null,
            keys: sub.keys,
          },
          serialized,
          { TTL: 3600 }
        );
        sent++;
      } catch (err: any) {
        failed++;
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          expiredEndpoints.add(sub.endpoint);
        } else {
          console.warn("Web Push delivery notice:", statusCode || err?.message);
        }
      }
    })
  );

  if (expiredEndpoints.size > 0) {
    const remaining = allSubs.filter((s) => !expiredEndpoints.has(s.endpoint));
    writeSubscriptions(remaining);
  }

  return { sent, failed };
}

function isRealClientBooking(b?: PushBookingLike | null): boolean {
  if (!b || !b.id || !b.fecha || !b.hora) return false;
  if (b.estado === "cancelado") return false;
  const upperName = (b.nombre || "").toUpperCase();
  const upperTipo = (b.tipo || "").toUpperCase();
  if (
    upperTipo === "BLOQUEO" ||
    upperName.includes("BLOQUEADO") ||
    b.id.startsWith("block_") ||
    b.id.startsWith("slot_") ||
    b.id.startsWith("test_")
  ) {
    return false;
  }
  return true;
}

function formatDateShortAr(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 15, 0, 0));
  const weekday = new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    weekday: "short",
  }).format(dt);
  return `${weekday.charAt(0).toUpperCase() + weekday.slice(1)} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

export async function notifyNewBooking(booking: PushBookingLike) {
  const prefs = getPreferences();
  if (!prefs.newBooking || !isRealClientBooking(booking)) return;

  const dedupeKey = `new_booking_${booking.id}`;
  if (wasAlreadySent(dedupeKey)) return;
  markSent(dedupeKey);

  await sendPushToAll({
    title: `🚗 Nuevo turno: ${booking.nombre}`,
    body: `${formatDateShortAr(booking.fecha)} a las ${booking.hora} · ${booking.servicio || "Lavado"}${booking.tipo ? ` (${booking.tipo})` : ""}`,
    url: "/admin?tab=agenda",
    tag: `new-${booking.id}`,
  });
}

export async function notifyBookingCancelled(booking: PushBookingLike) {
  const prefs = getPreferences();
  if (!prefs.bookingCancelled || !isRealClientBooking(booking)) return;

  const dedupeKey = `cancel_booking_${booking.id}`;
  if (wasAlreadySent(dedupeKey)) return;
  markSent(dedupeKey);

  await sendPushToAll({
    title: `🔓 Turno liberado: ${formatDateShortAr(booking.fecha)} ${booking.hora}`,
    body: `Se canceló el turno de ${booking.nombre} (${booking.servicio || "Lavado"}). El bloque volvió a quedar disponible.`,
    url: "/admin?tab=agenda",
    tag: `cancel-${booking.id}`,
  });
}

export async function sendTestNotification(endpoint?: string) {
  return sendPushToAll(
    {
      title: "LyS Lavados · Notificaciones activas",
      body: "Tu dispositivo ya está listo para recibir avisos de turnos nuevos, recordatorios y alertas de Caja.",
      url: "/admin?tab=agenda",
      tag: "lys-test",
    },
    endpoint
  );
}

function getArgentinaNowParts() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  const todayStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day, 15, 0, 0)).getUTCDay();
  const nowMins = hour * 60 + minute;

  return { todayStr, dayOfWeek, hour, minute, nowMins };
}

function toMins(hhmm: string): number {
  const [h, m] = (hhmm || "00:00").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function estimateBookingDurationMins(b: PushBookingLike): number {
  if (Array.isArray(b.blockedSlots) && b.blockedSlots.length >= 2) {
    // Distinguish legacy 1-hour slots (07:00, 08:00, 09:00) vs unified 2-hour summer blocks
    const firstDiff = toMins(b.blockedSlots[1]) - toMins(b.blockedSlots[0]);
    if (firstDiff === 60) {
      return b.blockedSlots.length * 60;
    }
    return b.blockedSlots.length * 120;
  }
  const srv = (b.servicio || "").toLowerCase();
  if (srv.includes("tapizado") && !srv.includes("cuero")) return 240;
  return 120;
}

function hasMatchingIncomeInCaja(booking: PushBookingLike, todayMovs: PushMovementLike[]): boolean {
  if (booking.syntheticFromCloudSlot) return false;
  const clientFirst = (booking.nombre || "").trim().toLowerCase().split(/\s+/)[0] || "";
  if (!clientFirst || clientFirst.length < 3) return false;
  return todayMovs.some((m) => {
    if (m.tipo !== "Ingreso") return false;
    const hay = `${m.cliente || ""} ${m.concepto || ""}`.toLowerCase();
    return hay.includes(clientFirst);
  });
}

function mergeById<T extends { id: string }>(...lists: T[][]): T[] {
  const map = new Map<string, T>();
  for (const list of lists) {
    for (const item of list) {
      if (item && item.id) map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

function computeFreeSummerBlocks(
  dayOfWeek: number,
  todayAllActiveBookings: PushBookingLike[],
  cloudTakenSlots: CloudTakenSlot[]
): string[] {
  if (dayOfWeek === 0) return [];
  const offeredBlocks =
    dayOfWeek === 1
      ? ["11:30", "17:00", "19:00"]
      : ["07:30", "09:30", "11:30", "17:00", "19:00"];

  const busyHours = new Set<string>();
  for (const s of cloudTakenSlots) {
    busyHours.add(s.hora);
  }
  for (const b of todayAllActiveBookings) {
    if (b.estado === "cancelado") continue;
    const slots = b.blockedSlots && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
    slots.forEach((h) => busyHours.add(h));
  }

  return offeredBlocks.filter((slot) => {
    if (busyHours.has(slot)) return false;
    const blockStart = toMins(slot);
    const blockEnd = blockStart + 120;
    for (const busy of busyHours) {
      const bStart = toMins(busy);
      const bEnd = bStart + 60;
      if (bStart < blockEnd && bEnd > blockStart) {
        return false;
      }
    }
    return true;
  });
}

export async function resolveTodayCloudState(
  getServerBookings: () => PushBookingLike[],
  getServerMovements: () => PushMovementLike[]
) {
  loadMirrorsFromDiskOnce();
  const nowInfo = getArgentinaNowParts();
  const { todayStr, dayOfWeek } = nowInfo;

  // Fetch directly from Google Cloud Firestore in parallel
  const [cloudTakenSlots, cloudBookings, cloudMovements] = await Promise.all([
    fetchCloudTakenSlotsForDate(todayStr),
    fetchCloudBookingsForDate(todayStr),
    fetchCloudMovements(),
  ]);

  const combinedKnownBookings = mergeById(
    cloudBookings,
    mirroredBookings,
    getServerBookings()
  );

  // If Firestore has active client taken_slots for today that aren't in knownBookings yet,
  // cluster them by batch createTime so the scheduler NEVER misses a cloud appointment.
  const syntheticFromSlots = clusterUncoveredCloudSlots(
    todayStr,
    cloudTakenSlots,
    combinedKnownBookings
  );

  const allTodayActive = [...combinedKnownBookings, ...syntheticFromSlots].filter(
    (b) => b.fecha === todayStr && b.estado !== "cancelado"
  );

  const todayBookings = allTodayActive
    .filter((b) => isRealClientBooking(b))
    .sort((a, b) => (a.hora || "").localeCompare(b.hora || ""));

  const freeBlocks = computeFreeSummerBlocks(dayOfWeek, allTodayActive, cloudTakenSlots);

  const allMovements = mergeById(cloudMovements, mirroredMovements, getServerMovements());
  const todayMovs = allMovements.filter((m) => m.fecha === todayStr);

  return {
    ...nowInfo,
    todayBookings,
    freeBlocks,
    allMovements,
    todayMovs,
    cloudSlotsCount: cloudTakenSlots.length,
  };
}

export function startPushScheduler(
  getServerBookings: () => PushBookingLike[],
  getServerMovements: () => PushMovementLike[]
) {
  if (schedulerTimer) return;
  initVapid();
  loadMirrorsFromDiskOnce();

  const tick = async () => {
    try {
      const subs = readSubscriptions();
      if (subs.length === 0) return;

      const prefs = getPreferences();
      const {
        todayStr,
        dayOfWeek,
        nowMins,
        todayBookings,
        freeBlocks,
        allMovements,
        todayMovs,
      } = await resolveTodayCloudState(getServerBookings, getServerMovements);

      // 1. Upcoming appointment reminders (30 min or 60 min before start)
      if (prefs.upcomingBooking) {
        const lead = prefs.upcomingMinutes; // 30 or 60
        for (const b of todayBookings) {
          const startMins = toMins(b.hora);
          const diff = startMins - nowMins;
          if (diff <= lead && diff >= Math.max(5, lead - 10)) {
            const key = `upcoming_${lead}_${b.id}_${todayStr}`;
            if (!wasAlreadySent(key)) {
              markSent(key);
              const detail = b.syntheticFromCloudSlot
                ? `Tenés un turno agendado a las ${b.hora} hs. Abrí tu Agenda para ver los detalles.`
                : `${b.nombre} — ${b.servicio || "Lavado"}${b.tipo ? ` (${b.tipo})` : ""}`;
              await sendPushToAll({
                title: `⏰ Turno en ${diff} min · ${b.hora} hs`,
                body: detail,
                url: "/admin?tab=agenda",
                tag: `upcoming-${b.id}`,
              });
            }
          }
        }
      }

      // 2. Post-wash Caja logging reminder (after expected finish if not logged yet)
      if (prefs.logWashReminder) {
        for (const b of todayBookings) {
          const endMins = toMins(b.hora) + estimateBookingDurationMins(b);
          const elapsedAfterEnd = nowMins - endMins;
          if (elapsedAfterEnd >= 10 && elapsedAfterEnd <= 45) {
            const alreadyLogged = b.syntheticFromCloudSlot
              ? todayMovs.filter((m) => m.tipo === "Ingreso").length >= todayBookings.length
              : hasMatchingIncomeInCaja(b, todayMovs);

            if (!alreadyLogged) {
              const key = `log_wash_${b.id}_${todayStr}`;
              if (!wasAlreadySent(key)) {
                markSent(key);
                const title = b.syntheticFromCloudSlot
                  ? `💰 ¿Ya cargaste el lavado de las ${b.hora} hs?`
                  : `💰 ¿Ya cargaste el lavado de ${b.nombre}?`;
                await sendPushToAll({
                  title,
                  body: `Finalizó el turno de las ${b.hora} (${b.servicio || "Lavado"}). Tocá para registrarlo en Caja.`,
                  url: "/admin?tab=caja",
                  tag: `caja-${b.id}`,
                });
              }
            }
          }
        }
      }

      // 3. Morning agenda briefing (Tue–Sat at 07:00, Mon at 10:30, skip Sun)
      if (prefs.morningBriefing && dayOfWeek !== 0) {
        const targetMinute = dayOfWeek === 1 ? 10 * 60 + 30 : 7 * 60;
        if (nowMins >= targetMinute && nowMins <= targetMinute + 15) {
          const key = `morning_briefing_${todayStr}`;
          if (!wasAlreadySent(key)) {
            markSent(key);
            const first = todayBookings[0];
            const hoursList = todayBookings.map((b) => b.hora).join(", ");
            const body =
              todayBookings.length > 0
                ? first.syntheticFromCloudSlot
                  ? `Horarios ocupados: ${hoursList}. ${
                      freeBlocks.length > 0
                        ? `Libres hoy: ${freeBlocks.join(", ")}.`
                        : "Agenda completa hoy."
                    }`
                  : `Arrancás ${first.hora} con ${first.nombre} (${first.servicio || "Lavado"}). ${
                      freeBlocks.length > 0
                        ? `Libres hoy: ${freeBlocks.join(", ")}.`
                        : "Agenda completa hoy."
                    }`
                : `Todavía no hay turnos agendados hoy. Bloques libres: ${freeBlocks.join(", ")}.`;

            await sendPushToAll({
              title: `☀️ Agenda de hoy: ${todayBookings.length} ${todayBookings.length === 1 ? "turno" : "turnos"}`,
              body,
              url: "/admin?tab=agenda",
              tag: `morning-${todayStr}`,
            });
          }
        }
      }

      // 4. Evening Caja wrap-up (Mon–Sat at 21:15)
      if (prefs.eveningCajaReminder && dayOfWeek !== 0) {
        const eveningTarget = 21 * 60 + 15;
        if (nowMins >= eveningTarget && nowMins <= eveningTarget + 15) {
          const key = `evening_caja_${todayStr}`;
          if (!wasAlreadySent(key)) {
            markSent(key);
            const ingresosHoy = todayMovs
              .filter((m) => m.tipo === "Ingreso" && m.estado !== "Pendiente")
              .reduce((acc, m) => acc + (Number(m.monto_ars) || 0), 0);
            const lavadosRegistrados = todayMovs.filter((m) => m.tipo === "Ingreso").length;
            const sinRegistrar = Math.max(0, todayBookings.length - lavadosRegistrados);
            const pendientes = allMovements.filter(
              (m) => m.tipo === "Ingreso" && m.estado === "Pendiente"
            );

            if (todayBookings.length > 0 || lavadosRegistrados > 0 || pendientes.length > 0) {
              const parts: string[] = [
                `Registraste $${ingresosHoy.toLocaleString("es-AR")} (${lavadosRegistrados} ${
                  lavadosRegistrados === 1 ? "ingreso" : "ingresos"
                }).`,
              ];
              if (sinRegistrar > 0) {
                parts.push(
                  `Faltan registrar ~${sinRegistrar} ${
                    sinRegistrar === 1 ? "turno" : "turnos"
                  } de hoy.`
                );
              }
              if (pendientes.length > 0) {
                const totalPend = pendientes.reduce(
                  (acc, m) => acc + (Number(m.monto_ars) || 0),
                  0
                );
                parts.push(
                  `Pendiente de cobro: $${totalPend.toLocaleString("es-AR")}.`
                );
              }

              await sendPushToAll({
                title: "📊 Cierre del día · Caja LyS",
                body: parts.join(" "),
                url: "/admin?tab=caja",
                tag: `evening-${todayStr}`,
              });
            }
          }
        }
      }
    } catch (err) {
      console.warn("Push scheduler tick warning:", err);
    }
  };

  schedulerTimer = setInterval(tick, 60 * 1000);
  // Also run an initial check 15 seconds after server startup
  setTimeout(tick, 15 * 1000);
}
