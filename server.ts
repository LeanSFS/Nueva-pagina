import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";
import { ArcaService } from "./server/arcaService.ts";
import * as PushService from "./server/pushService.ts";

import fs from "fs";
import zlib from "zlib";

dotenv.config();

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

// Enable CORS for custom domain frontend calls
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Idempotency-Key");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

// In-memory cache for compressed immutable hashed assets in production
const compressedAssetCache = new Map<string, Buffer>();

// Lightweight native gzip/brotli compression for text, JS, CSS, HTML & JSON payloads
app.use((req, res, next) => {
  const acceptEnc = String(req.headers["accept-encoding"] || "");
  const supportsBr = acceptEnc.includes("br");
  const supportsGzip = acceptEnc.includes("gzip");
  if (!supportsBr && !supportsGzip) return next();

  const origSend = res.send.bind(res);

  const shouldCompress = (contentType: string, size: number) =>
    size >= 1024 &&
    /(text\/|javascript|json|xml|svg\+xml|manifest)/i.test(contentType);

  res.json = (body: any) => {
    const str = JSON.stringify(body);
    const buf = Buffer.from(str, "utf-8");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (!shouldCompress("application/json", buf.length)) {
      res.setHeader("Content-Length", String(buf.length));
      return origSend(buf);
    }
    res.setHeader("Vary", "Accept-Encoding");
    if (supportsBr) {
      const out = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Content-Length", String(out.length));
      return res.end(out);
    }
    const out = zlib.gzipSync(buf, { level: 6 });
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", String(out.length));
    return res.end(out);
  };

  // Serve compressed static files in production
  const origSendFile = res.sendFile.bind(res);
  (res as any).sendCompressedFile = (filePath: string, contentType: string, cacheControl?: string) => {
    try {
      const isImmutable = Boolean(cacheControl && cacheControl.includes("immutable"));
      const enc = supportsBr ? "br" : "gzip";
      const cacheKey = `${enc}:${filePath}`;
      res.setHeader("Content-Type", contentType);
      if (cacheControl) res.setHeader("Cache-Control", cacheControl);

      if (isImmutable && compressedAssetCache.has(cacheKey)) {
        const cached = compressedAssetCache.get(cacheKey)!;
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader("Content-Encoding", enc);
        res.setHeader("Content-Length", String(cached.length));
        return res.end(cached);
      }

      const buf = fs.readFileSync(filePath);
      if (shouldCompress(contentType, buf.length)) {
        res.setHeader("Vary", "Accept-Encoding");
        const out = supportsBr
          ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
          : zlib.gzipSync(buf, { level: 6 });
        if (isImmutable && compressedAssetCache.size < 100) {
          compressedAssetCache.set(cacheKey, out);
        }
        res.setHeader("Content-Encoding", enc);
        res.setHeader("Content-Length", String(out.length));
        return res.end(out);
      }
      res.setHeader("Content-Length", String(buf.length));
      return res.end(buf);
    } catch {
      return origSendFile(filePath);
    }
  };

  next();
});

app.use(express.json());

// Persistent Storage Directory (Bulletproof against Firebase Quota Exceeded)
const DATA_DIR = path.join(process.cwd(), "data");
const SCHEDULE_OVERRIDES_FILE = path.join(DATA_DIR, "schedule_overrides.json");

function getScheduleOverrides(): { unblockedDays: string[]; unblockedSlots: string[] } {
  try {
    if (fs.existsSync(SCHEDULE_OVERRIDES_FILE)) {
      const data = JSON.parse(fs.readFileSync(SCHEDULE_OVERRIDES_FILE, "utf-8"));
      return {
        unblockedDays: Array.isArray(data.unblockedDays) ? data.unblockedDays : [],
        unblockedSlots: Array.isArray(data.unblockedSlots) ? data.unblockedSlots : []
      };
    }
  } catch (err) {
    console.error("Error reading schedule overrides:", err);
  }
  return { unblockedDays: [], unblockedSlots: [] };
}

