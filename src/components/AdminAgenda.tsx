import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Calendar, 
  Clock, 
  User, 
  Phone, 
  Package, 
  Trash2, 
  CheckCircle2, 
  AlertCircle,
  X,
  Plus,
  Loader2,
  Lock,
  Unlock,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  ListFilter,
  Zap,
  ExternalLink,
  Search,
  DollarSign,
  Car,
  Check,
  RotateCcw,
  SlidersHorizontal,
  ArrowRight,
  Filter,
  MapPin
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  firestoreService, 
  Booking, 
  calculateDurationFromServiceName, 
  calculateBlockedSlotsForStart,
  sanitizeBlockedSlots,
  CatalogService,
  CatalogVehicle 
} from '../services/firestoreService.ts';
import { fetchSlots, clearCache, getArgentinaDate } from '../services/availabilityService.ts';
import { SERVICES, VEHICLES } from '../constants.ts';
import { auth } from '../services/firebase.ts';

interface AdminAgendaProps {
  customerVisits?: Record<string, number>;
  dbServices?: CatalogService[];
  dbVehicles?: CatalogVehicle[];
  currentUser?: any;
  onLoginGoogle?: () => void;
  onRefreshParent?: () => void;
}

export default function AdminAgenda({ 
  customerVisits = {},
  dbServices = [],
  dbVehicles = [],
  currentUser = null,
  onLoginGoogle,
  onRefreshParent
}: AdminAgendaProps) {
  const [allBookings, setAllBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Date state initialized to Argentina local date (YYYY-MM-DD)
  const [filterDate, setFilterDate] = useState<string>(() => {
    const d = getArgentinaDate();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });

  const [viewMode, setViewMode] = useState<'timeline' | 'semana' | 'buscar'>('timeline');
  const [actionError, setActionError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [copiedExpressLink, setCopiedExpressLink] = useState(false);

  // Modals
  const [showManualBookingModal, setShowManualBookingModal] = useState(false);
  const [manualSlotPreselect, setManualSlotPreselect] = useState<string | null>(null);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [blockModalTab, setBlockModalTab] = useState<'bloquear' | 'gestionar'>('bloquear');

  // Manual booking form state
  const [mbName, setMbName] = useState('');
  const [mbPhone, setMbPhone] = useState('');
  const [mbVehicle, setMbVehicle] = useState('auto');
  const [mbService, setMbService] = useState('Lavado Exterior Artesanal');
  const [mbDate, setMbDate] = useState(filterDate);
  const [mbTime, setMbTime] = useState('07:30');
  const [mbDurationHours, setMbDurationHours] = useState('2');
  const [mbPrice, setMbPrice] = useState('');
  const [mbNotes, setMbNotes] = useState('');
  const [mbModalidad, setMbModalidad] = useState<'taller' | 'domicilio'>('taller');
  const [mbAddress, setMbAddress] = useState('');
  const [isSavingManual, setIsSavingManual] = useState(false);

  // Search tab state
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'pendiente' | 'confirmado' | 'hecho' | 'cancelado' | 'bloqueo'>('todos');

  const showToast = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 3000);
  };

  const copyExpressLink = () => {
    const origin = window.location.origin;
    const url = origin.includes('localhost') || origin.includes('ais-')
      ? `${origin}/turnoexpress`
      : 'https://lyslavados.com/turnoexpress';
    navigator.clipboard.writeText(url);
    setCopiedExpressLink(true);
    showToast('¡Link copiado: ' + (origin.includes('ais-') ? url : 'lyslavados.com/turnoexpress') + '!');
    setTimeout(() => setCopiedExpressLink(false), 2500);
  };

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await firestoreService.getBookings();
      // Ensure all bookings have blockedSlots populated
      const normalized = data.map(b => ({
        ...b,
        blockedSlots: sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio)
      }));
      // Sort bookings chronologically by date and hour safely
      const sorted = normalized.sort((a, b) => {
        const dComp = (a.fecha || '').localeCompare(b.fecha || '');
        if (dComp !== 0) return dComp;
        return (a.hora || '').localeCompare(b.hora || '');
      });
      // If Ariel Gomez's Saturday 2026-11-07 booking is retrieved from cloud, purge it with admin credentials
      const arielSat = sorted.find(b => b.fecha === '2026-11-07' && b.nombre && b.nombre.toLowerCase().includes('ariel'));
      if (arielSat) {
        firestoreService.deleteBooking(arielSat.id, arielSat.fecha, arielSat.hora).catch(() => null);
        setAllBookings(sorted.filter(b => b.id !== arielSat.id));
      } else {
        setAllBookings(sorted);
      }
      // Ensure Thursday 2026-11-12 at 15:00 booking in cloud does not hold 17:00 blocked
      const thu15 = sorted.find(b => b.fecha === '2026-11-12' && b.hora === '15:00');
      if (thu15 && thu15.blockedSlots && thu15.blockedSlots.includes('17:00')) {
        thu15.blockedSlots = ['15:00'];
        firestoreService.updateBooking(thu15.id, { blockedSlots: ['15:00'] }).catch(() => null);
        firestoreService.unblockSlot('2026-11-12', '17:00').catch(() => null);
      }
      if (onRefreshParent) onRefreshParent();
    } catch (err) {
      console.error('Error loading agenda from Firestore:', err);
      setError('Hubo un problema al cargar los turnos de la nube. Mostrando los turnos guardados localmente.');
    } finally {
      setLoading(false);
    }
  }, [onRefreshParent]);

  useEffect(() => {
    loadBookings();

    // Auto-refresh every 25s only when document is visible to prevent GitHub / network rate limits
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadBookings();
      }
    }, 25000);

    let lastFocusTime = Date.now();
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusTime > 15000) {
        lastFocusTime = now;
        loadBookings();
      }
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('lys_booking_updated', loadBookings);
    window.addEventListener('storage', loadBookings);

    // Listen for auth state changes (e.g. Google login completes or initializes from indexedDB)
    const unsubscribe = auth.onAuthStateChanged((user) => {
      if (user) {
        loadBookings();
      }
    });

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('lys_booking_updated', loadBookings);
      window.removeEventListener('storage', loadBookings);
      unsubscribe();
    };
  }, [loadBookings]);

  // Compute week range (Monday to Sunday) based on filterDate
  const weekDays = useMemo(() => {
    if (!filterDate) return [];
    const parts = filterDate.split('-').map(Number);
    if (parts.length !== 3) return [];
    const curr = new Date(parts[0], parts[1] - 1, parts[2]);
    const dayOfWeek = curr.getDay(); // 0 is Sunday, 1 is Monday...
    const distanceToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(curr);
    monday.setDate(curr.getDate() + distanceToMonday);

    const days = [];
    const dayLabels = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
    const shortLabels = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB', 'DOM'];

    const todayArgentina = getArgentinaDate();
    const tYear = todayArgentina.getFullYear();
    const tMonth = String(todayArgentina.getMonth() + 1).padStart(2, '0');
    const tDay = String(todayArgentina.getDate()).padStart(2, '0');
    const todayIso = `${tYear}-${tMonth}-${tDay}`;

    for (let i = 0; i < 7; i++) {
      const dayDate = new Date(monday);
      dayDate.setDate(monday.getDate() + i);
      const isoYear = dayDate.getFullYear();
      const isoMonth = String(dayDate.getMonth() + 1).padStart(2, '0');
      const isoDay = String(dayDate.getDate()).padStart(2, '0');
      const isoStr = `${isoYear}-${isoMonth}-${isoDay}`;

      days.push({
        date: dayDate,
        dateStr: isoStr,
        dayName: dayLabels[i],
        shortName: shortLabels[i],
        dayNumber: dayDate.getDate(),
        monthShort: dayDate.toLocaleDateString('es-AR', { month: 'short' }),
        isSunday: i === 6,
        isToday: isoStr === todayIso
      });
    }
    return days;
  }, [filterDate]);

  const shiftDay = (days: number) => {
    const parts = filterDate.split('-').map(Number);
    const curr = new Date(parts[0], parts[1] - 1, parts[2]);
    curr.setDate(curr.getDate() + days);
    const isoYear = curr.getFullYear();
    const isoMonth = String(curr.getMonth() + 1).padStart(2, '0');
    const isoDay = String(curr.getDate()).padStart(2, '0');
    setFilterDate(`${isoYear}-${isoMonth}-${isoDay}`);
  };

  const setDateToToday = () => {
    const d = getArgentinaDate();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    setFilterDate(`${y}-${m}-${day}`);
  };

  const setDateToTomorrow = () => {
    const d = getArgentinaDate();
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    setFilterDate(`${y}-${m}-${day}`);
  };

  const setDateToNextMonday = () => {
    const d = getArgentinaDate();
    const dayOfWeek = d.getDay(); // 0 is Sunday, 5 is Friday
    const daysUntilMonday = dayOfWeek === 1 ? 7 : ((8 - dayOfWeek) % 7 || 7);
    d.setDate(d.getDate() + daysUntilMonday);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    setFilterDate(`${y}-${m}-${day}`);
  };

  const shiftWeek = (weeks: number) => {
    shiftDay(weeks * 7);
  };

  const getPossibleTimesForDate = (dateStr: string) => {
    if (!dateStr) return [];
    const parts = dateStr.split('-');
    if (parts.length !== 3) return [];
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const d = new Date(year, month, day);
    const dayOfWeek = d.getDay();
    if (dayOfWeek === 0) {
      return []; // Domingo cerrado
    }
    if (dayOfWeek === 1) {
      return ['11:30', '17:00', '19:00']; // Lunes desde mediodía
    }
    return ['07:30', '09:30', '11:30', '17:00', '19:00']; // Martes a Sábado unificados
  };

  const possibleTimes = useMemo(() => getPossibleTimesForDate(filterDate), [filterDate]);

  // Bookings of current day
  const dayBookings = useMemo(() => {
    return allBookings.filter(b => b.fecha === filterDate);
  }, [allBookings, filterDate]);

  const activeDayBookings = useMemo(() => {
    return dayBookings.filter(b => b.estado !== 'cancelado');
  }, [dayBookings]);

  // Include any active booking registered with a legacy hour (e.g. 08:00, 12:00, 15:00) so it never disappears from the daily view
  const displayedTimes = useMemo(() => {
    const merged = new Set<string>(possibleTimes);
    activeDayBookings.forEach(b => {
      if (b.hora) merged.add(b.hora);
    });
    return Array.from(merged).sort((a, b) => a.localeCompare(b));
  }, [possibleTimes, activeDayBookings]);

  const blockedBookingsForDay = useMemo(() => {
    return activeDayBookings.filter(b => b.tipo === 'BLOQUEO' || b.nombre?.includes('BLOQUEADO') || b.servicio?.includes('BLOQUEO'));
  }, [activeDayBookings]);

  const hasDayBlocks = blockedBookingsForDay.length > 0;

  const allBlockedDates = useMemo(() => {
    const map = new Map<string, { date: string; count: number; hours: string[]; bookings: Booking[] }>();
    allBookings.forEach(b => {
      if (b.tipo === 'BLOQUEO' || b.nombre?.includes('BLOQUEADO') || b.servicio?.includes('BLOQUEO')) {
        const existing = map.get(b.fecha) || { date: b.fecha, count: 0, hours: [], bookings: [] };
        const slots = b.blockedSlots && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
        slots.forEach(h => {
          if (!existing.hours.includes(h)) existing.hours.push(h);
        });
        existing.count = existing.hours.length;
        existing.bookings.push(b);
        map.set(b.fecha, existing);
      }
    });
    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [allBookings]);

  // Upcoming real client bookings (today and future dates)
  const upcomingRealBookings = useMemo(() => {
    const today = getArgentinaDate();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    const todayStr = `${y}-${m}-${day}`;

    return allBookings
      .filter(b => b.fecha >= todayStr && b.estado !== 'cancelado' && !b.nombre.includes('BLOQUEADO') && b.tipo !== 'BLOQUEO')
      .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.hora.localeCompare(b.hora));
  }, [allBookings]);

  const nextMondayIso = useMemo(() => {
    const d = getArgentinaDate();
    const dayOfWeek = d.getDay(); // 0 is Sunday, 5 is Friday
    const daysUntilMonday = dayOfWeek === 1 ? 7 : ((8 - dayOfWeek) % 7 || 7);
    d.setDate(d.getDate() + daysUntilMonday);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }, []);

  const nextMondayBookings = useMemo(() => {
    return allBookings.filter(b => b.fecha === nextMondayIso && b.estado !== 'cancelado' && !b.nombre.includes('BLOQUEADO') && b.tipo !== 'BLOQUEO');
  }, [allBookings, nextMondayIso]);

  // Daily Statistics
  const dayStats = useMemo(() => {
    const total = activeDayBookings.length;
    const realBookings = activeDayBookings.filter(b => !b.nombre.includes('BLOQUEADO'));
    const blocks = activeDayBookings.filter(b => b.nombre.includes('BLOQUEADO'));
    const pending = realBookings.filter(b => b.estado === 'pendiente').length;
    const confirmed = realBookings.filter(b => b.estado === 'confirmado').length;
    const done = realBookings.filter(b => b.estado === 'hecho').length;

    // Calculate occupied hours
    const occupiedHoursSet = new Set<string>();
    activeDayBookings.forEach(b => {
      const slots = sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio);
      slots.forEach(s => occupiedHoursSet.add(s));
    });

    // Estimate daily revenue (extract $ amount from service description if present)
    let estimatedRevenue = 0;
    realBookings.forEach(b => {
      const match = b.servicio.match(/\$\s?([0-9.]+)/);
      if (match && match[1]) {
        const num = parseFloat(match[1].replace(/\./g, ''));
        if (!isNaN(num)) estimatedRevenue += num;
      }
    });

    const totalPossibleSlots = possibleTimes.length;
    const occupancyRate = totalPossibleSlots > 0 
      ? Math.round((occupiedHoursSet.size / totalPossibleSlots) * 100) 
      : 0;

    return {
      totalReal: realBookings.length,
      totalBlocks: blocks.length,
      pending,
      confirmed,
      done,
      occupiedHoursCount: occupiedHoursSet.size,
      totalPossibleSlots,
      occupancyRate,
      estimatedRevenue
    };
  }, [activeDayBookings, possibleTimes]);

  const isManualBlockBooking = useCallback((b: Partial<Booking> | null | undefined): boolean => {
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
  }, []);

  // Helper to map slot to what's happening at that hour
  const getSlotDetails = useCallback((slotTime: string) => {
    // 1. Is this the start hour of a booking? (Prefer real client booking if both share a slot)
    const matchingAtStart = activeDayBookings.filter(b => b.hora === slotTime);
    const primaryBooking =
      matchingAtStart.find(b => !isManualBlockBooking(b)) || matchingAtStart[0];
    if (primaryBooking) {
      const isManualBlock = isManualBlockBooking(primaryBooking);
      const durationMins = calculateDurationFromServiceName(primaryBooking.servicio);
      const blocked = sanitizeBlockedSlots(primaryBooking.fecha, primaryBooking.hora, primaryBooking.blockedSlots, primaryBooking.servicio);
      
      return {
        type: isManualBlock ? 'block' : 'primary_booking',
        booking: primaryBooking,
        durationMins,
        blockedSlots: blocked,
        isFirstSlot: true
      };
    }

    // 2. Is this slot covered as an ongoing hour of a previous booking?
    const matchingOngoing = activeDayBookings.filter(b => {
      const slots = sanitizeBlockedSlots(b.fecha, b.hora, b.blockedSlots, b.servicio);
      return slots.includes(slotTime);
    });
    const parentBooking =
      matchingOngoing.find(b => !isManualBlockBooking(b)) || matchingOngoing[0];

    if (parentBooking) {
      const isManualBlock = isManualBlockBooking(parentBooking);
      const durationMins = calculateDurationFromServiceName(parentBooking.servicio);
      const blocked = sanitizeBlockedSlots(parentBooking.fecha, parentBooking.hora, parentBooking.blockedSlots, parentBooking.servicio);
      
      return {
        type: isManualBlock ? 'block_ongoing' : 'ongoing_booking',
        booking: parentBooking,
        durationMins,
        blockedSlots: blocked,
        isFirstSlot: false
      };
    }

    // 3. Slot is free
    return {
      type: 'free',
      booking: null,
      durationMins: 0,
      blockedSlots: [],
      isFirstSlot: false
    };
  }, [activeDayBookings, isManualBlockBooking]);

  // Status updates
  const handleUpdateStatus = async (id: string, newStatus: Booking['estado']) => {
    const booking = allBookings.find(b => b.id === id);
    if (!booking) return;

    setLoading(true);
    setActionError(null);
    try {
      await firestoreService.updateBookingStatus(id, booking, newStatus);
      clearCache();
      await loadBookings();
      showToast(`Turno actualizado a "${newStatus.toUpperCase()}"`);
    } catch (e) {
      setActionError('Error al actualizar el estado en Firestore.');
    } finally {
      setLoading(false);
    }
  };

  // Block single slot or custom range
  const handleBlockSlot = async (time: string, durationHours = 1) => {
    setLoading(true);
    setActionError(null);
    try {
      const durationMins = durationHours * 60;
      const blocked = calculateBlockedSlotsForStart(time, durationMins, filterDate);
      const blockId = `block_${Date.now()}_${time.replace(':', '')}`;
      
      const blockBooking: Booking = {
        id: blockId,
        fecha: filterDate,
        hora: time,
        nombre: 'TURNO BLOQUEADO',
        telefono: '00000000',
        tipo: 'BLOQUEO',
        servicio: durationHours > 1 ? `BLOQUEO (${durationHours} hs)` : 'BLOQUEO MANUAL',
        direccion: 'ADMIN',
        estado: 'confirmado',
        blockedSlots: blocked
      };

      await firestoreService.createBooking(blockBooking, true);
      clearCache();
      await loadBookings();
      showToast(`Horario ${time}hs bloqueado exitosamente`);
    } catch (e) {
      setActionError('Error de Firestore al intentar bloquear el horario.');
    } finally {
      setLoading(false);
    }
  };

  // Block full day
  const handleBlockFullDay = async () => {
    if (possibleTimes.length === 0) return;
    setLoading(true);
    setActionError(null);
    try {
      const firstHour = possibleTimes[0];
      const blockId = `block_fullday_${Date.now()}`;
      
      const blockBooking: Booking = {
        id: blockId,
        fecha: filterDate,
        hora: firstHour,
        nombre: 'DÍA COMPLETO BLOQUEADO',
        telefono: '00000000',
        tipo: 'BLOQUEO',
        servicio: 'BLOQUEO DÍA COMPLETO',
        direccion: 'ADMIN',
        estado: 'confirmado',
        blockedSlots: [...possibleTimes]
      };

      await firestoreService.createBooking(blockBooking, true);
      clearCache();
      await loadBookings();
      setShowBlockModal(false);
      showToast('Día completo bloqueado con éxito');
    } catch (e) {
      setActionError('Error de Firestore al bloquear el día.');
    } finally {
      setLoading(false);
    }
  };

  // Delete booking or unlock
  const handleDeleteBooking = async (book: Booking) => {
    setLoading(true);
    setActionError(null);
    setDeleteConfirmId(null);
    // Optimistic UI update: remove immediately so user sees it disappear without lag
    setAllBookings(prev => prev.filter(b => b.id !== book.id));
    try {
      await firestoreService.deleteBooking(book.id, book.fecha, book.hora);
      clearCache();
      await loadBookings();
      showToast(book.nombre.includes('BLOQUEADO') ? 'Horario desbloqueado' : 'Turno eliminado');
    } catch (e: any) {
      console.error('Error deleting booking:', e);
      setActionError('Error al eliminar el turno: ' + (e?.message || 'Error de conexión'));
      await loadBookings();
    } finally {
      setLoading(false);
    }
  };

  const handleUnblockDay = async (fecha: string) => {
    setLoading(true);
    setActionError(null);
    setAllBookings(prev => prev.filter(b => !(b.fecha === fecha && isManualBlockBooking(b))));
    try {
      await firestoreService.unblockDay(fecha);
      clearCache();
      await loadBookings();
      showToast(`¡Día ${fecha} desbloqueado exitosamente! Horarios liberados para reservas.`);
    } catch (e: any) {
      setActionError('Error al desbloquear el día: ' + (e?.message || 'Error de conexión'));
    } finally {
      setLoading(false);
    }
  };

  const handleUnblockSlot = async (fecha: string, hora: string) => {
    setLoading(true);
    setActionError(null);
    setAllBookings(prev =>
      prev.flatMap(b => {
        if (b.fecha !== fecha || !isManualBlockBooking(b)) return [b];
        const slots = b.blockedSlots && b.blockedSlots.length > 0 ? b.blockedSlots : [b.hora];
        if (b.hora !== hora && !slots.includes(hora)) return [b];
        const remaining = slots.filter(h => h !== hora);
        if (remaining.length === 0) return [];
        return [{ ...b, hora: remaining[0], blockedSlots: remaining }];
      })
    );
    try {
      await firestoreService.unblockSlot(fecha, hora);
      clearCache();
      await loadBookings();
      showToast(`Horario ${hora}hs desbloqueado exitosamente.`);
    } catch (e: any) {
      setActionError('Error al desbloquear el horario: ' + (e?.message || 'Error de conexión'));
    } finally {
      setLoading(false);
    }
  };

  // Create manual booking
  const handleCreateManualBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mbName.trim() || !mbDate || !mbTime) {
      setActionError('Por favor completa el nombre del cliente, fecha y hora.');
      return;
    }

    setIsSavingManual(true);
    setActionError(null);

    try {
      const domCfg = await firestoreService.getDomicilioConfig().catch(() => null);
      const bufferMins =
        mbModalidad === 'domicilio' && typeof domCfg?.bufferMinutes === 'number'
          ? Math.max(0, domCfg.bufferMinutes)
          : 0;
      const viatico =
        mbModalidad === 'domicilio' && typeof domCfg?.extraPrice === 'number'
          ? Math.max(0, domCfg.extraPrice)
          : 0;
      const durationMins = parseFloat(mbDurationHours) * 60;
      const blocked = calculateBlockedSlotsForStart(mbTime, durationMins, mbDate, bufferMins);
      const vehicleObj = dbVehicles.find(v => v.id === mbVehicle) || VEHICLES.find(v => v.id === mbVehicle);
      const vehicleName = vehicleObj?.name || 'Auto';
      
      const bookingId = `manual_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const parsedPrice = mbPrice ? Math.max(0, Math.round(Number(mbPrice))) : undefined;
      const priceText = parsedPrice ? ` – $${parsedPrice.toLocaleString('es-AR')}` : '';

      const newBooking: Booking = {
        id: bookingId,
        fecha: mbDate,
        hora: mbTime,
        nombre: mbName.trim(),
        telefono: mbPhone.trim() || 'No informado',
        tipo: vehicleName,
        servicio: `${mbService}${priceText}`,
        direccion: mbModalidad === 'domicilio'
          ? (mbAddress.trim() ? `${mbAddress.trim()}, Cipolletti` : 'Domicilio en Cipolletti')
          : (mbNotes ? `Venezuela 1659 (${mbNotes})` : 'Venezuela 1659, Cipolletti'),
        estado: 'confirmado',
        blockedSlots: blocked,
        modalidad: mbModalidad,
        recargoDomicilio: viatico,
        ...(typeof parsedPrice === 'number' ? { precioTotal: parsedPrice } : {}),
      };

      await firestoreService.createBooking(newBooking, false);
      clearCache();
      await loadBookings();
      
      setShowManualBookingModal(false);
      setMbName('');
      setMbPhone('');
      setMbNotes('');
      setMbAddress('');
      setMbModalidad('taller');
      setMbPrice('');
      showToast('¡Turno manual registrado y sincronizado en Firestore!');
    } catch (e: any) {
      setActionError('Error al crear el turno: ' + (e?.message || 'Error de conexión'));
    } finally {
      setIsSavingManual(false);
    }
  };

  const getStatusBadge = (status: string, isBlocked: boolean) => {
    if (isBlocked) {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-zinc-800 text-zinc-300 border border-zinc-700">
          <Lock className="w-3 h-3 text-zinc-400" />
          <span>Bloqueado</span>
        </span>
      );
    }

    switch (status?.toLowerCase()) {
      case 'confirmado':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-400 border border-blue-500/30">
            <Check className="w-3 h-3 text-blue-400" />
            <span>Confirmado</span>
          </span>
        );
      case 'hecho':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
            <span>Finalizado</span>
          </span>
        );
      case 'cancelado':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-400 border border-rose-500/30">
            <X className="w-3 h-3 text-rose-400" />
            <span>Cancelado</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/30">
            <Clock className="w-3 h-3 text-amber-400" />
            <span>Pendiente</span>
          </span>
        );
    }
  };

  // Filtered bookings for the search tab
  const filteredSearchBookings = useMemo(() => {
    return allBookings.filter(b => {
      const matchesQuery = 
        !searchQuery.trim() ||
        b.nombre.toLowerCase().includes(searchQuery.toLowerCase()) ||
        b.telefono.includes(searchQuery) ||
        b.servicio.toLowerCase().includes(searchQuery.toLowerCase()) ||
        b.tipo.toLowerCase().includes(searchQuery.toLowerCase()) ||
        b.fecha.includes(searchQuery);

      if (!matchesQuery) return false;

      if (statusFilter === 'todos') return true;
      if (statusFilter === 'bloqueo') return b.nombre.includes('BLOQUEADO');
      return b.estado === statusFilter && !b.nombre.includes('BLOQUEADO');
    }).sort((a, b) => {
      const dateCmp = b.fecha.localeCompare(a.fecha);
      if (dateCmp !== 0) return dateCmp;
      return a.hora.localeCompare(b.hora);
    });
  }, [allBookings, searchQuery, statusFilter]);

  // Formatted date string for header
  const formattedDayTitle = useMemo(() => {
    if (!filterDate) return '';
    const parts = filterDate.split('-').map(Number);
    if (parts.length !== 3) return filterDate;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    const options: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
    const str = d.toLocaleDateString('es-AR', options);
    return str.charAt(0).toUpperCase() + str.slice(1);
  }, [filterDate]);

  const isSundaySelected = useMemo(() => {
    if (!filterDate) return false;
    const parts = filterDate.split('-').map(Number);
    if (parts.length !== 3) return false;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.getDay() === 0;
  }, [filterDate]);

  return (
    <div className="space-y-6 animate-fade-in font-sans pb-16">
      
      {/* Toast Notification */}
      <AnimatePresence>
        {successToast && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="fixed top-6 right-6 z-50 bg-emerald-500 text-slate-950 font-bold px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-2 text-xs uppercase tracking-wider"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{successToast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Agenda Header */}
      <div className="bg-zinc-900 border border-white/10 rounded-3xl p-5 md:p-7 shadow-2xl space-y-6">
        
        {/* Top Title & Quick Actions */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/5 pb-5">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center">
              <Calendar className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-xl md:text-2xl font-display font-black italic text-white tracking-tight">
                  AGENDA & CONTROL DE TURNOS
                </h2>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-400 text-[10px] font-black tracking-wider uppercase border border-emerald-500/30">
                  En Vivo
                </span>
              </div>
              <p className="text-zinc-400 text-xs mt-0.5">
                Bloqueo automático de módulos continuos y sincronización directa con Firestore
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button 
              onClick={() => {
                setMbDate(filterDate);
                setMbTime('07:30');
                setShowManualBookingModal(true);
              }}
              className="flex items-center gap-2 px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-lg shadow-emerald-500/20 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo Turno Manual</span>
            </button>

            <button 
              onClick={() => {
                setBlockModalTab('gestionar');
                setShowBlockModal(true);
              }}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 border rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                allBlockedDates.length > 0 
                  ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border-amber-500/40 shadow-sm shadow-amber-500/10'
                  : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-white/10'
              }`}
              title="Ver y eliminar días u horarios bloqueados"
            >
              <Unlock className="w-3.5 h-3.5 text-amber-400" />
              <span>Gestor Bloqueos ({allBlockedDates.length})</span>
            </button>

            <button 
              onClick={() => {
                setBlockModalTab('bloquear');
                setShowBlockModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2.5 bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-300 hover:text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
              title="Bloquear un horario o el día completo"
            >
              <Lock className="w-3.5 h-3.5 text-amber-400" />
              <span>Bloquear Fecha</span>
            </button>

            <button 
              onClick={copyExpressLink}
              className="flex items-center gap-1.5 px-3.5 py-2.5 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
              title="Copiar enlace de Turno Express para WhatsApp"
            >
              <Zap className="w-3.5 h-3.5 fill-emerald-400" />
              <span>{copiedExpressLink ? '¡Link Copiado!' : 'Link Express'}</span>
            </button>

            <button 
              onClick={loadBookings}
              className="flex items-center gap-1.5 px-3.5 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
              title="Recargar y sincronizar turnos con la base de datos"
            >
              <RotateCcw className={`w-3.5 h-3.5 text-emerald-400 ${loading ? 'animate-spin' : ''}`} />
              <span>Sincronizar</span>
            </button>

            {!currentUser && onLoginGoogle ? (
              <button 
                onClick={onLoginGoogle}
                className="flex items-center gap-1.5 px-3.5 py-2.5 bg-gradient-to-r from-red-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white rounded-xl text-xs font-black uppercase tracking-wider shadow-lg shadow-red-500/20 transition-all cursor-pointer"
                title="Conectar Google Admin para sincronizar todos los datos de clientes en la nube"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Conectar Google Admin</span>
              </button>
            ) : currentUser ? (
              <div className="flex items-center gap-1.5 px-3 py-2 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-xl text-xs font-black uppercase tracking-wider">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Nube Conectada</span>
              </div>
            ) : null}
          </div>
        </div>

        {/* Informative notice if not connected to Google Admin */}
        {!currentUser && (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs">
            <div className="flex items-center gap-2 text-amber-300">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-400" />
              <span>
                <strong>Agenda Sincronizada:</strong> Mostrando los turnos reservados en la web y bloqueos de horarios del taller. Conectá Google Admin (leandro.saralegui@gmail.com) para sincronizar nombres y teléfonos completos desde Firestore en la nube.
              </span>
            </div>
            {onLoginGoogle && (
              <button
                onClick={onLoginGoogle}
                className="shrink-0 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-[10px] uppercase tracking-wider transition-all cursor-pointer shadow-sm"
              >
                Conectar Google
              </button>
            )}
          </div>
        )}

        {/* Firestore error banner */}
        {error && (
          <div className="flex items-center justify-between gap-3 p-3.5 bg-zinc-800/80 border border-white/10 rounded-2xl text-xs text-zinc-300">
            <div className="flex items-center gap-2 text-zinc-300">
              <AlertCircle className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              onClick={loadBookings}
              className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white font-bold rounded-xl text-[11px] transition-all cursor-pointer"
            >
              Reintentar
            </button>
          </div>
        )}

        {/* View Mode Navigation Pills */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex p-1 bg-slate-950 rounded-2xl border border-white/10 w-full sm:w-auto">
            <button 
              onClick={() => setViewMode('timeline')}
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                viewMode === 'timeline' 
                  ? 'bg-emerald-500 text-slate-950 font-black shadow-md' 
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Clock className="w-4 h-4" />
              <span>Timeline Diario</span>
            </button>
            <button 
              onClick={() => setViewMode('semana')}
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                viewMode === 'semana' 
                  ? 'bg-emerald-500 text-slate-950 font-black shadow-md' 
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <CalendarDays className="w-4 h-4" />
              <span>Semana Completa</span>
            </button>
            <button 
              onClick={() => setViewMode('buscar')}
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                viewMode === 'buscar' 
                  ? 'bg-emerald-500 text-slate-950 font-black shadow-md' 
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Search className="w-4 h-4" />
              <span>Buscador ({allBookings.length})</span>
            </button>
          </div>

          {/* Date Selector & Day Stepper */}
          {viewMode !== 'buscar' && (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
              <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-2xl border border-white/10">
                <button 
                  onClick={() => shiftDay(-1)}
                  className="p-2 hover:bg-white/10 rounded-xl text-zinc-300 transition-colors cursor-pointer"
                  title="Día Anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button 
                  onClick={setDateToToday}
                  className={`px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all cursor-pointer ${
                    filterDate === `${getArgentinaDate().getFullYear()}-${String(getArgentinaDate().getMonth() + 1).padStart(2, '0')}-${String(getArgentinaDate().getDate()).padStart(2, '0')}`
                      ? 'bg-emerald-500 text-slate-950 font-black shadow-md'
                      : 'text-emerald-400 hover:bg-emerald-500/10'
                  }`}
                >
                  Hoy
                </button>
                <button 
                  onClick={setDateToTomorrow}
                  className="px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-zinc-400 hover:text-white hover:bg-white/10 rounded-xl transition-colors cursor-pointer"
                >
                  Mañana
                </button>
                <button 
                  onClick={setDateToNextMonday}
                  className={`px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all cursor-pointer flex items-center gap-1.5 ${
                    filterDate === nextMondayIso
                      ? 'bg-amber-400 text-slate-950 font-black shadow-md'
                      : 'text-amber-400 hover:bg-amber-500/10 border border-amber-500/30'
                  }`}
                  title={`Ir al próximo Lunes (${nextMondayIso})`}
                >
                  <span>Lunes 19</span>
                  {nextMondayBookings.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-[9px]">
                      {nextMondayBookings.length}
                    </span>
                  )}
                </button>
                <button 
                  onClick={() => shiftDay(1)}
                  className="p-2 hover:bg-white/10 rounded-xl text-zinc-300 transition-colors cursor-pointer"
                  title="Día Siguiente"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <input 
                type="date" 
                value={filterDate} 
                onChange={(e) => setFilterDate(e.target.value)}
                className="bg-slate-950 border border-white/10 rounded-2xl px-3.5 py-2 text-xs text-white font-medium outline-none focus:border-emerald-500 transition-colors cursor-pointer"
              />
            </div>
          )}
        </div>

        {/* Date Title Banner & Daily Stats Bar */}
        {viewMode !== 'buscar' && (
          <div className="pt-2">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 rounded-2xl bg-slate-950/80 border border-white/5">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">
                  Día Seleccionado
                </span>
                <h3 className="text-lg md:text-xl font-display font-black italic text-white">
                  {formattedDayTitle}
                </h3>
              </div>

              {/* Day KPIs */}
              <div className="flex flex-wrap items-center gap-3 md:gap-6">
                <div className="flex items-center gap-2">
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                  <div>
                    <div className="text-[10px] uppercase font-bold text-zinc-500">Turnos</div>
                    <div className="text-sm font-black text-white">{dayStats.totalReal} agendados</div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="w-2.5 h-2.5 rounded-full bg-blue-400" />
                  <div>
                    <div className="text-[10px] uppercase font-bold text-zinc-500">Taller Ocupado</div>
                    <div className="text-sm font-black text-white">
                      {dayStats.occupiedHoursCount} / {dayStats.totalPossibleSlots} hs ({dayStats.occupancyRate}%)
                    </div>
                  </div>
                </div>

                {dayStats.estimatedRevenue > 0 && (
                  <div className="flex items-center gap-2 bg-emerald-500/10 px-3 py-1.5 rounded-xl border border-emerald-500/20">
                    <DollarSign className="w-4 h-4 text-emerald-400" />
                    <div>
                      <div className="text-[9px] uppercase font-black tracking-wider text-emerald-400">Est. Ingresos</div>
                      <div className="text-xs font-black text-emerald-300">
                        ${dayStats.estimatedRevenue.toLocaleString('es-AR')}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Error Banner */}
      <AnimatePresence>
        {actionError && (
          <motion.div 
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="p-4 bg-red-500/10 border border-red-500/20 rounded-2xl flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3 text-red-400">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <span className="text-xs font-bold">{actionError}</span>
            </div>
            <button onClick={() => setActionError(null)} className="p-1 hover:bg-white/5 rounded-full text-zinc-400 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Barra Rápida Permanente de Próximos Turnos Agendados de Clientes */}
      {upcomingRealBookings.length > 0 && (
        <div className="bg-slate-950/95 border border-emerald-500/30 rounded-2xl p-3.5 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shadow-xl">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-3 h-3 rounded-full bg-emerald-400 animate-pulse ring-4 ring-emerald-500/20" />
            <div>
              <div className="text-xs font-black uppercase tracking-wider text-emerald-400 flex items-center gap-2">
                <span>Próximos Turnos de Clientes ({upcomingRealBookings.length})</span>
                <span className="text-[10px] font-normal text-zinc-400 lowercase">(clic para ver el turno en la agenda)</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {upcomingRealBookings.slice(0, 8).map((b) => {
              const parts = b.fecha.split('-').map(Number);
              const dt = new Date(parts[0], parts[1] - 1, parts[2]);
              const dayLabel = dt.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' });
              const isSelected = b.fecha === filterDate;
              return (
                <button
                  key={b.id}
                  onClick={() => setFilterDate(b.fecha)}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
                    isSelected
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-black shadow-md ring-2 ring-emerald-400/30 scale-105'
                      : 'bg-zinc-900/90 hover:bg-zinc-800 text-zinc-200 border-white/10 hover:border-emerald-500/40'
                  }`}
                  title={`Ver turno de ${b.nombre} el ${b.fecha} a las ${b.hora}hs`}
                >
                  <span className="capitalize">{dayLabel}</span>
                  <span className={`font-black ${isSelected ? 'text-slate-950' : 'text-emerald-400'}`}>{b.hora}hs</span>
                  <span className="text-[11px] opacity-80 max-w-[120px] truncate">({b.nombre})</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 1. TIMELINE DIARIO INTERACTIVO (HORA POR HORA)                 */}
      {/* ------------------------------------------------------------- */}
      {viewMode === 'timeline' && (
        <div className="space-y-4">

          {/* Mini Strip Semanal con Navegación Rápida y Contador de Turnos de Clientes */}
          <div className="bg-slate-950/80 border border-white/5 rounded-2xl p-2.5 space-y-2">
            <div className="flex items-center justify-between px-1 text-[10px] font-black uppercase tracking-wider text-zinc-400">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => shiftWeek(-1)}
                  className="flex items-center gap-1 px-2 py-1 bg-zinc-900 hover:bg-zinc-800 rounded-lg text-zinc-300 hover:text-white border border-white/5 transition-all cursor-pointer"
                  title="Semana Anterior"
                >
                  <ChevronLeft className="w-3 h-3" />
                  <span>Sem. Ant.</span>
                </button>
                <span className="text-zinc-200 font-bold hidden sm:inline px-1">
                  Semana {weekDays[0]?.dayNumber} {weekDays[0]?.monthShort} - {weekDays[6]?.dayNumber} {weekDays[6]?.monthShort}
                </span>
                <button
                  onClick={() => shiftWeek(1)}
                  className="flex items-center gap-1 px-2 py-1 bg-zinc-900 hover:bg-zinc-800 rounded-lg text-zinc-300 hover:text-white border border-white/5 transition-all cursor-pointer"
                  title="Semana Siguiente"
                >
                  <span>Sem. Sig.</span>
                  <ChevronRight className="w-3 h-3" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={setDateToToday}
                  className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-300 transition-colors cursor-pointer"
                >
                  Esta Semana
                </button>
                <button
                  onClick={setDateToNextMonday}
                  className="px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 text-[10px] font-bold transition-colors cursor-pointer"
                >
                  Próx. Semana
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {weekDays.map((day) => {
                const dayActive = allBookings.filter(b => b.fecha === day.dateStr && b.estado !== 'cancelado');
                const realTurns = dayActive.filter(b => !b.nombre.includes('BLOQUEADO'));
                const isBlocked = dayActive.some(b => b.nombre.includes('BLOQUEADO') || b.tipo === 'BLOQUEO');
                const isSelected = day.dateStr === filterDate;
                return (
                  <button
                    key={day.dateStr}
                    onClick={() => setFilterDate(day.dateStr)}
                    className={`flex flex-col items-center justify-center py-2 px-1 rounded-xl text-center transition-all cursor-pointer border ${
                      isSelected
                        ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-black shadow-lg shadow-emerald-500/20'
                        : 'bg-zinc-900/60 hover:bg-zinc-800 text-zinc-300 border-white/5'
                    }`}
                  >
                    <span className={`text-[10px] font-black uppercase tracking-wider ${isSelected ? 'text-slate-950' : 'text-zinc-400'}`}>
                      {day.shortName}
                    </span>
                    <span className="text-sm font-black my-0.5">
                      {day.dayNumber}
                    </span>
                    {realTurns.length > 0 ? (
                      <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-full ${
                        isSelected 
                          ? 'bg-slate-950 text-emerald-400' 
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}>
                        {realTurns.length} {realTurns.length === 1 ? 'turno' : 'turnos'}
                      </span>
                    ) : isBlocked ? (
                      <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-full ${
                        isSelected ? 'bg-slate-950 text-amber-300' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                      }`}>
                        🚫 Bloq
                      </span>
                    ) : day.isSunday ? (
                      <span className="text-[9px] text-zinc-400">Cerrado</span>
                    ) : (
                      <span className="text-[9px] text-zinc-400 opacity-60">Libre</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Banner de Día Bloqueado con Desbloqueo Inmediato */}
          {hasDayBlocks && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg shadow-amber-500/5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-black text-amber-300 flex items-center gap-2">
                    <span>⚠️ Este día tiene horarios bloqueados</span>
                    <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full border border-amber-500/30">
                      {blockedBookingsForDay.length} bloqueo(s)
                    </span>
                  </div>
                  <div className="text-xs text-zinc-300 mt-0.5">
                    Fecha: <strong>{filterDate}</strong>. Los clientes no pueden reservar en estos horarios desde la web.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  onClick={() => handleUnblockDay(filterDate)}
                  className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer shadow-md shadow-amber-500/20"
                >
                  <Unlock className="w-4 h-4" />
                  <span>Desbloquear Día Completo</span>
                </button>
              </div>
            </div>
          )}
          
          {isSundaySelected ? (
            <div className="bg-zinc-900 border border-white/10 rounded-3xl p-12 text-center max-w-xl mx-auto shadow-xl">
              <Lock className="w-12 h-12 text-zinc-600 mx-auto mb-3 opacity-60" />
              <h4 className="text-lg font-display font-black italic text-white mb-1">
                Domingo de Descanso
              </h4>
              <p className="text-xs text-zinc-400 mb-6">
                Domingos sin atención. Los clientes no pueden reservar en este día a través de la web.
              </p>
              <button 
                onClick={() => shiftDay(1)}
                className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
              >
                Ver Lunes Siguiente
              </button>
            </div>
          ) : displayedTimes.length === 0 ? (
            <div className="bg-zinc-900 border border-white/10 rounded-3xl p-12 text-center">
              <AlertCircle className="w-10 h-10 text-zinc-600 mx-auto mb-2" />
              <p className="text-zinc-400 text-sm">No hay horarios configurados para esta fecha.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {displayedTimes.map((timeSlot) => {
                const isLegacySlot = !possibleTimes.includes(timeSlot);
                const details = getSlotDetails(timeSlot);

                // A) SLOT LIBRE
                if (details.type === 'free') {
                  return (
                    <div 
                      key={timeSlot}
                      className="bg-zinc-900/60 hover:bg-zinc-900 border border-white/5 hover:border-emerald-500/30 rounded-2xl p-4 md:px-6 transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 group"
                    >
                      <div className="flex items-center gap-4">
                        <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 ring-4 ring-emerald-500/20" />
                        <div>
                          <div className="font-display font-black italic text-lg text-white group-hover:text-emerald-400 transition-colors">
                            {timeSlot} hs
                          </div>
                          <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400/80">
                            Disponible / Libre
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-auto opacity-90 sm:opacity-60 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => {
                            setMbDate(filterDate);
                            setMbTime(timeSlot);
                            setShowManualBookingModal(true);
                          }}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500 text-emerald-400 hover:text-slate-950 border border-emerald-500/20 text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Agendar Turno</span>
                        </button>

                        <button
                          onClick={() => handleBlockSlot(timeSlot, 1)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-white border border-white/5 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
                          title="Bloquear 1 hora"
                        >
                          <Lock className="w-3 h-3 text-amber-400" />
                          <span>Bloquear</span>
                        </button>
                      </div>
                    </div>
                  );
                }

                // B) SLOT DE INICIO DE TURNO PRINCIPAL (O BLOQUEO MANUAL PRINCIPAL)
                if ((details.type === 'primary_booking' || details.type === 'block') && details.booking) {
                  const book = details.booking;
                  const isBlocked = details.type === 'block' || isManualBlockBooking(book);
                  const telClean = (book.telefono || '').replace(/\D/g, '');
                  const isRecurrent = (customerVisits[telClean] || 0) > 1;
                  const blockedSlots = details.blockedSlots;
                  const durationHours = Math.round((details.durationMins / 60) * 10) / 10;
                  const lastSlot = blockedSlots[blockedSlots.length - 1];

                  return (
                    <div 
                      key={timeSlot}
                      className={`rounded-2xl p-5 border transition-all shadow-xl relative overflow-hidden ${
                        isBlocked
                          ? 'bg-zinc-900 border-zinc-700/60'
                          : book.estado === 'hecho'
                            ? 'bg-emerald-950/20 border-emerald-500/30'
                            : book.estado === 'confirmado'
                              ? 'bg-blue-950/20 border-blue-500/30'
                              : 'bg-amber-950/20 border-amber-500/30'
                      }`}
                    >
                      {/* Left color bar */}
                      <div className={`absolute top-0 left-0 bottom-0 w-2 ${
                        isBlocked 
                          ? 'bg-zinc-600' 
                          : book.estado === 'hecho' 
                            ? 'bg-emerald-500' 
                            : book.estado === 'confirmado' 
                              ? 'bg-blue-500' 
                              : 'bg-amber-500'
                      }`} />

                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 pl-2">
                        
                        {/* Booking Info */}
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="font-display font-black italic text-2xl text-white">
                              {timeSlot} hs
                            </div>

                            {getStatusBadge(book.estado, isBlocked)}

                            {isLegacySlot && !isBlocked && (
                              <span className="bg-amber-500/20 text-amber-300 text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md border border-amber-500/40">
                                🕒 Horario anterior
                              </span>
                            )}

                            {isRecurrent && !isBlocked && (
                              <span className="bg-emerald-500/15 text-emerald-400 text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md border border-emerald-500/30">
                                ⭐ Cliente Recurrente
                              </span>
                            )}

                            {/* Duration & Occupied slots pill */}
                            <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-zinc-800 text-zinc-300 border border-white/10 flex items-center gap-1.5">
                              <Clock className="w-3 h-3 text-emerald-400" />
                              <span>
                                {blockedSlots.length > 1 
                                  ? `Duración: ${durationHours} hs (${timeSlot} a ${lastSlot ? `${parseInt(lastSlot.split(':')[0]) + 1}:00` : ''})` 
                                  : 'Duración: 1 hora'}
                              </span>
                            </span>

                            {book.modalidad === 'domicilio' || (book.direccion && !book.direccion.includes('Venezuela 1659') && book.direccion !== 'ADMIN') ? (
                              <span className="px-2.5 py-0.5 rounded-lg bg-purple-500/20 text-purple-300 border border-purple-500/30 text-[10px] font-black uppercase tracking-wider flex items-center gap-1">
                                🏠 Domicilio {book.recargoDomicilio ? `(+$${book.recargoDomicilio.toLocaleString('es-AR')})` : ''}
                              </span>
                            ) : !isBlocked ? (
                              <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-400 border border-white/5 text-[10px] font-bold uppercase tracking-wider">
                                🚗 En Venezuela 1659
                              </span>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                            <div className="flex items-center gap-2 text-white font-bold text-base">
                              {isBlocked ? <Lock className="w-4 h-4 text-zinc-400" /> : <User className="w-4 h-4 text-emerald-400" />}
                              <span>{book.nombre}</span>
                            </div>

                            {!isBlocked && book.telefono !== '00000000' && (
                              <div className="flex items-center gap-1.5 text-zinc-400 text-xs font-semibold">
                                <Phone className="w-3.5 h-3.5 text-emerald-400" />
                                <span>{book.telefono}</span>
                              </div>
                            )}

                            {!isBlocked && (
                              <div className="flex items-center gap-1.5 text-zinc-300 text-xs font-semibold">
                                <Car className="w-3.5 h-3.5 text-emerald-400" />
                                <span>{book.tipo}</span>
                              </div>
                            )}

                            <div className="flex items-center gap-1.5 text-emerald-300 text-xs font-black">
                              <Package className="w-3.5 h-3.5 text-emerald-400" />
                              <span>{book.servicio}</span>
                            </div>
                          </div>

                          {/* Blocked slots visual chain */}
                          {blockedSlots.length > 1 && (
                            <div className="flex items-center gap-1.5 pt-1 text-[11px] text-zinc-400">
                              <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Módulos bloqueados:</span>
                              <div className="flex items-center gap-1">
                                {blockedSlots.map((bs, idx) => (
                                  <span 
                                    key={bs} 
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-black ${
                                      idx === 0 
                                        ? 'bg-emerald-500 text-slate-950 font-black' 
                                        : 'bg-zinc-800 text-zinc-300 border border-white/5'
                                    }`}
                                  >
                                    {bs}hs
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          {book.direccion && book.direccion !== 'ADMIN' && (
                            <p className="text-xs text-zinc-400 italic">
                              📍 {book.direccion}
                            </p>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-2 self-start lg:self-center">
                          
                          {/* WhatsApp button */}
                          {!isBlocked && telClean.length >= 8 && (
                            <a 
                              href={`https://wa.me/${telClean.startsWith('54') ? telClean : `549${telClean}`}?text=Hola%20${encodeURIComponent(book.nombre)},%20te%20escribimos%20de%20LyS%20Lavados%20por%20tu%20turno%20del%20${filterDate}%20a%20las%20${book.hora}hs.`} 
                              target="_blank" 
                              rel="noreferrer"
                              className="flex items-center gap-1.5 px-3 py-2 bg-[#25D366]/15 hover:bg-[#25D366] text-[#25D366] hover:text-slate-950 rounded-xl text-xs font-black uppercase tracking-wider transition-all"
                              title="Abrir chat en WhatsApp"
                            >
                              <Phone className="w-3.5 h-3.5" />
                              <span>WhatsApp</span>
                            </a>
                          )}

                          {/* GPS / Maps button */}
                          {!isBlocked && book.direccion && book.direccion !== 'ADMIN' && (
                            <a 
                              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                                book.direccion.includes('Cipolletti') ? book.direccion : `${book.direccion}, Cipolletti, Río Negro`
                              )}`} 
                              target="_blank" 
                              rel="noreferrer"
                              className="flex items-center gap-1.5 px-3 py-2 bg-purple-500/15 hover:bg-purple-500 text-purple-300 hover:text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all"
                              title="Abrir dirección en Google Maps / Waze"
                            >
                              <MapPin className="w-3.5 h-3.5" />
                              <span>GPS / Maps</span>
                            </a>
                          )}

                          {/* Fast Status Toggles */}
                          {!isBlocked && (
                            <div className="flex items-center gap-1 bg-slate-950/80 p-1 rounded-xl border border-white/5">
                              {book.estado !== 'confirmado' && (
                                <button 
                                  onClick={() => handleUpdateStatus(book.id, 'confirmado')}
                                  className="px-2.5 py-1.5 text-[10px] font-black uppercase tracking-wider text-blue-400 hover:bg-blue-500/20 rounded-lg transition-colors cursor-pointer"
                                  title="Marcar como Confirmado"
                                >
                                  Confirmar
                                </button>
                              )}

                              {book.estado !== 'hecho' && (
                                <button 
                                  onClick={() => handleUpdateStatus(book.id, 'hecho')}
                                  className="px-2.5 py-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-400 hover:bg-emerald-500/20 rounded-lg transition-colors cursor-pointer"
                                  title="Marcar como Finalizado"
                                >
                                  Finalizar
                                </button>
                              )}

                              {book.estado !== 'cancelado' && (
                                <button 
                                  onClick={() => handleUpdateStatus(book.id, 'cancelado')}
                                  className="px-2.5 py-1.5 text-[10px] font-black uppercase tracking-wider text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer"
                                  title="Cancelar turno"
                                >
                                  Cancelar
                                </button>
                              )}
                            </div>
                          )}

                          {/* Delete / Unlock button */}
                          {isBlocked ? (
                            <button 
                              onClick={() => {
                                if (book.nombre.includes('DÍA COMPLETO') || (book.blockedSlots && book.blockedSlots.length >= 8)) {
                                  handleUnblockDay(book.fecha);
                                } else {
                                  handleUnblockSlot(book.fecha, book.hora);
                                }
                              }}
                              className="flex items-center gap-1.5 px-3 py-2 bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/40 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer shadow-sm shadow-amber-500/10"
                              title="Desbloquear este horario o día"
                            >
                              <Unlock className="w-3.5 h-3.5" />
                              <span>{book.nombre.includes('DÍA COMPLETO') ? 'Desbloquear Día' : 'Desbloquear'}</span>
                            </button>
                          ) : deleteConfirmId === book.id ? (
                            <div className="flex items-center gap-1 bg-red-950/60 p-1 rounded-xl border border-red-500/40">
                              <button 
                                onClick={() => handleDeleteBooking(book)}
                                className="px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
                              >
                                ELIMINAR
                              </button>
                              <button 
                                onClick={() => setDeleteConfirmId(null)}
                                className="px-2 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
                              >
                                NO
                              </button>
                            </div>
                          ) : (
                            <button 
                              onClick={() => setDeleteConfirmId(book.id)}
                              className="p-2.5 bg-zinc-800 hover:bg-red-500/20 text-zinc-400 hover:text-red-400 border border-white/5 rounded-xl transition-all cursor-pointer"
                              title="Eliminar Turno"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                // C) SLOT DE CONTINUACIÓN / TRABAJO EN CURSO (Horas 2da o 3ra de un turno)
                if (details.type === 'ongoing_booking' && details.booking) {
                  const parent = details.booking;
                  const isBlocked = parent.nombre.includes('BLOQUEADO');

                  return (
                    <div 
                      key={timeSlot}
                      className="bg-zinc-950 border border-dashed border-emerald-500/30 rounded-2xl p-3.5 md:px-6 flex items-center justify-between gap-4 text-xs"
                    >
                      <div className="flex items-center gap-4">
                        <div className="font-display font-black italic text-base text-zinc-400">
                          {timeSlot} hs
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                          <span className="text-zinc-300 font-bold">
                            ⏳ En curso: <span className="text-white font-black">{parent.nombre}</span> ({parent.tipo} – {parent.servicio})
                          </span>
                        </div>
                      </div>

                      <div className="text-[10px] font-black uppercase tracking-wider text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/20">
                        Inició {parent.hora}hs
                      </div>
                    </div>
                  );
                }

                // D) CONTINUACIÓN DE BLOQUEO MANUAL
                if (details.type === 'block_ongoing') {
                  return (
                    <div 
                      key={timeSlot}
                      className="bg-zinc-950 border border-dashed border-zinc-700 rounded-2xl p-3.5 md:px-6 flex items-center justify-between gap-4 text-xs text-zinc-500"
                    >
                      <div className="flex items-center gap-4">
                        <div className="font-display font-black italic text-base text-zinc-500">
                          {timeSlot} hs
                        </div>
                        <div className="flex items-center gap-2">
                          <Lock className="w-3.5 h-3.5 text-zinc-600" />
                          <span>Bloqueado por rango extendido de horario</span>
                        </div>
                      </div>

                      <button
                        onClick={() => handleUnblockSlot(filterDate, timeSlot)}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-500/10 hover:bg-amber-500 text-amber-400 hover:text-slate-950 border border-amber-500/30 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer"
                        title="Desbloquear esta hora individual"
                      >
                        <Unlock className="w-3 h-3" />
                        <span>Desbloquear Hora</span>
                      </button>
                    </div>
                  );
                }

                return null;
              })}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 2. ESQUEMA SEMANAL (7 DÍAS)                                     */}
      {/* ------------------------------------------------------------- */}
      {viewMode === 'semana' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between px-2">
            <span className="text-xs font-black uppercase tracking-widest text-zinc-400 flex items-center gap-2">
              <CalendarDays className="w-4 h-4 text-emerald-500" />
              Semana del {weekDays[0]?.dayNumber} de {weekDays[0]?.monthShort} al {weekDays[6]?.dayNumber} de {weekDays[6]?.monthShort}
            </span>
            <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
              Haz clic en cualquier día para ingresar al Timeline
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-7 gap-3">
            {weekDays.map((day) => {
              const dayActiveBookings = allBookings.filter(b => b.fecha === day.dateStr && b.estado !== 'cancelado');
              const sortedDayBookings = [...dayActiveBookings].sort((a, b) => a.hora.localeCompare(b.hora));
              const realTurns = sortedDayBookings.filter(b => !b.nombre.includes('BLOQUEADO'));
              const isSelectedDay = day.dateStr === filterDate;

              return (
                <div 
                  key={day.dateStr}
                  onClick={() => {
                    setFilterDate(day.dateStr);
                    setViewMode('timeline');
                  }}
                  className={`bg-zinc-900 border rounded-2xl p-4 flex flex-col justify-between min-h-[300px] transition-all duration-200 cursor-pointer ${
                    day.isToday 
                      ? 'border-emerald-500/60 bg-emerald-950/10 shadow-lg shadow-emerald-500/5' 
                      : isSelectedDay
                        ? 'border-white/40 bg-zinc-850'
                        : 'border-white/5 hover:border-emerald-500/30 hover:bg-zinc-850/60'
                  }`}
                >
                  <div>
                    {/* Header del Día */}
                    <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/5">
                      <div>
                        <span className={`text-[11px] font-black uppercase tracking-wider block ${day.isToday ? 'text-emerald-400' : 'text-zinc-400'}`}>
                          {day.shortName}
                        </span>
                        <span className="font-display font-black text-xl italic text-white">
                          {day.dayNumber} {day.monthShort}
                        </span>
                      </div>

                      {day.isSunday ? (
                        <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded bg-zinc-800 text-zinc-500">
                          CERRADO
                        </span>
                      ) : (
                        <span className={`text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-lg ${
                          realTurns.length > 0 ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-zinc-800 text-zinc-500'
                        }`}>
                          {realTurns.length} {realTurns.length === 1 ? 'turno' : 'turnos'}
                        </span>
                      )}
                    </div>

                    {/* Lista de Turnos del Día */}
                    {day.isSunday ? (
                      <div className="py-10 text-center text-zinc-600">
                        <Lock className="w-6 h-6 mx-auto mb-1 opacity-50" />
                        <p className="text-[10px] font-bold uppercase tracking-widest">Domingo Libre</p>
                      </div>
                    ) : sortedDayBookings.length === 0 ? (
                      <div className="py-10 text-center text-zinc-600">
                        <Clock className="w-6 h-6 mx-auto mb-1 opacity-40" />
                        <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Sin Reservas</p>
                        <p className="text-[9px] text-zinc-600 mt-1">Día 100% disponible</p>
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1 scrollbar-thin">
                        {sortedDayBookings.map((bk) => (
                          <div 
                            key={bk.id}
                            className="bg-slate-950 p-2.5 rounded-xl border border-white/5 text-xs hover:border-emerald-500/30 transition-colors"
                          >
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-display font-black italic text-emerald-400 text-xs">
                                {bk.hora} hs
                              </span>
                              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded ${
                                bk.nombre.includes('BLOQUEADO') ? 'bg-zinc-800 text-zinc-400' : 'bg-blue-500/20 text-blue-400'
                              }`}>
                                {bk.nombre.includes('BLOQUEADO') ? 'BLOQUEO' : (bk.estado || 'CONFIRMADO')}
                              </span>
                            </div>
                            <p className="font-bold text-white truncate text-[11px]">
                              {bk.nombre}
                            </p>
                            <p className="text-[9px] text-zinc-400 truncate">
                              {bk.tipo} – {bk.servicio}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-3 pt-3 border-t border-white/5 flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-emerald-400">
                    <span>Abrir Timeline</span>
                    <ArrowRight className="w-3 h-3" />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 3. BUSCADOR & HISTORIAL DE TURNOS                               */}
      {/* ------------------------------------------------------------- */}
      {viewMode === 'buscar' && (
        <div className="space-y-4">
          
          {/* Search Bar & Filters */}
          <div className="bg-zinc-900 border border-white/10 rounded-3xl p-5 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <div className="relative flex-1 w-full">
                <Search className="w-4 h-4 text-zinc-500 absolute left-4 top-1/2 -translate-y-1/2" />
                <input 
                  type="text" 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar por nombre, teléfono, auto, fecha o servicio..."
                  className="w-full bg-slate-950 border border-white/10 rounded-2xl pl-11 pr-4 py-3 text-sm text-white placeholder-zinc-500 outline-none focus:border-emerald-500 transition-colors"
                />
                {searchQuery && (
                  <button 
                    onClick={() => setSearchQuery('')}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Status Pills */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-zinc-500 mr-2 flex items-center gap-1">
                <Filter className="w-3 h-3" /> Estado:
              </span>
              {(['todos', 'pendiente', 'confirmado', 'hecho', 'cancelado', 'bloqueo'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                    statusFilter === st
                      ? 'bg-emerald-500 text-slate-950 font-black shadow-md'
                      : 'bg-slate-950 text-zinc-400 hover:text-white border border-white/5'
                  }`}
                >
                  {st === 'todos' ? 'Todos' : st === 'bloqueo' ? 'Bloqueos' : st}
                </button>
              ))}
            </div>
          </div>

          {/* Results List */}
          <div className="space-y-3">
            {filteredSearchBookings.length === 0 ? (
              <div className="bg-zinc-900 border border-white/10 rounded-3xl p-12 text-center text-zinc-500">
                <Search className="w-10 h-10 mx-auto mb-2 opacity-40" />
                <p className="text-sm font-bold">No se encontraron turnos que coincidan con la búsqueda.</p>
              </div>
            ) : (
              filteredSearchBookings.map((book) => {
                const isBlocked = book.nombre.includes('BLOQUEADO');
                const telClean = book.telefono.replace(/\D/g, '');

                return (
                  <div 
                    key={book.id}
                    className="bg-zinc-900 border border-white/10 rounded-2xl p-5 hover:border-emerald-500/30 transition-all flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-lg"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-display font-black italic text-lg text-emerald-400">
                          {book.fecha} • {book.hora} hs
                        </span>
                        {getStatusBadge(book.estado, isBlocked)}
                        {book.modalidad === 'domicilio' || (book.direccion && !book.direccion.includes('Venezuela 1659') && book.direccion !== 'ADMIN') ? (
                          <span className="px-2 py-0.5 rounded-md bg-purple-500/20 text-purple-300 border border-purple-500/30 text-[9px] font-black uppercase tracking-wider">
                            🏠 Domicilio
                          </span>
                        ) : !isBlocked ? (
                          <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-400 text-[9px] font-bold uppercase tracking-wider">
                            🚗 Venezuela 1659
                          </span>
                        ) : null}
                        <span className="text-xs font-black text-zinc-300">
                          {book.tipo}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 text-white font-bold text-base">
                        <span>{book.nombre}</span>
                        {book.telefono !== '00000000' && (
                          <span className="text-xs text-zinc-400 font-normal">({book.telefono})</span>
                        )}
                      </div>

                      <p className="text-xs text-zinc-400">
                        {book.servicio}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => {
                          setFilterDate(book.fecha);
                          setViewMode('timeline');
                        }}
                        className="px-3 py-1.5 bg-white/5 hover:bg-emerald-500 hover:text-slate-950 text-zinc-300 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
                      >
                        Ver en Día
                      </button>

                      {!isBlocked && telClean.length >= 8 && (
                        <a 
                          href={`https://wa.me/${telClean.startsWith('54') ? telClean : `549${telClean}`}`}
                          target="_blank"
                          rel="noreferrer"
                          className="p-2 bg-[#25D366]/10 text-[#25D366] hover:bg-[#25D366] hover:text-slate-950 rounded-xl transition-all"
                          title="WhatsApp"
                        >
                          <Phone className="w-4 h-4" />
                        </a>
                      )}

                      {!isBlocked && book.direccion && book.direccion !== 'ADMIN' && (
                        <a 
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                            book.direccion.includes('Cipolletti') ? book.direccion : `${book.direccion}, Cipolletti, Río Negro`
                          )}`} 
                          target="_blank" 
                          rel="noreferrer"
                          className="p-2 bg-purple-500/10 text-purple-400 hover:bg-purple-500 hover:text-white rounded-xl transition-all"
                          title="Abrir en Maps / GPS"
                        >
                          <MapPin className="w-4 h-4" />
                        </a>
                      )}

                      {deleteConfirmId === book.id ? (
                        <div className="flex items-center gap-1 bg-red-950/60 p-1 rounded-xl border border-red-500/40">
                          <button 
                            onClick={() => handleDeleteBooking(book)}
                            className="px-2.5 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
                          >
                            ELIMINAR
                          </button>
                          <button 
                            onClick={() => setDeleteConfirmId(null)}
                            className="px-2 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer"
                          >
                            NO
                          </button>
                        </div>
                      ) : (
                        <button 
                          onClick={() => setDeleteConfirmId(book.id)}
                          className="p-2 bg-zinc-800 hover:bg-red-500/20 text-zinc-400 hover:text-red-400 border border-white/5 rounded-xl transition-all cursor-pointer"
                          title="Eliminar Turno"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL: NUEVO TURNO MANUAL                                      */}
      {/* ------------------------------------------------------------- */}
      <AnimatePresence>
        {showManualBookingModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-zinc-900 border border-white/10 rounded-3xl p-6 md:p-8 max-w-lg w-full shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center">
                    <Plus className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-display font-black italic text-white">
                      AGENDAR TURNO MANUAL
                    </h3>
                    <p className="text-[11px] text-zinc-400">Para clientes que reservan en persona o por llamada</p>
                  </div>
                </div>

                <button 
                  onClick={() => setShowManualBookingModal(false)}
                  className="p-2 hover:bg-white/10 rounded-full text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleCreateManualBooking} className="space-y-4">
                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                    Nombre del Cliente *
                  </label>
                  <input 
                    type="text" 
                    required
                    value={mbName}
                    onChange={(e) => setMbName(e.target.value)}
                    placeholder="Ej: Carlos Gómez"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white placeholder-zinc-600 outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                    Teléfono / WhatsApp
                  </label>
                  <input 
                    type="tel" 
                    value={mbPhone}
                    onChange={(e) => setMbPhone(e.target.value)}
                    placeholder="Ej: 2995123456"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white placeholder-zinc-600 outline-none focus:border-emerald-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                      Fecha
                    </label>
                    <input 
                      type="date" 
                      required
                      value={mbDate}
                      onChange={(e) => setMbDate(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                      Hora de Inicio
                    </label>
                    <select 
                      value={mbTime}
                      onChange={(e) => setMbTime(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
                    >
                      {['07:30', '09:30', '11:30', '17:00', '19:00'].map(h => (
                        <option key={h} value={h}>{h} hs</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                      Vehículo
                    </label>
                    <select 
                      value={mbVehicle}
                      onChange={(e) => setMbVehicle(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
                    >
                      <option value="auto">Auto / Hatchback</option>
                      <option value="suv">SUV / Utilitario</option>
                      <option value="pickup">Pickup / Camioneta</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                      Duración Estimada
                    </label>
                    <select 
                      value={mbDurationHours}
                      onChange={(e) => setMbDurationHours(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
                    >
                      <option value="2">2 horas (1 bloque estándar)</option>
                      <option value="4">4 horas (2 bloques - Tapizados / Largo)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                    Servicio
                  </label>
                  <select 
                    value={mbService}
                    onChange={(e) => setMbService(e.target.value)}
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500"
                  >
                    <option value="Lavado Exterior Artesanal">Lavado Exterior Artesanal</option>
                    <option value="Detallado Interior Profundo">Detallado Interior Profundo</option>
                    <option value="Pack Full (Exterior + Interior)">Pack Full (Exterior + Interior)</option>
                    <option value="Limpieza de Tapizados de Tela">Limpieza de Tapizados de Tela</option>
                    <option value="Limpieza y Nutrición de Cuero">Limpieza y Nutrición de Cuero</option>
                    <option value="Limpieza de Techo">Limpieza de Techo</option>
                    <option value="Tratamiento Acrílico / Cerámico">Tratamiento Acrílico / Cerámico</option>
                  </select>
                </div>

                {/* Modalidad de atención */}
                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1.5">
                    Modalidad del Servicio
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setMbModalidad('taller')}
                      className={`py-2 px-3 rounded-xl border text-xs font-black uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        mbModalidad === 'taller'
                          ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-md shadow-emerald-500/20'
                          : 'bg-slate-950 border-white/10 text-zinc-400 hover:text-white'
                      }`}
                    >
                      🚗 Lo trae a Venezuela 1659
                    </button>
                    <button
                      type="button"
                      onClick={() => setMbModalidad('domicilio')}
                      className={`py-2 px-3 rounded-xl border text-xs font-black uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                        mbModalidad === 'domicilio'
                          ? 'bg-purple-500 text-white border-purple-400 shadow-md shadow-purple-500/20'
                          : 'bg-slate-950 border-white/10 text-zinc-400 hover:text-white'
                      }`}
                    >
                      🏠 A Domicilio (Cipolletti)
                    </button>
                  </div>
                </div>

                {mbModalidad === 'domicilio' && (
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-purple-300 block mb-1">
                      Dirección en Cipolletti (Calle y Altura / Indicaciones) *
                    </label>
                    <input 
                      type="text" 
                      required={mbModalidad === 'domicilio'}
                      value={mbAddress}
                      onChange={(e) => setMbAddress(e.target.value)}
                      placeholder="Ej: Mariano Moreno 450, Bº San Pablo"
                      className="w-full bg-slate-950 border border-purple-500/40 rounded-xl px-4 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-purple-400 font-medium"
                    />
                  </div>
                )}

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                    Precio Acordado ($ ARS) - Opcional
                  </label>
                  <input 
                    type="number" 
                    value={mbPrice}
                    onChange={(e) => setMbPrice(e.target.value)}
                    placeholder="Ej: 35000"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-zinc-400 block mb-1">
                    Notas adicionales (Opcional)
                  </label>
                  <input 
                    type="text" 
                    value={mbNotes}
                    onChange={(e) => setMbNotes(e.target.value)}
                    placeholder="Ej: Viene con el auto embarrado, cobrar recargo"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-emerald-500"
                  />
                </div>

                <div className="pt-3 flex items-center justify-end gap-3">
                  <button 
                    type="button"
                    onClick={() => setShowManualBookingModal(false)}
                    className="px-4 py-2 text-xs font-bold text-zinc-400 hover:text-white"
                  >
                    Cancelar
                  </button>

                  <button 
                    type="submit"
                    disabled={isSavingManual}
                    className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 cursor-pointer shadow-lg shadow-emerald-500/20 disabled:opacity-50"
                  >
                    {isSavingManual && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Guardar Turno</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ------------------------------------------------------------- */}
      {/* MODAL: GESTOR DE BLOQUEOS & DISPONIBILIDAD                    */}
      {/* ------------------------------------------------------------- */}
      <AnimatePresence>
        {showBlockModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-zinc-900 border border-white/10 rounded-3xl p-6 md:p-8 max-w-xl w-full shadow-2xl space-y-6 max-h-[90vh] flex flex-col"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-white/10 pb-4 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-400 flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-display font-black italic text-white">
                      GESTOR DE BLOQUEOS
                    </h3>
                    <p className="text-[11px] text-zinc-400">Control de disponibilidad y liberación de horarios</p>
                  </div>
                </div>

                <button 
                  onClick={() => setShowBlockModal(false)}
                  className="p-2 hover:bg-white/10 rounded-full text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Tabs */}
              <div className="flex items-center gap-2 p-1 bg-slate-950 rounded-2xl border border-white/5 shrink-0">
                <button
                  onClick={() => setBlockModalTab('gestionar')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                    blockModalTab === 'gestionar'
                      ? 'bg-amber-500 text-slate-950 shadow-md font-black'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Días Bloqueados ({allBlockedDates.length})</span>
                </button>
                <button
                  onClick={() => setBlockModalTab('bloquear')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer ${
                    blockModalTab === 'bloquear'
                      ? 'bg-emerald-500 text-slate-950 shadow-md font-black'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Bloquear Horarios</span>
                </button>
              </div>

              {/* Tab 1: Gestionar y Eliminar Bloqueos */}
              {blockModalTab === 'gestionar' && (
                <div className="space-y-4 overflow-y-auto pr-1 flex-1">
                  {allBlockedDates.length === 0 ? (
                    <div className="text-center py-10 px-4 bg-slate-950/60 rounded-2xl border border-white/5 space-y-2">
                      <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto opacity-80" />
                      <div className="text-sm font-bold text-white">No hay días ni horarios bloqueados</div>
                      <p className="text-xs text-zinc-400 max-w-sm mx-auto">
                        Todos los horarios habituales de atención están libres y disponibles para reserva online de clientes.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-xs text-zinc-400">
                          Hay <strong>{allBlockedDates.length}</strong> fecha(s) con cupos bloqueados:
                        </span>
                        {allBlockedDates.length > 1 && (
                          <button
                            onClick={async () => {
                              for (const item of allBlockedDates) {
                                await handleUnblockDay(item.date);
                              }
                            }}
                            className="text-[11px] font-black text-amber-400 hover:text-amber-300 underline uppercase tracking-wider cursor-pointer"
                          >
                            Desbloquear Todos los Días
                          </button>
                        )}
                      </div>

                      {allBlockedDates.map((item) => {
                        const parts = item.date.split('-').map(Number);
                        const dt = new Date(parts[0], parts[1] - 1, parts[2]);
                        const dateFormatted = dt.toLocaleDateString('es-AR', {
                          weekday: 'long',
                          day: 'numeric',
                          month: 'long'
                        });

                        return (
                          <div 
                            key={item.date}
                            className="p-4 bg-slate-950 rounded-2xl border border-amber-500/20 space-y-3 shadow-lg"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-2.5">
                              <div>
                                <div className="text-sm font-black text-white capitalize flex items-center gap-2">
                                  <span>{dateFormatted}</span>
                                  <span className="text-[10px] font-bold text-zinc-400">({item.date})</span>
                                </div>
                                <div className="text-[11px] text-amber-400 font-bold mt-0.5">
                                  {item.hours.length} horario(s) bloqueado(s)
                                </div>
                              </div>

                              <button
                                onClick={() => handleUnblockDay(item.date)}
                                className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer shadow-md shadow-amber-500/10 shrink-0"
                              >
                                <Unlock className="w-3.5 h-3.5" />
                                <span>Desbloquear Día Completo</span>
                              </button>
                            </div>

                            {/* Individual hour chips */}
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                                Horarios bloqueados (clic en ✕ para liberar uno solo):
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {item.hours.sort().map((h) => (
                                  <button
                                    key={h}
                                    onClick={() => handleUnblockSlot(item.date, h)}
                                    className="flex items-center gap-1 px-2.5 py-1 bg-zinc-800 hover:bg-red-500/20 hover:border-red-500/40 text-zinc-300 hover:text-red-300 rounded-lg text-xs font-bold border border-white/5 transition-all cursor-pointer group"
                                    title={`Liberar ${h}hs`}
                                  >
                                    <span>{h}hs</span>
                                    <X className="w-3 h-3 text-zinc-500 group-hover:text-red-400" />
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 2: Bloquear Nuevos Horarios */}
              {blockModalTab === 'bloquear' && (
                <div className="space-y-4 overflow-y-auto pr-1 flex-1">
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    Al bloquear un horario o día completo, la web ocultará inmediatamente esos cupos para que ningún cliente pueda reservarlos.
                  </p>

                  <div className="space-y-3">
                    <div className="p-4 bg-slate-950 rounded-2xl border border-white/5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-black uppercase tracking-wider text-zinc-400">
                          Fecha a Bloquear:
                        </span>
                        <input 
                          type="date"
                          value={filterDate}
                          onChange={(e) => setFilterDate(e.target.value)}
                          className="bg-zinc-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white font-medium outline-none focus:border-amber-500 cursor-pointer"
                        />
                      </div>

                      <button 
                        onClick={handleBlockFullDay}
                        className="w-full p-4 bg-zinc-800 hover:bg-zinc-700 border border-white/5 rounded-2xl flex items-center justify-between text-left transition-all group cursor-pointer"
                      >
                        <div>
                          <div className="text-sm font-black text-white group-hover:text-amber-400 transition-colors">
                            🚫 Bloquear Todo el Día ({filterDate})
                          </div>
                          <div className="text-[11px] text-zinc-400 mt-0.5">
                            Ideal para feriados, días no laborables o mantenimiento
                          </div>
                        </div>
                        <ArrowRight className="w-4 h-4 text-zinc-500 group-hover:text-amber-400" />
                      </button>
                    </div>

                    <div className="p-4 bg-slate-950 rounded-2xl border border-white/5 space-y-2">
                      <div className="text-xs font-black uppercase tracking-wider text-zinc-400">
                        O bloquear horas individuales:
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        En la vista <strong>Timeline Diario</strong> podés hacer clic directamente en el botón <strong>"Bloquear"</strong> al lado de cualquier horario específico.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Footer */}
              <div className="pt-2 border-t border-white/10 flex items-center justify-between shrink-0">
                <span className="text-[11px] text-zinc-500">
                  {allBlockedDates.length > 0 ? `${allBlockedDates.length} fecha(s) bloqueada(s)` : 'Sin bloqueos'}
                </span>
                <button 
                  onClick={() => setShowBlockModal(false)}
                  className="px-5 py-2 text-xs font-bold text-zinc-400 hover:text-white cursor-pointer"
                >
                  Cerrar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