function saveScheduleOverrides(overrides: { unblockedDays: string[]; unblockedSlots: string[] }) {
  try {
    const dir = path.dirname(SCHEDULE_OVERRIDES_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(SCHEDULE_OVERRIDES_FILE, JSON.stringify(overrides, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving schedule overrides:", err);
  }
}

app.get("/api/schedule/overrides", (_req, res) => {
  return res.json(getScheduleOverrides());
});

app.post("/api/schedule/unblock-day", (req, res) => {
  const { fecha } = req.body;
  if (!fecha || typeof fecha !== "string") {
    return res.status(400).json({ error: "fecha is required" });
  }
  const current = getScheduleOverrides();
  const unblockedDays = new Set(current.unblockedDays);
  unblockedDays.add(fecha);
  const unblockedSlots = current.unblockedSlots.filter(s => !s.startsWith(`${fecha}_`));
  const updated = {
    unblockedDays: Array.from(unblockedDays),
    unblockedSlots
  };
  saveScheduleOverrides(updated);

  // Also purge manual blocks (never real client bookings) from local server stores
  const isManualBlock = (b: any) =>
    b?.tipo === "BLOQUEO" ||
    String(b?.nombre || "").toUpperCase().includes("BLOQUEADO") ||
    String(b?.servicio || "").toUpperCase().includes("BLOQUEO") ||
    String(b?.id || "").startsWith("block_") ||
    String(b?.id || "").startsWith("slot_");

  const bookings = getServerBookings();
  const keptBookings = bookings.filter(b => !(b.fecha === fecha && isManualBlock(b)));
  if (keptBookings.length !== bookings.length) {
    saveServerBookings(keptBookings);
  }
  const takenSlots = getServerTakenSlots();
  const keptSlots = takenSlots.filter(s => !(s.fecha === fecha && s.isBlocked));
  if (keptSlots.length !== takenSlots.length) {
    saveServerTakenSlots(keptSlots);
  }

  return res.json({ success: true, overrides: updated });
});

app.post("/api/schedule/unblock-slot", (req, res) => {
  const { fecha, hora } = req.body;
  if (!fecha || !hora) {
    return res.status(400).json({ error: "fecha and hora are required" });
  }
  const slotKey = `${fecha}_${hora}`;
  const current = getScheduleOverrides();
  const unblockedSlots = new Set(current.unblockedSlots);
  unblockedSlots.add(slotKey);
  const updated = {
    unblockedDays: current.unblockedDays,
    unblockedSlots: Array.from(unblockedSlots)
  };
  saveScheduleOverrides(updated);

  // Also remove/shrink matching manual blocks (never real client bookings) in local server stores
  const isManualBlock = (b: any) =>
    b?.tipo === "BLOQUEO" ||
    String(b?.nombre || "").toUpperCase().includes("BLOQUEADO") ||
    String(b?.servicio || "").toUpperCase().includes("BLOQUEO") ||
    String(b?.id || "").startsWith("block_") ||
    String(b?.id || "").startsWith("slot_");

  const bookings = getServerBookings();
  const nextBookings = bookings.flatMap(b => {
    if (b.fecha !== fecha || !isManualBlock(b)) return [b];
    const slots = Array.isArray(b.blockedSlots) && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
    if (b.hora !== hora && !slots.includes(hora)) return [b];
    const remaining = slots.filter((h: string) => h !== hora);
    if (remaining.length === 0) return [];
    return [{ ...b, hora: remaining[0], blockedSlots: remaining }];
  });
  saveServerBookings(nextBookings);

  const takenSlots = getServerTakenSlots();
  const keptSlots = takenSlots.filter(s => !(s.id === slotKey && s.isBlocked));
  if (keptSlots.length !== takenSlots.length) {
    saveServerTakenSlots(keptSlots);
  }

  return res.json({ success: true, overrides: updated });
});

app.post("/api/schedule/block-day", (req, res) => {
  const { fecha } = req.body;
  if (!fecha) return res.status(400).json({ error: "fecha is required" });
  const current = getScheduleOverrides();
  const updated = {
    unblockedDays: current.unblockedDays.filter(d => d !== fecha),
    unblockedSlots: current.unblockedSlots.filter(s => !s.startsWith(`${fecha}_`))
  };
  saveScheduleOverrides(updated);
  return res.json({ success: true, overrides: updated });
});

app.post("/api/schedule/block-slot", (req, res) => {
  const { fecha, hora } = req.body;
  if (!fecha || !hora) return res.status(400).json({ error: "fecha and hora are required" });
  const slotKey = `${fecha}_${hora}`;
  const current = getScheduleOverrides();
  const updated = {
    unblockedDays: current.unblockedDays,
    unblockedSlots: current.unblockedSlots.filter(s => s !== slotKey)
  };
  saveScheduleOverrides(updated);
  return res.json({ success: true, overrides: updated });
});

// Persistent Server Bookings & Taken Slots Store (Bulletproof against Firebase Quota Exceeded)
const BOOKINGS_FILE = path.join(DATA_DIR, "bookings.json");
const TAKEN_SLOTS_FILE = path.join(DATA_DIR, "taken_slots.json");

interface ServerBooking {
  id: string;
  fecha: string;
  hora: string;
  tipo: string;
  servicio: string;
  nombre: string;
  telefono: string;
  direccion: string;
  estado: string;
  blockedSlots?: string[];
  modalidad?: string;
  recargoDomicilio?: number;
  precioTotal?: number;
  indicacionesDomicilio?: string;
  cumpleRequisitosDomicilio?: boolean;
  createdAt?: string;
}

interface ServerTakenSlot {
  id: string;
  fecha: string;
  hora: string;
  isBlocked: boolean;
}

function getServerBookings(): ServerBooking[] {
  try {
    if (fs.existsSync(BOOKINGS_FILE)) {
      const data = JSON.parse(fs.readFileSync(BOOKINGS_FILE, "utf-8"));
      return Array.isArray(data) ? data : [];
    }
  } catch (err) {
    console.error("Error reading bookings file:", err);
  }
  return [];
}

function saveServerBookings(bookings: ServerBooking[]) {
  try {
    const dir = path.dirname(BOOKINGS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(BOOKINGS_FILE, JSON.stringify(bookings, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving bookings file:", err);
  }
}

function getServerTakenSlots(): ServerTakenSlot[] {
  try {
    if (fs.existsSync(TAKEN_SLOTS_FILE)) {
      const data = JSON.parse(fs.readFileSync(TAKEN_SLOTS_FILE, "utf-8"));
      return Array.isArray(data) ? data : [];
    }
  } catch (err) {
    console.error("Error reading taken_slots file:", err);
  }
  return [];
}

function saveServerTakenSlots(slots: ServerTakenSlot[]) {
  try {
    const dir = path.dirname(TAKEN_SLOTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(TAKEN_SLOTS_FILE, JSON.stringify(slots, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving taken_slots file:", err);
  }
}

const DELETED_BOOKINGS_FILE = path.join(DATA_DIR, "deleted_bookings.json");

function getServerDeletedBookingIds(): string[] {
  try {
    if (fs.existsSync(DELETED_BOOKINGS_FILE)) {
      const data = JSON.parse(fs.readFileSync(DELETED_BOOKINGS_FILE, "utf-8"));
      return Array.isArray(data) ? data : [];
    }
  } catch (err) {
    console.error("Error reading deleted_bookings file:", err);
  }
  return [];
}

function saveServerDeletedBookingIds(ids: string[]) {
  try {
    const dir = path.dirname(DELETED_BOOKINGS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(DELETED_BOOKINGS_FILE, JSON.stringify(ids, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving deleted_bookings file:", err);
  }
}

app.get("/api/bookings", (_req, res) => {
  const deletedSet = new Set(getServerDeletedBookingIds());
  const bookings = getServerBookings().filter(b => !deletedSet.has(b.id) && !b.id.startsWith('test_'));
  return res.json(bookings);
});

app.get("/api/bookings/deleted", (_req, res) => {
  return res.json(getServerDeletedBookingIds());
});

app.get("/api/taken_slots", (req, res) => {
  const from = typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null;
  const to = typeof req.query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : null;
  let slots = getServerTakenSlots();
  if (from) slots = slots.filter(s => s.fecha >= from);
  if (to) slots = slots.filter(s => s.fecha <= to);
  return res.json(slots);
});

app.post("/api/bookings", (req, res) => {
  const booking: ServerBooking & { idempotencyKey?: string; atomic?: boolean; modalidad?: string; recargoDomicilio?: number; precioTotal?: number } = req.body;
  if (!booking || !booking.id || !booking.fecha || !booking.hora) {
    return res.status(400).json({ ok: false, error: "Datos de reserva inválidos: id, fecha y hora son obligatorios." });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(booking.fecha) || !/^\d{2}:\d{2}$/.test(booking.hora)) {
    return res.status(400).json({ ok: false, error: "Formato de fecha u hora inválido." });
  }

  const isBlocked = Boolean(req.body.isBlocked);
  const isAtomic = Boolean(req.body.atomic);
  const idempotencyKey = String(req.headers["x-idempotency-key"] || booking.idempotencyKey || "").trim();

  const bookings = getServerBookings();
  const existingById = bookings.find(b => b.id === booking.id);
  const existingByKey = idempotencyKey
    ? bookings.find((b: any) => b.idempotencyKey && b.idempotencyKey === idempotencyKey)
    : undefined;
  const existingMatch = existingById || existingByKey;

  // Idempotency: repeated submission / double-tap returns the exact same reservation without duplicating
  if (isAtomic && existingMatch) {
    return res.json({ success: true, ok: true, id: existingMatch.id, booking: existingMatch, deduplicated: true });
  }

  const hoursToBlock = booking.blockedSlots && booking.blockedSlots.length > 0
    ? booking.blockedSlots
    : [booking.hora];

  const takenSlots = getServerTakenSlots();

  // Atomic slot conflict check before writing (prevents double-booking the same slot)
  if (isAtomic && !isBlocked) {
    const conflictingSlots: string[] = [];
    for (const h of hoursToBlock) {
      const sId = `${booking.fecha}_${h}`;
      if (takenSlots.some(s => s.id === sId)) {
        conflictingSlots.push(h);
      }
    }
    if (conflictingSlots.length > 0) {
      return res.status(409).json({
        success: false,
        ok: false,
        code: "SLOT_CONFLICT",
        conflictingSlots,
        message: "Ese horario acaba de ser reservado por otra persona. Elegí otro horario disponible."
      });
    }
  }

  const existingIdx = bookings.findIndex(b => b.id === booking.id);
  const isNewRecord = existingIdx < 0;
  const normalizedBooking: any = {
    ...booking,
    modalidad: booking.modalidad === "domicilio" ? "domicilio" : "taller",
    recargoDomicilio: typeof booking.recargoDomicilio === "number" && Number.isFinite(booking.recargoDomicilio)
      ? Math.max(0, Math.round(booking.recargoDomicilio))
      : 0,
    ...(typeof booking.precioTotal === "number" && Number.isFinite(booking.precioTotal)
      ? { precioTotal: Math.max(0, Math.round(booking.precioTotal)) }
      : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    blockedSlots: hoursToBlock,
    createdAt: booking.createdAt || new Date().toISOString(),
  };
  delete normalizedBooking.atomic;

  if (existingIdx >= 0) {
    bookings[existingIdx] = { ...bookings[existingIdx], ...normalizedBooking };
  } else {
    bookings.push(normalizedBooking);
  }
  saveServerBookings(bookings);

  // Synchronize taken_slots atomically
  for (const h of hoursToBlock) {
    const sId = `${booking.fecha}_${h}`;
    const slotIdx = takenSlots.findIndex(s => s.id === sId);
    const newSlot: ServerTakenSlot = {
      id: sId,
      fecha: booking.fecha,
      hora: h,
      isBlocked: isBlocked || booking.nombre?.includes('BLOQUEADO') || booking.tipo === 'BLOQUEO'
    };
    if (slotIdx >= 0) {
      takenSlots[slotIdx] = newSlot;
    } else {
      takenSlots.push(newSlot);
    }
  }
  saveServerTakenSlots(takenSlots);

  // Clear any stale unblock overrides for this booking's date/slots
  const currentOverrides = getScheduleOverrides();
  const bookedSlotKeys = new Set(hoursToBlock.map((h: string) => `${booking.fecha}_${h}`));
  const nextUnblockedDays = currentOverrides.unblockedDays.filter(d => d !== booking.fecha);
  const nextUnblockedSlots = currentOverrides.unblockedSlots.filter(s => !bookedSlotKeys.has(s));
  if (
    nextUnblockedDays.length !== currentOverrides.unblockedDays.length ||
    nextUnblockedSlots.length !== currentOverrides.unblockedSlots.length
  ) {
    saveScheduleOverrides({
      unblockedDays: nextUnblockedDays,
      unblockedSlots: nextUnblockedSlots
    });
  }

  // If previously marked deleted, unmark it
  const deletedIds = getServerDeletedBookingIds();
  if (deletedIds.includes(booking.id)) {
    saveServerDeletedBookingIds(deletedIds.filter(id => id !== booking.id));
  }

  // Trigger instant admin Web Push asynchronously (failures never break or roll back saved booking)
  if (isNewRecord && !isBlocked) {
    PushService.notifyNewBooking(normalizedBooking).catch(() => null);
  }

  return res.json({ success: true, ok: true, id: normalizedBooking.id, booking: normalizedBooking, deduplicated: false });
});

app.delete("/api/bookings/:id", (req, res) => {
  const { id } = req.params;
  const fecha = (req.body?.fecha || req.query?.fecha) as string | undefined;
  const hora = (req.body?.hora || req.query?.hora) as string | undefined;
  const blockedSlots = (req.body?.blockedSlots || (req.query?.blockedSlots ? String(req.query.blockedSlots).split(',') : undefined)) as string[] | undefined;

  const deletedIds = getServerDeletedBookingIds();
  if (!deletedIds.includes(id)) {
    deletedIds.push(id);
    saveServerDeletedBookingIds(deletedIds);
  }

  const bookings = getServerBookings();
  const target = bookings.find(b => b.id === id);
  const updatedBookings = bookings.filter(b => b.id !== id);
  saveServerBookings(updatedBookings);

  const targetFecha = target?.fecha || fecha;
  const targetHora = target?.hora || hora;
  const targetSlots = (target?.blockedSlots && target.blockedSlots.length > 0)
    ? target.blockedSlots
    : (Array.isArray(blockedSlots) && blockedSlots.length > 0)
      ? blockedSlots
      : targetHora ? [targetHora] : [];

  if (targetFecha && targetSlots.length > 0) {
    const hoursSet = new Set(targetSlots.map(h => `${targetFecha}_${h}`));
    const takenSlots = getServerTakenSlots();
    const updatedSlots = takenSlots.filter(s => !hoursSet.has(s.id));
    saveServerTakenSlots(updatedSlots);

    const overrides = getScheduleOverrides();
    const unblockedSet = new Set(overrides.unblockedSlots || []);
    for (const h of targetSlots) {
      unblockedSet.add(`${targetFecha}_${h}`);
    }
    overrides.unblockedSlots = Array.from(unblockedSet);
    saveScheduleOverrides(overrides);
  }

  if (target) {
    PushService.notifyBookingCancelled(target).catch(() => null);
  }

  return res.json({ success: true, deletedId: id });
});

app.get("/api/taken-slots", (_req, res) => {
  return res.json(getServerTakenSlots());
});

app.post("/api/taken-slots", (req, res) => {
  const { slots } = req.body;
  if (!Array.isArray(slots)) {
    return res.status(400).json({ error: "slots array is required" });
  }
  const current = getServerTakenSlots();
  const map = new Map(current.map(s => [s.id, s]));
  for (const s of slots) {
    if (s && s.id && s.fecha && s.hora) {
      map.set(s.id, s);
    }
  }
  const updated = Array.from(map.values());
  saveServerTakenSlots(updated);
  return res.json({ success: true, count: updated.length });
});

// Persistent Server Movements Store (Movements in Caja)
const MOVEMENTS_FILE = path.join(DATA_DIR, "movements.json");

function getServerMovements(): any[] {
  try {
    if (fs.existsSync(MOVEMENTS_FILE)) {
      const data = JSON.parse(fs.readFileSync(MOVEMENTS_FILE, "utf-8"));
      return Array.isArray(data) ? data : [];
    }
  } catch (err) {
    console.error("Error reading movements file:", err);
  }
  return [];
}

function saveServerMovements(movements: any[]) {
  try {
    const dir = path.dirname(MOVEMENTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(MOVEMENTS_FILE, JSON.stringify(movements, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving movements file:", err);
  }
}

app.get("/api/movements", (_req, res) => {
  return res.json(getServerMovements());
});

app.post("/api/movements", (req, res) => {
  const mov = req.body;
  if (!mov || !mov.id) {
    return res.status(400).json({ error: "id is required for movement" });
  }
  const current = getServerMovements();
  const map = new Map(current.map(m => [m.id, m]));
  map.set(mov.id, mov);
  const updated = Array.from(map.values()).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
  saveServerMovements(updated);
  return res.json({ success: true, movement: mov });
});

app.delete("/api/movements/:id", (req, res) => {
  const { id } = req.params;
  const current = getServerMovements();
  const updated = current.filter(m => m.id !== id);
  saveServerMovements(updated);
  return res.json({ success: true, deletedId: id });
});

let genAiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  if (!genAiClient) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw new Error("GEMINI_API_KEY process environment variable is required.");
    }
    genAiClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return genAiClient;
}

function getArgentinaCalendarInfo() {
  const now = new Date();
  const fmtDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const fmtTime = new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const fmtWeekday = new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    weekday: "long",
  });

  const todayStr = fmtDate.format(now);
  const currentTimeStr = fmtTime.format(now);
  const [ty, tm, td] = todayStr.split("-").map(Number);

  const upcomingDays: { label: string; fecha: string; dia: string }[] = [];
  for (let offset = -1; offset <= 10; offset++) {
    const d = new Date(Date.UTC(ty, tm - 1, td + offset, 15, 0, 0));
    const f = fmtDate.format(d);
    const dia = fmtWeekday.format(d);
    const label =
      offset === -1 ? "ayer" : offset === 0 ? "hoy" : offset === 1 ? "mañana" : dia;
    upcomingDays.push({ label, fecha: f, dia });
  }

  return { todayStr, currentTimeStr, upcomingDays };
}

const ASSISTANT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    action: {
      type: Type.STRING,
      enum: [
        "QUERY_SUMMARY",
        "ADD_MOVEMENT",
        "CREATE_BOOKING",
        "CANCEL_BOOKING",
        "RESCHEDULE_BOOKING",
        "BLOCK_SLOT",
        "BLOCK_DAY",
        "UNBLOCK_SLOT",
        "UNBLOCK_DAY",
        "CLIENT_LOOKUP",
        "WHATSAPP_MESSAGE",
        "UPDATE_SERVICE_PRICE",
        "NAVIGATE_TAB",
      ],
    },
    requiresConfirmation: {
      type: Type.BOOLEAN,
      description:
        "True OBLIGATORIO para acciones críticas: CANCEL_BOOKING, RESCHEDULE_BOOKING, BLOCK_DAY, UPDATE_SERVICE_PRICE. False para consultas, WhatsApp, ADD_MOVEMENT, CREATE_BOOKING, BLOCK_SLOT, UNBLOCK_SLOT, UNBLOCK_DAY y NAVIGATE_TAB.",
    },
    reply: {
      type: Type.STRING,
      description:
        "Respuesta clara, concisa y natural en español argentino (voseo: podés, tenés, querés). Usa saltos de línea para listas si hace falta.",
    },
    suggestedTab: {
      type: Type.STRING,
      description:
        "Pestaña relacionada opcional: agenda, caja, catalog, facturacion, stats, metrics, gallery o cadena vacía.",
    },
    movement: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        tipo: { type: Type.STRING, enum: ["Ingreso", "Gasto"] },
        concepto: { type: Type.STRING },
        monto_ars: { type: Type.NUMBER },
        categoria: { type: Type.STRING },
        medio: { type: Type.STRING },
        estado: { type: Type.STRING, enum: ["Pagado", "Pendiente"] },
        fecha: { type: Type.STRING },
        cliente: { type: Type.STRING },
      },
    },
    bookingCreate: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        fecha: { type: Type.STRING },
        hora: { type: Type.STRING },
        nombre: { type: Type.STRING },
        telefono: { type: Type.STRING },
        tipo: { type: Type.STRING },
        servicio: { type: Type.STRING },
        modalidad: { type: Type.STRING, enum: ["taller", "domicilio"] },
        direccion: { type: Type.STRING },
        precioTotal: { type: Type.NUMBER },
      },
    },
    bookingCancel: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        bookingId: { type: Type.STRING },
        fecha: { type: Type.STRING },
        hora: { type: Type.STRING },
        nombre: { type: Type.STRING },
        servicio: { type: Type.STRING },
        motivo: { type: Type.STRING },
      },
    },
    bookingReschedule: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        bookingId: { type: Type.STRING },
        nombre: { type: Type.STRING },
        servicio: { type: Type.STRING },
        oldFecha: { type: Type.STRING },
        oldHora: { type: Type.STRING },
        newFecha: { type: Type.STRING },
        newHora: { type: Type.STRING },
      },
    },
    slotBlock: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        fecha: { type: Type.STRING },
        hora: { type: Type.STRING },
        motivo: { type: Type.STRING },
      },
    },
    slotUnblock: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        fecha: { type: Type.STRING },
        hora: { type: Type.STRING },
      },
    },
    priceUpdate: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        serviceId: { type: Type.STRING },
        serviceName: { type: Type.STRING },
        vehicleTier: { type: Type.STRING, enum: ["all", "auto", "suv", "pickup"] },
        newPrice: { type: Type.NUMBER },
        deltaAmount: { type: Type.NUMBER },
      },
    },
    whatsappDraft: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        clientName: { type: Type.STRING },
        phone: { type: Type.STRING },
        message: { type: Type.STRING },
      },
    },
    clientMatches: {
      type: Type.ARRAY,
      nullable: true,
      items: {
        type: Type.OBJECT,
        properties: {
          nombre: { type: Type.STRING },
          telefono: { type: Type.STRING },
          vehiculo: { type: Type.STRING },
          visitas: { type: Type.NUMBER },
          ultimoServicio: { type: Type.STRING },
          ultimaFecha: { type: Type.STRING },
        },
      },
    },
    navigateTab: {
      type: Type.STRING,
      nullable: true,
    },
  },
  required: ["action", "requiresConfirmation", "reply"],
};

// Admin Assistant Endpoint
app.post("/api/admin/assistant", async (req, res) => {
  try {
    const rawPrompt = req.body?.prompt;
    const rawHistory = req.body?.history;
    const context = req.body?.context;

    if (!rawPrompt || typeof rawPrompt !== "string" || !rawPrompt.trim()) {
      return res.status(400).json({ error: "El comando de voz o texto es requerido." });
    }

    const prompt = rawPrompt.trim().slice(0, 2000);
    const { todayStr, currentTimeStr, upcomingDays } = getArgentinaCalendarInfo();

    const safeHistory: { role: "user" | "model"; parts: { text: string }[] }[] = [];
    if (Array.isArray(rawHistory)) {
      for (const item of rawHistory.slice(-10)) {
        if (!item || typeof item.text !== "string" || !item.text.trim()) continue;
        const role = item.role === "assistant" ? "model" : "user";
        safeHistory.push({
          role,
          parts: [{ text: item.text.trim().slice(0, 800) }],
        });
      }
    }

    const systemInstruction = `Sos el Bot IA oficial del Panel de Administración de "LyS Lavados" (estética automotriz y detailing en Cipolletti, Venezuela 1659).
Hablás siempre en español argentino natural y directo (voseo: "podés", "tenés", "querés"). Sos rápido, preciso y no inventás datos que no estén en el contexto.

FECHA Y HORA ACTUAL EN ARGENTINA:
- Hoy: ${todayStr} (${upcomingDays.find((d) => d.label === "hoy")?.dia || ""})
- Hora actual: ${currentTimeStr}
- Referencia exacta de fechas cercanas:
${upcomingDays.map((d) => `  • ${d.label} (${d.dia}): ${d.fecha}`).join("\n")}

HORARIOS VIGENTES (VERANO UNIFICADO):
- Martes a Sábado: bloques de 2 horas -> 07:30, 09:30, 11:30 (mañana, corte por calor 13:30–17:00) y 17:00, 19:00 (tarde, cierre 21:00).
- Lunes: desde mediodía -> 11:30, 17:00, 19:00.
- Domingos: CERRADO.
- Regla de 2 bloques: "Tapizados de Tela" o trabajos > 2 horas ocupan 2 bloques seguidos del MISMO turno (07:30+09:30, 09:30+11:30 o 17:00+19:00). Nunca empiezan a las 11:30 ni a las 19:00.

REGLAS DE INTERPRETACIÓN:
- Montos: "40mil", "40k", "$40.000", "cuarenta mil" -> 40000. "5mil" -> 5000.
- Medios de pago válidos: "Efectivo", "Transferencia", "Mercado Pago", "Tarjeta". Si no menciona, usá "Efectivo".
- Categorías de Ingreso: "Lavado", "Extra", "Propina", "Otros". Categorías de Gasto: "Insumos", "Herramientas", "Mantenimiento", "Publicidad", "Impuestos", "Otros".
- Si te piden agendar un turno ("agendá a Juan mañana a las 09:30 un lavado full para una Hilux, tel 299..."), usá CREATE_BOOKING. Si falta fecha, hora, nombre o servicio, NO inventes: respondé con QUERY_SUMMARY pidiendo los datos faltantes.
- Si te piden cancelar o eliminar un turno, buscá el bookingId exacto en el contexto y usá CANCEL_BOOKING con requiresConfirmation: true. Si además piden avisarle por WhatsApp (o tiene teléfono válido), completá también whatsappDraft con un mensaje cordial de LyS Lavados listo para enviar.
- Si te piden reprogramar/mover un turno, buscá el bookingId exacto y usá RESCHEDULE_BOOKING con requiresConfirmation: true (y opcionalmente whatsappDraft avisando el nuevo horario).
- Si te piden bloquear un horario puntual (ej: "bloqueá mañana a las 17:00"), usá BLOCK_SLOT con requiresConfirmation: false.
- Si te piden bloquear TODO un día (ej: "bloqueá todo el sábado"), usá BLOCK_DAY con requiresConfirmation: true.
- Si te piden liberar/desbloquear un horario o día, usá UNBLOCK_SLOT o UNBLOCK_DAY con requiresConfirmation: false.
- Si te piden buscar un cliente, su teléfono o su historial ("buscá el teléfono de Lucas", "cuántas veces vino Sofía"), usá CLIENT_LOOKUP llenando clientMatches desde el directorio de clientes del contexto. Si además piden armar un WhatsApp o tiene teléfono, completá whatsappDraft con un mensaje breve y útil.
- Si te piden redactar o mandar un WhatsApp a un cliente ("armale un WhatsApp a Martín avisando que el auto ya está listo"), usá WHATSAPP_MESSAGE con whatsappDraft completado buscando su teléfono real en el contexto.
- Si te piden cambiar el precio de un servicio del catálogo, usá UPDATE_SERVICE_PRICE con requiresConfirmation: true.
- Si preguntan sobre turnos, horarios libres, ingresos, gastos, balances, pendientes de cobro o precios vigentes, usá QUERY_SUMMARY y respondé con datos exactos del contexto (en pesos con formato $XX.XXX).

POLÍTICA DE CONFIRMACIÓN (CRÍTICO):
- requiresConfirmation MUST BE true para: CANCEL_BOOKING, RESCHEDULE_BOOKING, BLOCK_DAY, UPDATE_SERVICE_PRICE.
- requiresConfirmation MUST BE false para: QUERY_SUMMARY, ADD_MOVEMENT, CREATE_BOOKING, BLOCK_SLOT, UNBLOCK_SLOT, UNBLOCK_DAY, CLIENT_LOOKUP, WHATSAPP_MESSAGE, NAVIGATE_TAB.

CONTEXTO OPERATIVO EN VIVO DEL TALLER:
${JSON.stringify(context || {})}`;

    const ai = getGeminiClient();
    const contents = [
      ...safeHistory,
      { role: "user" as const, parts: [{ text: prompt }] },
    ];

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: ASSISTANT_RESPONSE_SCHEMA,
      },
    });

    const responseText = response.text || "{}";
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(responseText);
    } catch {
      parsed = {
        action: "QUERY_SUMMARY",
        requiresConfirmation: false,
        reply: responseText || "No pude interpretar el pedido. ¿Me lo repetís de otra forma?",
      };
    }

    // Enforce server-side safety tier for critical actions regardless of model output
    const criticalActions = new Set([
      "CANCEL_BOOKING",
      "RESCHEDULE_BOOKING",
      "BLOCK_DAY",
      "UPDATE_SERVICE_PRICE",
    ]);
    if (criticalActions.has(parsed.action)) {
      parsed.requiresConfirmation = true;
    }

    return res.json(parsed);
  } catch (error: any) {
    console.error("Error in /api/admin/assistant:", error);
    return res.status(500).json({
      error: "No pude conectar con el asistente en este momento. Intentá nuevamente.",
    });
  }
});

// ==========================================
// ARCA (EX AFIP) FREE DIRECT INTEGRATION
// ==========================================

// 1. Get ARCA Server status (FEDummy)
app.get("/api/arca/status", async (req, res) => {
  try {
    const isProd = req.query.production !== "false";
    const status = await ArcaService.checkStatus(isProd);
    return res.json(status);
  } catch (error: any) {
    return res.status(500).json({ online: false, error: error.message });
  }
});

// 2. Get Certificate & Key status
app.get("/api/arca/cert-info", (req, res) => {
  try {
    const info = ArcaService.getCertInfo();
    return res.json(info);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// 3. Save Certificate and/or Private Key
app.post("/api/arca/save-certs", (req, res) => {
  try {
    const { certPem, keyPem } = req.body;
    if (!certPem && !keyPem) {
      return res.status(400).json({ error: "Debe proveer al menos el certificado o la clave privada." });
    }
    ArcaService.saveCertificates(certPem || "", keyPem || "");
    const info = ArcaService.getCertInfo();
    return res.json({ success: true, info, message: "Certificados guardados con éxito en el servidor." });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// 4. Generate fresh RSA 2048 key and CSR
app.post("/api/arca/generate-csr", (req, res) => {
  try {
    const { cuit, razonSocial } = req.body;
    const cleanCuit = String(cuit || "20411564550").replace(/\D/g, "");
    const cleanRazon = String(razonSocial || "LyS Lavados");
    const result = ArcaService.generateCsr(cleanCuit, cleanRazon);
    return res.json({
      success: true,
      cuit: cleanCuit,
      razonSocial: cleanRazon,
      csrPem: result.csrPem,
      downloadUrl: "/pedido_arca.csr",
      message: "CSR y Clave Privada generados con éxito."
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// 5. Test WSAA Authentication (Token & Sign)
app.post("/api/arca/test-auth", async (req, res) => {
  try {
    const isProd = req.body.production !== false;
    const auth = await ArcaService.getAuth(isProd);
    return res.json({
      success: true,
      message: "¡Autenticación con ARCA (WSAA) exitosa! Token y Sign obtenidos.",
      auth: {
        hasToken: !!auth.token,
        hasSign: !!auth.sign
      }
    });
  } catch (error: any) {
    return res.status(400).json({
      success: false,
      error: error.message || "Error al autenticar con ARCA."
    });
  }
});

// 6. Get Last Voucher
app.get("/api/arca/ultimo-comprobante", async (req, res) => {
  try {
    const cuit = String(req.query.cuit || "20411564550");
    const puntoVenta = Number(req.query.puntoVenta || 2);
    const tipoComprobante = Number(req.query.tipoComprobante || 11);
    const isProd = req.query.production !== "false";

    const lastVoucher = await ArcaService.getLastVoucher(cuit, puntoVenta, tipoComprobante, isProd);
    return res.json({
      success: true,
      puntoVenta,
      tipoComprobante,
      ultimoComprobante: lastVoucher,
      proximoComprobante: lastVoucher + 1
    });
  } catch (error: any) {
    return res.status(400).json({
      success: false,
      error: error.message || "Error al consultar último comprobante en ARCA."
    });
  }
});

// 7. Emit Electronic Invoice directly with ARCA
app.post("/api/arca/emitir", async (req, res) => {
  try {
    const {
      cuit,
      puntoVenta,
      tipoComprobante,
      concepto,
      docTipo,
      docNro,
      total,
      clienteNombre,
      clienteEmail,
      clienteTelefono,
      descripcionServicio,
      production
    } = req.body;

    const result = await ArcaService.emitirFactura({
      cuit: cuit || "20411564550",
      puntoVenta: Number(puntoVenta || 2),
      tipoComprobante: Number(tipoComprobante || 11),
      concepto: Number(concepto || 2),
      docTipo: Number(docTipo || 99),
      docNro: docNro || "0",
      total: Number(total),
      clienteNombre: clienteNombre || "Consumidor Final",
      clienteEmail,
      clienteTelefono,
      descripcionServicio,
      production: production !== false
    });

    return res.json(result);
  } catch (error: any) {
    console.error("Error emitiendo factura ARCA:", error);
    return res.status(400).json({
      success: false,
      error: error.message || "Error al procesar la factura con ARCA."
    });
  }
});

// 8. Facturas Persistence Endpoints
app.get("/api/arca/facturas", (req, res) => {
  try {
    const facturas = ArcaService.getSavedFacturas();
    return res.json({ success: true, facturas });
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post("/api/arca/facturas", (req, res) => {
  try {
    const factura = req.body;
    if (!factura || !factura.id) {
      return res.status(400).json({ success: false, error: "Factura requerida." });
    }
    ArcaService.saveFacturaRecord(factura);
    return res.json({ success: true });
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// 9. Sync Past Vouchers directly from AFIP / ARCA
app.post("/api/arca/sync-vouchers", async (req, res) => {
  try {
    const cuit = String(req.body.cuit || "20411564550");
    const puntoVenta = Number(req.body.puntoVenta || 2);
    const tipoComprobante = Number(req.body.tipoComprobante || 11);
    const isProd = req.body.production !== false;

    const result = await ArcaService.syncVouchersFromAfip(cuit, puntoVenta, tipoComprobante, isProd);
    return res.json({ success: true, ...result });
  } catch (e: any) {
    console.error("Error syncing vouchers from AFIP:", e);
    return res.status(500).json({ success: false, error: e.message });
  }
});

// AI / LLMs and SEO Knowledge Endpoints
app.get("/llms.txt", (req, res) => {
  const filePath = path.join(process.cwd(), "public", "llms.txt");
  res.setHeader("Content-Type", "text/markdown; charset=utf-8");
  res.sendFile(filePath);
});

app.get("/llms-full.txt", (req, res) => {
  const filePath = path.join(process.cwd(), "public", "llms-full.txt");
  res.setHeader("Content-Type", "text/markdown; charset=utf-8");
  res.sendFile(filePath);
});

app.get("/robots.txt", (req, res) => {
  const filePath = path.join(process.cwd(), "public", "robots.txt");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.sendFile(filePath);
});

app.get("/sitemap.xml", (req, res) => {
  const filePath = path.join(process.cwd(), "public", "sitemap.xml");
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.sendFile(filePath);
});

// JSON Knowledge base for AI Search / Agents (unified with current LyS modalities & catalog)
app.get("/api/knowledge", (_req, res) => {
  res.json({
    business_name: "LyS Lavados",
    tagline: "Lavado y detailing a domicilio en Cipolletti",
    whatsapp: "+54 9 299 576-0611",
    modalities: {
      domicilio: {
        enabled: true,
        coverage: "Cipolletti, Río Negro",
        requirements: "Llevamos nuestras máquinas, hidrolavadora y productos profesionales. El cliente solo necesita canilla de agua y enchufe cerca del vehículo.",
        note: "El viático se muestra desglosado al cotizar (puede estar bonificado a $0 según promoción o abono vigente)."
      },
      nuestro_domicilio: {
        enabled: true,
        address: "Venezuela 1659, Cipolletti, Río Negro, Argentina",
        postal_code: "8324"
      }
    },
    schedule: {
      monday: "11:30 a 13:30 y 17:00 a 21:00",
      tuesday_to_saturday: "07:30 a 13:30 y 17:00 a 21:00",
      sunday: "Cerrado"
    },
    booking_url: "https://lyslavados.com/turnoexpress",
    website: "https://lyslavados.com",
    social: {
      instagram: "https://instagram.com/lys.lavados",
      facebook: "https://facebook.com/lys.lavados"
    },
    payment_methods: ["Efectivo", "Transferencia Bancaria", "Mercado Pago"],
    services: [
      {
        id: "lavado_exterior",
        name: "Lavado Exterior",
        description: "Lavado manual con espuma activa pH neutro, llantas, pasaruedas, secado técnico sin rayas y cera hidrofóbica.",
        duration_minutes: 60,
        prices_ars: { auto: 20000, suv: 25000, pickup: 30000 }
      },
      {
        id: "detallado_interior",
        name: "Detallado Interior",
        description: "Aspirado profundo, pincelado de ventilaciones y consola, protector UV sin siliconas grasosas y vidrios.",
        duration_minutes: 60,
        prices_ars: { auto: 25000, suv: 30000, pickup: 30000 }
      },
      {
        id: "limpieza_techo",
        name: "Limpieza de Techo",
        description: "Remoción manual de manchas y hollín con espuma seca cuidando el adhesivo original.",
        duration_minutes: 45,
        prices_ars: { auto: 15000, suv: 15000, pickup: 15000 }
      },
      {
        id: "tapizados_tela",
        name: "Tapizados de Tela",
        description: "Inyección y extracción profunda de manchas, ácaros y olores en butacas de tela.",
        duration_minutes: 180,
        prices_ars: { auto: 60000, suv: 60000, pickup: 60000 }
      },
      {
        id: "tapizados_cuero",
        name: "Tapizados de Cuero",
        description: "Limpieza suave y nutrición humectante mate contra grietas y resequedad.",
        duration_minutes: 45,
        prices_ars: { auto: 30000, suv: 30000, pickup: 30000 }
      }
    ],
    packs: [
      { id: "full", name: "Lavado Full (Exterior + Interior)", duration_minutes: 120, includes: ["Lavado Exterior", "Detallado Interior"] },
      { id: "interior_tela", name: "Interior Completo de Tela", duration_minutes: 285, includes: ["Detallado Interior", "Limpieza de Techo", "Tapizados de Tela"] },
      { id: "interior_cuero", name: "Interior Completo de Cuero", duration_minutes: 150, includes: ["Detallado Interior", "Limpieza de Techo", "Tapizados de Cuero"] }
    ],
    abono_mensual: {
      description: "2 visitas mensuales a domicilio en Cipolletti (1 Lavado Full + 1 Mantenimiento Exterior quincenal) con viáticos bonificados.",
      prices_ars: { auto: 60000, suv: 70000, pickup: 80000 }
    }
  });
});

// Google Reviews API (Google Places New API sync + Cache)
const GOOGLE_REVIEWS_FILE = path.join(DATA_DIR, "google_reviews.json");

function getStoredReviews() {
  try {
    if (fs.existsSync(GOOGLE_REVIEWS_FILE)) {
      return JSON.parse(fs.readFileSync(GOOGLE_REVIEWS_FILE, "utf-8"));
    }
  } catch (err) {
    console.error("Error reading stored google reviews:", err);
  }
  return {
    placeName: "LyS Lavados",
    address: "Venezuela 1659, R8324 Cipolletti, Río Negro",
    rating: 5.0,
    userRatingCount: 38,
    googleMapsUri: "https://maps.google.com/?q=LyS+Lavados+Cipolletti,+Venezuela+1659",
    writeReviewUri: "https://search.google.com/local/writereview?placeid=ChIJW2i9G92rY5YRb-OQ2vX_w8w",
    lastSynced: new Date().toISOString(),
    reviews: []
  };
}

function saveStoredReviews(data: any) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(GOOGLE_REVIEWS_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving google reviews:", err);
  }
}

async function syncGooglePlacesReviews(): Promise<any> {
  const current = getStoredReviews();
  const apiKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return current;
  }

  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.displayName,places.rating,places.userRatingCount,places.reviews,places.googleMapsUri,places.googleMapsLinks",
        "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio"
      },
      body: JSON.stringify({
        textQuery: "LyS Lavados Venezuela 1659 Cipolletti",
        maxResultCount: 1,
        languageCode: "es"
      })
    });

    if (response.ok) {
      const data = await response.json();
      const place = data.places && data.places[0];
      if (place) {
        if (place.rating) current.rating = place.rating;
        if (place.userRatingCount) current.userRatingCount = place.userRatingCount;
        if (place.googleMapsUri) current.googleMapsUri = place.googleMapsUri;
        if (place.googleMapsLinks?.writeAReviewUri) current.writeReviewUri = place.googleMapsLinks.writeAReviewUri;

        if (Array.isArray(place.reviews) && place.reviews.length > 0) {
          const remoteReviews = place.reviews.map((r: any, idx: number) => ({
            id: r.name || `remote-${idx}`,
            authorName: r.authorAttribution?.displayName || "Cliente Google",
            authorPhoto: r.authorAttribution?.photoUri || null,
            authorInitial: (r.authorAttribution?.displayName || "C").slice(0, 2).toUpperCase(),
            role: "Google Reviewer",
            rating: r.rating || 5,
            relativeTime: r.relativePublishTimeDescription || "Reciente",
            text: r.text?.text || r.originalText?.text || "",
            highlight: "",
            service: "Servicio Verificado",
            verified: true
          }));

          const existingTexts = new Set(current.reviews.map((cr: any) => cr.text));
          for (const rr of remoteReviews) {
            if (rr.text && !existingTexts.has(rr.text)) {
              current.reviews.unshift(rr);
            }
          }
        }
        current.lastSynced = new Date().toISOString();
        saveStoredReviews(current);
      }
    }
  } catch (err) {
    console.warn("Could not sync remote Google Places reviews, using cached data:", err);
  }
  return current;
}

app.get("/api/reviews", async (_req, res) => {
  const reviewsData = await syncGooglePlacesReviews();
  return res.json(reviewsData);
});

app.post("/api/reviews/sync", async (_req, res) => {
  const reviewsData = await syncGooglePlacesReviews();
  return res.json({ success: true, data: reviewsData });
});

// Service Worker served at root scope for iPhone (iOS 16.4+) & Android Web Push
app.get("/sw.js", (_req, res) => {
  const filePath = path.join(process.cwd(), "public", "sw.js");
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Service-Worker-Allowed", "/");
  res.sendFile(filePath);
});

// ==========================================
// ADMIN WEB PUSH NOTIFICATIONS (iOS & ANDROID)
// ==========================================

app.get("/api/push/public-key", (_req, res) => {
  return res.json({ publicKey: PushService.getPublicKey() });
});

app.get("/api/push/status", (req, res) => {
  const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : undefined;
  return res.json(PushService.getStatus(endpoint));
});

app.get("/api/push/today-summary", async (_req, res) => {
  try {
    const state = await PushService.resolveTodayCloudState(getServerBookings, getServerMovements);
    return res.json({
      fecha: state.todayStr,
      turnosHoy: state.todayBookings.length,
      horariosOcupados: state.todayBookings.map((b) => ({
        hora: b.hora,
        nombre: b.nombre,
        servicio: b.servicio || "",
      })),
      bloquesLibres: state.freeBlocks,
      cloudSlotsDetectados: state.cloudSlotsCount,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || "Error consultando agenda en la nube." });
  }
});

app.post("/api/push/subscribe", (req, res) => {
  const { subscription, deviceLabel } = req.body || {};
  const result = PushService.subscribe(subscription, deviceLabel);
  if (!result.ok) {
    return res.status(400).json(result);
  }
  return res.json(result);
});

app.post("/api/push/unsubscribe", (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : "";
  if (!endpoint) {
    return res.status(400).json({ ok: false, error: "endpoint requerido" });
  }
  return res.json(PushService.unsubscribe(endpoint));
});

app.get("/api/push/preferences", (_req, res) => {
  return res.json({ preferences: PushService.getPreferences() });
});

app.put("/api/push/preferences", (req, res) => {
  const preferences = PushService.updatePreferences(req.body || {});
  return res.json({ ok: true, preferences });
});

app.post("/api/push/test", async (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : undefined;
  const result = await PushService.sendTestNotification(endpoint);
  if (result.sent === 0) {
    return res.status(400).json({
      ...result,
      error: "No hay dispositivos activos suscriptos para recibir la notificación de prueba.",
    });
  }
  return res.json({ ok: true, ...result });
});

app.post("/api/push/sync-context", (req, res) => {
  const { bookings, movements } = req.body || {};
  PushService.syncAdminContext(
    Array.isArray(bookings) ? bookings : [],
    Array.isArray(movements) ? movements : []
  );
  return res.json({ ok: true });
});

// Vite middleware for dev / static for prod
async function setupServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    const mimeByExt: Record<string, string> = {
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".txt": "text/plain; charset=utf-8",
      ".xml": "application/xml; charset=utf-8",
      ".webmanifest": "application/manifest+json; charset=utf-8",
    };

    // Serve compressed JS/CSS/HTML/SVG/JSON from dist with strong caching on hashed assets
    app.use((req, res, next) => {
      if (req.method !== "GET" || req.path.startsWith("/api/")) return next();
      const rel = req.path === "/" ? "index.html" : req.path.replace(/^\/+/, "");
      const candidate = path.resolve(distPath, rel);
      if (!candidate.startsWith(distPath)) return next();
      const ext = path.extname(candidate).toLowerCase();
      if (mimeByExt[ext] && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const isHashedAsset = rel.startsWith("assets/");
        const cache = isHashedAsset ? "public, max-age=31536000, immutable" : "public, max-age=300";
        return (res as any).sendCompressedFile
          ? (res as any).sendCompressedFile(candidate, mimeByExt[ext], cache)
          : res.sendFile(candidate);
      }
      next();
    });

    app.use(express.static(distPath, { maxAge: "7d" }));

    // Dedicated lightweight entry for /turnoexpress
    app.get(["/turnoexpress", "/turnoexpress/"], (_req, res) => {
      const expressHtml = path.join(distPath, "turnoexpress.html");
      const target = fs.existsSync(expressHtml) ? expressHtml : path.join(distPath, "index.html");
      return (res as any).sendCompressedFile
        ? (res as any).sendCompressedFile(target, "text/html; charset=utf-8", "no-cache")
        : res.sendFile(target);
    });

    app.get("*", (_req, res) => {
      const indexHtml = path.join(distPath, "index.html");
      return (res as any).sendCompressedFile
        ? (res as any).sendCompressedFile(indexHtml, "text/html; charset=utf-8", "no-cache")
        : res.sendFile(indexHtml);
    });
  }

  PushService.startPushScheduler(getServerBookings, getServerMovements);

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

setupServer();
