import React, { useState, useEffect, useMemo } from 'react';
import {
  Repeat,
  Plus,
  Search,
  Calendar,
  Clock,
  CheckCircle2,
  AlertTriangle,
  MessageCircle,
  Building2,
  User,
  Car,
  MapPin,
  Edit3,
  Trash2,
  X,
  ChevronDown,
  ChevronUp,
  FileText,
  Copy,
  Check,
  PauseCircle,
  PlayCircle,
  DollarSign,
  Sparkles,
  Loader2,
} from 'lucide-react';
import {
  MaintenanceClient,
  MaintenanceClientType,
  MaintenanceVehicleCategory,
  MaintenanceVisit,
  MaintenanceVisitType,
} from '../types.ts';
import { firestoreService } from '../services/firestoreService.ts';
import { ABONO_MENSUAL } from '../constants.ts';
import { formatARS } from '../services/bookingEngine.ts';

interface AdminMantenimientosProps {
  onRefreshCaja?: () => Promise<void> | void;
}

type FilterKey =
  | 'all'
  | 'due'
  | 'week'
  | 'particular'
  | 'empresa'
  | 'unpaid'
  | 'paused';

const pad2 = (n: number) => String(n).padStart(2, '0');

const getTodayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
};

const getCurrentMonthIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
};

const addDaysIso = (isoDate: string, days: number): string => {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return getTodayIso();
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const diffDaysFromToday = (isoDate: string): number => {
  if (!isoDate) return 999;
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return 999;
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
};

const formatDateShort = (isoDate: string): string => {
  if (!isoDate) return '—';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
};

const formatFrequencyLabel = (days: number): string => {
  if (days === 7) return 'Semanal (cada 7 días)';
  if (days === 14) return 'Cada 14 días';
  if (days === 15) return 'Quincenal (cada 15 días)';
  if (days === 30) return 'Mensual (cada 30 días)';
  return `Cada ${days} días`;
};

const formatVisitTypeLabel = (type: MaintenanceVisitType, custom?: string): string => {
  if (type === 'full') return 'Lavado Full';
  if (type === 'exterior') return 'Mantenimiento Exterior';
  return custom || 'Visita personalizada';
};

const normalizePhoneForWhatsApp = (phone: string): string => {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('549')) return digits;
  if (digits.startsWith('54')) return digits;
  if (digits.startsWith('0')) return `549${digits.slice(1)}`;
  return `549${digits}`;
};

export default function AdminMantenimientos({ onRefreshCaja }: AdminMantenimientosProps) {
  const [clients, setClients] = useState<MaintenanceClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const [filter, setFilter] = useState<FilterKey>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedClientId, setExpandedClientId] = useState<string | null>(null);
  const [copiedClientId, setCopiedClientId] = useState<string | null>(null);

  // Add/Edit Client Modal
  const [clientModalOpen, setClientModalOpen] = useState(false);
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [formClientType, setFormClientType] = useState<MaintenanceClientType>('particular');
  const [formName, setFormName] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formAddress, setFormAddress] = useState('');
  const [formVehicleType, setFormVehicleType] = useState<MaintenanceVehicleCategory>('auto');
  const [formVehicleModel, setFormVehicleModel] = useState('');
  const [formPlate, setFormPlate] = useState('');
  const [formFrequencyDays, setFormFrequencyDays] = useState<number>(15);
  const [formPlanLabel, setFormPlanLabel] = useState('Abono Mensual (1 Full + 1 Exterior)');
  const [formMonthlyPrice, setFormMonthlyPrice] = useState<string>(String(ABONO_MENSUAL.auto.price));
  const [formPreferredDayTime, setFormPreferredDayTime] = useState('');
  const [formNextVisitDate, setFormNextVisitDate] = useState(getTodayIso());
  const [formNextVisitType, setFormNextVisitType] = useState<MaintenanceVisitType>('full');
  const [formNotes, setFormNotes] = useState('');

  // Log Visit Modal
  const [visitTarget, setVisitTarget] = useState<MaintenanceClient | null>(null);
  const [visitDate, setVisitDate] = useState(getTodayIso());
  const [visitType, setVisitType] = useState<MaintenanceVisitType>('full');
  const [visitCustomLabel, setVisitCustomLabel] = useState('');
  const [visitPlate, setVisitPlate] = useState('');
  const [visitAmount, setVisitAmount] = useState('');
  const [visitNotes, setVisitNotes] = useState('');
  const [visitNextDate, setVisitNextDate] = useState('');
  const [visitNextType, setVisitNextType] = useState<MaintenanceVisitType>('exterior');
  const [visitAddToCaja, setVisitAddToCaja] = useState(false);

  // Month selector for patent summary copy
  const [summaryMonth, setSummaryMonth] = useState(getCurrentMonthIso());

  useEffect(() => {
    let active = true;
    firestoreService.getMaintenanceClients().then((list) => {
      if (active) {
        setClients(list);
        setLoading(false);
      }
    });
    const unsub = firestoreService.subscribeMaintenanceClients((remote) => {
      if (active) {
        setClients(remote);
        setLoading(false);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const persistClients = async (nextList: MaintenanceClient[], successMsg?: string) => {
    setClients(nextList);
    setSaving(true);
    const res = await firestoreService.saveMaintenanceClients(nextList);
    setSaving(false);
    if (res.savedToCloud) {
      if (successMsg) {
        setSyncNotice(successMsg);
        setTimeout(() => setSyncNotice(null), 3500);
      }
    } else {
      setSyncNotice('Guardado localmente (conectá Google Admin para sincronizar en la nube).');
      setTimeout(() => setSyncNotice(null), 5000);
    }
  };

  // KPIs
  const stats = useMemo(() => {
    const activeClients = clients.filter((c) => c.active);
    let dueCount = 0;
    let weekCount = 0;
    let monthlyRevenue = 0;
    let empresasCount = 0;

    for (const c of activeClients) {
      const diff = diffDaysFromToday(c.nextVisitDate);
      if (diff <= 0) dueCount++;
      else if (diff <= 7) weekCount++;
      monthlyRevenue += Number(c.monthlyPrice) || 0;
      if (c.clientType === 'empresa') empresasCount++;
    }

    return {
      activeCount: activeClients.length,
      particularesCount: activeClients.length - empresasCount,
      empresasCount,
      dueCount,
      weekCount,
      monthlyRevenue,
    };
  }, [clients]);

  // Filtered & sorted clients
  const filteredClients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return clients
      .filter((c) => {
        if (filter === 'paused') return !c.active;
        if (filter !== 'all' && !c.active) return false;
        if (filter === 'due' && diffDaysFromToday(c.nextVisitDate) > 0) return false;
        if (filter === 'week') {
          const d = diffDaysFromToday(c.nextVisitDate);
          if (d < 0 || d > 7) return false;
        }
        if (filter === 'particular' && c.clientType !== 'particular') return false;
        if (filter === 'empresa' && c.clientType !== 'empresa') return false;
        if (filter === 'unpaid' && c.paymentStatus !== 'pendiente') return false;

        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          (c.vehicleModel || '').toLowerCase().includes(q) ||
          (c.plate || '').toLowerCase().includes(q) ||
          (c.address || '').toLowerCase().includes(q) ||
          (c.phone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return diffDaysFromToday(a.nextVisitDate) - diffDaysFromToday(b.nextVisitDate);
      });
  }, [clients, filter, searchQuery]);

  // Open New Client Modal
  const openNewClientModal = () => {
    setEditingClientId(null);
    setFormClientType('particular');
    setFormName('');
    setFormPhone('');
    setFormAddress('');
    setFormVehicleType('auto');
    setFormVehicleModel('');
    setFormPlate('');
    setFormFrequencyDays(15);
    setFormPlanLabel('Abono Mensual (1 Full + 1 Exterior)');
    setFormMonthlyPrice(String(ABONO_MENSUAL.auto.price));
    setFormPreferredDayTime('');
    setFormNextVisitDate(getTodayIso());
    setFormNextVisitType('full');
    setFormNotes('');
    setClientModalOpen(true);
  };

  // Open Edit Client Modal
  const openEditClientModal = (c: MaintenanceClient) => {
    setEditingClientId(c.id);
    setFormClientType(c.clientType);
    setFormName(c.name);
    setFormPhone(c.phone);
    setFormAddress(c.address);
    setFormVehicleType(c.vehicleType);
    setFormVehicleModel(c.vehicleModel);
    setFormPlate(c.plate || '');
    setFormFrequencyDays(c.frequencyDays || 15);
    setFormPlanLabel(c.planLabel || '');
    setFormMonthlyPrice(String(c.monthlyPrice || 0));
    setFormPreferredDayTime(c.preferredDayTime || '');
    setFormNextVisitDate(c.nextVisitDate || getTodayIso());
    setFormNextVisitType(c.nextVisitType || 'full');
    setFormNotes(c.notes || '');
    setClientModalOpen(true);
  };

  const handleVehiclePreset = (veh: MaintenanceVehicleCategory) => {
    setFormVehicleType(veh);
    if (veh === 'auto') {
      setFormMonthlyPrice(String(ABONO_MENSUAL.auto.price));
      if (!editingClientId) setFormPlanLabel('Abono Mensual (1 Full + 1 Exterior)');
    } else if (veh === 'suv') {
      setFormMonthlyPrice(String(ABONO_MENSUAL.suv.price));
      if (!editingClientId) setFormPlanLabel('Abono Mensual (1 Full + 1 Exterior)');
    } else if (veh === 'pickup') {
      setFormMonthlyPrice(String(ABONO_MENSUAL.pickup.price));
      if (!editingClientId) setFormPlanLabel('Abono Mensual (1 Full + 1 Exterior)');
    } else {
      if (!editingClientId) setFormPlanLabel('Mantenimiento de Flota / Playa');
    }
  };

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) return;

    const nowIso = new Date().toISOString();
    const numericPrice = Math.max(0, Number(String(formMonthlyPrice).replace(/[^\d]/g, '')) || 0);
    const freq = Math.max(1, Number(formFrequencyDays) || 15);

    if (editingClientId) {
      const updated = clients.map((c) =>
        c.id === editingClientId
          ? {
              ...c,
              clientType: formClientType,
              name: formName.trim(),
              phone: formPhone.trim(),
              address: formAddress.trim(),
              vehicleType: formVehicleType,
              vehicleModel: formVehicleModel.trim(),
              plate: formPlate.trim().toUpperCase(),
              frequencyDays: freq,
              planLabel: formPlanLabel.trim() || 'Mantenimiento periódico',
              monthlyPrice: numericPrice,
              preferredDayTime: formPreferredDayTime.trim(),
              nextVisitDate: formNextVisitDate || getTodayIso(),
              nextVisitType: formNextVisitType,
              notes: formNotes.trim(),
              updatedAt: nowIso,
            }
          : c
      );
      setClientModalOpen(false);
      await persistClients(updated, 'Cliente de mantenimiento actualizado.');
    } else {
      const newClient: MaintenanceClient = {
        id: `mnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        clientType: formClientType,
        name: formName.trim(),
        phone: formPhone.trim(),
        address: formAddress.trim(),
        vehicleType: formVehicleType,
        vehicleModel: formVehicleModel.trim(),
        plate: formPlate.trim().toUpperCase(),
        frequencyDays: freq,
        planLabel: formPlanLabel.trim() || 'Mantenimiento periódico',
        monthlyPrice: numericPrice,
        preferredDayTime: formPreferredDayTime.trim(),
        nextVisitDate: formNextVisitDate || getTodayIso(),
        nextVisitType: formNextVisitType,
        paymentStatus: 'pendiente',
        active: true,
        notes: formNotes.trim(),
        visits: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setClientModalOpen(false);
      await persistClients([newClient, ...clients], 'Nuevo cliente cargado en Mantenimientos.');
    }
  };

  // Open Log Visit Modal
  const openVisitModal = (c: MaintenanceClient) => {
    const today = getTodayIso();
    const currentType = c.nextVisitType || 'full';
    // Smart alternation for biweekly plans: Full -> Exterior -> Full
    const suggestedNextType: MaintenanceVisitType =
      currentType === 'full'
        ? 'exterior'
        : currentType === 'exterior'
          ? c.clientType === 'empresa' && c.planLabel.toLowerCase().includes('exterior')
            ? 'exterior'
            : 'full'
          : 'personalizado';

    setVisitTarget(c);
    setVisitDate(today);
    setVisitType(currentType);
    setVisitCustomLabel('');
    setVisitPlate(c.plate || '');
    setVisitAmount('');
    setVisitNotes('');
    setVisitNextDate(addDaysIso(today, c.frequencyDays || 15));
    setVisitNextType(suggestedNextType);
    setVisitAddToCaja(false);
  };

  const handleConfirmVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!visitTarget) return;

    const numericAmount = Math.max(0, Number(String(visitAmount).replace(/[^\d]/g, '')) || 0);
    const serviceLabel = formatVisitTypeLabel(visitType, visitCustomLabel.trim());

    const newVisit: MaintenanceVisit = {
      id: `vis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      date: visitDate || getTodayIso(),
      visitType,
      serviceLabel,
      plate: visitPlate.trim().toUpperCase() || undefined,
      amount: numericAmount > 0 ? numericAmount : undefined,
      notes: visitNotes.trim() || undefined,
      addedToCaja: Boolean(visitAddToCaja && numericAmount > 0),
    };

    const updated = clients.map((c) => {
      if (c.id !== visitTarget.id) return c;
      return {
        ...c,
        nextVisitDate: visitNextDate || addDaysIso(visitDate || getTodayIso(), c.frequencyDays || 15),
        nextVisitType: visitNextType,
        visits: [newVisit, ...(c.visits || [])],
        updatedAt: new Date().toISOString(),
      };
    });

    if (visitAddToCaja && numericAmount > 0) {
      try {
        await firestoreService.saveMovement({
          id: `mov_mnt_${Date.now()}`,
          fecha: newVisit.date,
          tipo: 'Ingreso',
          categoria: 'Lavado',
          concepto: `${serviceLabel} — ${visitTarget.name}${newVisit.plate ? ` (${newVisit.plate})` : ''} [Mantenimiento]`,
          monto_ars: numericAmount,
          medio: 'Transferencia',
          estado: 'Pagado',
          factura: '',
          cliente: visitTarget.name,
          notas: visitNotes.trim() || 'Registrado desde módulo Mantenimientos',
        });
        if (onRefreshCaja) {
          await onRefreshCaja();
        }
      } catch (err) {
        console.warn('Could not mirror maintenance visit to Caja:', err);
      }
    }

    setVisitTarget(null);
    await persistClients(
      updated,
      `Visita registrada. Próxima agendada para el ${formatDateShort(visitNextDate)}.`
    );
  };

  const handleTogglePayment = async (client: MaintenanceClient) => {
    const nextStatus = client.paymentStatus === 'al_dia' ? 'pendiente' : 'al_dia';
    const updated = clients.map((c) =>
      c.id === client.id
        ? {
            ...c,
            paymentStatus: nextStatus,
            lastPaidMonth: nextStatus === 'al_dia' ? getCurrentMonthIso() : c.lastPaidMonth,
            updatedAt: new Date().toISOString(),
          }
        : c
    );
    await persistClients(
      updated,
      nextStatus === 'al_dia' ? `${client.name} marcado como Al día.` : `${client.name} marcado como Pendiente de cobro.`
    );
  };

  const handleToggleActive = async (client: MaintenanceClient) => {
    const updated = clients.map((c) =>
      c.id === client.id ? { ...c, active: !c.active, updatedAt: new Date().toISOString() } : c
    );
    await persistClients(
      updated,
      client.active ? `${client.name} pausado.` : `${client.name} reactivado.`
    );
  };

  const handleDeleteClient = async (client: MaintenanceClient) => {
    const updated = clients.filter((c) => c.id !== client.id);
    await persistClients(updated, `${client.name} eliminado.`);
  };

  const handleDeleteVisit = async (clientId: string, visitId: string) => {
    const updated = clients.map((c) =>
      c.id === clientId
        ? { ...c, visits: (c.visits || []).filter((v) => v.id !== visitId), updatedAt: new Date().toISOString() }
        : c
    );
    await persistClients(updated, 'Visita eliminada del historial.');
  };

  // Copy monthly settlement summary by patent (ready for WhatsApp or Factura C description)
  const handleCopyMonthlySummary = async (client: MaintenanceClient) => {
    const monthVisits = (client.visits || [])
      .filter((v) => v.date.startsWith(summaryMonth))
      .sort((a, b) => a.date.localeCompare(b.date));

    const totalVisitsAmount = monthVisits.reduce((acc, v) => acc + (Number(v.amount) || 0), 0);
    const totalToShow = totalVisitsAmount > 0 ? totalVisitsAmount : client.monthlyPrice;

    const lines = [
      `RESUMEN DE MANTENIMIENTO — LyS Lavados`,
      `Cliente: ${client.name}`,
      `Período: ${summaryMonth}`,
      `--------------------------------`,
      ...(monthVisits.length > 0
        ? monthVisits.map((v, idx) => {
            const plateStr = v.plate ? ` | Patente: ${v.plate}` : '';
            const amountStr = v.amount ? ` | ${formatARS(v.amount)}` : '';
            return `${idx + 1}. ${formatDateShort(v.date)} · ${v.serviceLabel}${plateStr}${amountStr}`;
          })
        : ['(Sin visitas registradas en este mes todavía)']),
      `--------------------------------`,
      `Total servicios realizados: ${monthVisits.length}`,
      totalToShow > 0 ? `Total a facturar (Factura C): ${formatARS(totalToShow)}` : null,
    ].filter(Boolean);

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedClientId(client.id);
      setTimeout(() => setCopiedClientId(null), 2500);
    } catch {
      setSyncNotice('No se pudo copiar automáticamente.');
    }
  };

  const buildReminderWhatsAppUrl = (c: MaintenanceClient) => {
    const normalized = normalizePhoneForWhatsApp(c.phone);
    const nextService = formatVisitTypeLabel(c.nextVisitType);
    const msg = [
      `Hola ${c.name}! Te escribo de LyS Lavados.`,
      `Te recuerdo que tenemos tu próxima visita de *${nextService}* programada para el *${formatDateShort(c.nextVisitDate)}*${c.vehicleModel ? ` (${c.vehicleModel})` : ''}.`,
      `¿Te queda bien ese día o preferís coordinar otro horario?`,
    ].join('\n');
    const encoded = encodeURIComponent(msg);
    return normalized ? `https://wa.me/${normalized}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  };

  const renderUrgencyBadge = (c: MaintenanceClient) => {
    if (!c.active) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-zinc-800 text-zinc-400 border border-white/10">
          Pausado
        </span>
      );
    }
    const diff = diffDaysFromToday(c.nextVisitDate);
    if (diff < 0) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-red-500/20 text-red-300 border border-red-500/35">
          Vencido hace {Math.abs(diff)} d ({formatDateShort(c.nextVisitDate)})
        </span>
      );
    }
    if (diff === 0) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
          Toca HOY ({formatDateShort(c.nextVisitDate)})
        </span>
      );
    }
    if (diff === 1) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
          Toca MAÑANA ({formatDateShort(c.nextVisitDate)})
        </span>
      );
    }
    return (
      <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-zinc-800 text-zinc-200 border border-white/10">
        En {diff} días · {formatDateShort(c.nextVisitDate)}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header + Primary Action */}
      <div className="bg-zinc-900 border border-white/5 rounded-2xl md:rounded-[2rem] p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-display font-black italic text-white tracking-tight flex items-center gap-2.5">
              <Repeat className="w-5 h-5 sm:w-6 sm:h-6 text-emerald-400" />
              MANTENIMIENTOS Y FLOTAS
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Controlá tus abonos quincenales, clientes recurrentes y flotas con recordatorio de próxima visita y resumen por patente.
            </p>
          </div>

          <button
            type="button"
            onClick={openNewClientModal}
            className="w-full sm:w-auto px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            Nuevo Cliente
          </button>
        </div>

        {syncNotice && (
          <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{syncNotice}</span>
          </div>
        )}

        {/* 4 Compact KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => setFilter('due')}
            className={`text-left rounded-2xl p-4 border transition-colors cursor-pointer ${
              stats.dueCount > 0
                ? 'bg-red-500/10 border-red-500/30 hover:border-red-400'
                : 'bg-zinc-950/80 border-white/[0.07] hover:border-white/15'
            }`}
          >
            <div className="text-[10px] font-black uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <AlertTriangle className={`w-3.5 h-3.5 ${stats.dueCount > 0 ? 'text-red-400' : 'text-emerald-400'}`} />
              Hoy / Vencidos
            </div>
            <div className={`text-2xl font-display font-black mt-1 ${stats.dueCount > 0 ? 'text-red-300' : 'text-white'}`}>
              {stats.dueCount}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setFilter('week')}
            className="text-left rounded-2xl p-4 bg-zinc-950/80 border border-white/[0.07] hover:border-emerald-500/35 transition-colors cursor-pointer"
          >
            <div className="text-[10px] font-black uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-emerald-400" />
              Próx. 7 días
            </div>
            <div className="text-2xl font-display font-black text-emerald-400 mt-1">
              {stats.weekCount}
            </div>
          </button>

          <div className="rounded-2xl p-4 bg-zinc-950/80 border border-white/[0.07]">
            <div className="text-[10px] font-black uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-emerald-400" />
              Clientes activos
            </div>
            <div className="text-2xl font-display font-black text-white mt-1">
              {stats.activeCount}
            </div>
            <div className="text-[10px] text-zinc-500 font-semibold mt-0.5">
              {stats.particularesCount} part. · {stats.empresasCount} emp.
            </div>
          </div>

          <div className="rounded-2xl p-4 bg-zinc-950/80 border border-white/[0.07]">
            <div className="text-[10px] font-black uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <DollarSign className="w-3.5 h-3.5 text-emerald-400" />
              Base mensual fija
            </div>
            <div className="text-xl sm:text-2xl font-display font-black text-emerald-400 mt-1">
              {formatARS(stats.monthlyRevenue)}
            </div>
          </div>
        </div>

        {/* Search + Filter pills */}
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por nombre, modelo, patente o dirección..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-xs sm:text-sm text-white placeholder:text-zinc-500"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'due', label: 'Hoy / Vencidos' },
                { id: 'week', label: 'Próx. 7 días' },
                { id: 'particular', label: 'Particulares' },
                { id: 'empresa', label: 'Empresas' },
                { id: 'unpaid', label: 'Falta cobrar' },
                { id: 'paused', label: 'Pausados' },
              ] as { id: FilterKey; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`px-3 py-2 rounded-xl text-[11px] font-bold whitespace-nowrap transition-colors cursor-pointer ${
                  filter === f.id
                    ? 'bg-emerald-500 text-zinc-950 font-black'
                    : 'bg-zinc-950 text-zinc-400 border border-white/10 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Clients List */}
      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2 text-zinc-400">
          <Loader2 className="w-7 h-7 text-emerald-400 animate-spin" />
          <span className="text-xs font-semibold">Cargando clientes de mantenimiento...</span>
        </div>
      ) : filteredClients.length === 0 ? (
        <div className="rounded-3xl bg-zinc-900/70 border border-white/[0.07] p-8 sm:p-12 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400 mx-auto">
            <Repeat className="w-7 h-7" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h3 className="text-lg font-display font-black text-white">
              {clients.length === 0
                ? 'Todavía no cargaste clientes de mantenimiento'
                : 'No hay clientes en este filtro'}
            </h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              {clients.length === 0
                ? 'Cargá tus clientes de abono quincenal o empresas/concesionarias acá. Cada vez que registrás una visita, se programa sola la próxima y se alterna Lavado Full ↔ Mantenimiento Exterior.'
                : 'Probá cambiar el filtro o borrar el texto de búsqueda.'}
            </p>
          </div>
          {clients.length === 0 && (
            <button
              type="button"
              onClick={openNewClientModal}
              className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wider inline-flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[3]" />
              Cargar primer cliente
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredClients.map((client) => {
            const isExpanded = expandedClientId === client.id;
            const totalVisits = (client.visits || []).length;
            const lastVisit = client.visits?.[0];

            return (
              <div
                key={client.id}
                className={`rounded-2xl bg-zinc-900 border p-4 sm:p-5 space-y-4 transition-colors ${
                  !client.active
                    ? 'border-white/5 opacity-70'
                    : diffDaysFromToday(client.nextVisitDate) <= 0
                      ? 'border-amber-500/35'
                      : 'border-white/10'
                }`}
              >
                {/* Top row: status badges + name + price/payment */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderUrgencyBadge(client)}

                      <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                        Próx: {formatVisitTypeLabel(client.nextVisitType)}
                      </span>

                      <span className="px-2 py-1 rounded-lg text-[10px] font-bold bg-zinc-950 text-zinc-300 border border-white/10 inline-flex items-center gap-1">
                        {client.clientType === 'empresa' ? (
                          <>
                            <Building2 className="w-3 h-3 text-emerald-400" />
                            Empresa / Flota
                          </>
                        ) : (
                          <>
                            <User className="w-3 h-3 text-zinc-400" />
                            Particular
                          </>
                        )}
                      </span>
                    </div>

                    <h3 className="text-lg font-display font-black text-white leading-tight truncate">
                      {client.name}
                    </h3>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
                      <span className="inline-flex items-center gap-1.5 text-zinc-200 font-semibold">
                        <Car className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        {client.vehicleModel || client.vehicleType.toUpperCase()}
                        {client.plate && (
                          <span className="px-1.5 py-0.5 rounded bg-zinc-950 border border-white/10 text-[10px] font-mono text-emerald-300">
                            {client.plate}
                          </span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Repeat className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                        {formatFrequencyLabel(client.frequencyDays)}
                      </span>
                      {client.preferredDayTime && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          {client.preferredDayTime}
                        </span>
                      )}
                      {client.address && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          {client.address}
                        </span>
                      )}
                    </div>

                    {client.notes && (
                      <p className="text-[11px] text-zinc-400 bg-zinc-950/70 border border-white/[0.06] rounded-xl px-3 py-1.5 inline-block">
                        {client.notes}
                      </p>
                    )}
                  </div>

                  {/* Price + Payment Status toggle */}
                  <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-white/[0.06]">
                    <div className="text-left sm:text-right">
                      <div className="text-lg font-display font-black text-emerald-400 leading-none">
                        {client.monthlyPrice > 0 ? formatARS(client.monthlyPrice) : 'Por visita'}
                      </div>
                      <div className="text-[10px] text-zinc-400 font-semibold mt-0.5">
                        {client.planLabel}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleTogglePayment(client)}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wide border transition-colors cursor-pointer ${
                        client.paymentStatus === 'al_dia'
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25'
                          : 'bg-amber-500/15 border-amber-500/35 text-amber-300 hover:bg-amber-500/25'
                      }`}
                    >
                      {client.paymentStatus === 'al_dia' ? '✓ Al día' : 'Cobrar mes'}
                    </button>
                  </div>
                </div>

                {/* Action Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/[0.07]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openVisitModal(client)}
                      className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wide inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Registrar visita
                    </button>

                    <a
                      href={buildReminderWhatsAppUrl(client)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-emerald-500/30 text-emerald-400 font-bold text-xs inline-flex items-center gap-1.5 transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      Confirmar por WA
                    </a>

                    <button
                      type="button"
                      onClick={() => setExpandedClientId(isExpanded ? null : client.id)}
                      className="px-3 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-white/10 text-zinc-300 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5 text-zinc-400" />
                      Historial ({totalVisits})
                      {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditClientModal(client)}
                      title="Editar cliente"
                      className="p-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-white/10 text-zinc-400 hover:text-white cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(client)}
                      title={client.active ? 'Pausar cliente' : 'Reactivar cliente'}
                      className="p-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-white/10 text-zinc-400 hover:text-amber-300 cursor-pointer"
                    >
                      {client.active ? <PauseCircle className="w-3.5 h-3.5" /> : <PlayCircle className="w-3.5 h-3.5 text-emerald-400" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteClient(client)}
                      title="Eliminar cliente"
                      className="p-2 rounded-xl bg-zinc-950 hover:bg-red-500/20 border border-white/10 text-zinc-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Last visit tiny footnote when collapsed */}
                {!isExpanded && lastVisit && (
                  <div className="text-[11px] text-zinc-500 flex items-center gap-2">
                    <span>
                      Última visita: <strong className="text-zinc-300">{formatDateShort(lastVisit.date)}</strong> · {lastVisit.serviceLabel}
                      {lastVisit.plate ? ` (${lastVisit.plate})` : ''}
                    </span>
                  </div>
                )}

                {/* Expanded History + Monthly Patent Summary for Factura C */}
                {isExpanded && (
                  <div className="rounded-2xl bg-zinc-950 border border-white/[0.08] p-4 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/[0.06]">
                      <div>
                        <h4 className="text-xs font-black uppercase tracking-wider text-emerald-400">
                          Historial de visitas y resumen para Factura C
                        </h4>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Elegí un mes y copiá el detalle por patente listo para mandar por WhatsApp o pegar en Facturación ARCA.
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="month"
                          value={summaryMonth}
                          onChange={(e) => setSummaryMonth(e.target.value)}
                          className="px-2.5 py-1.5 rounded-xl bg-zinc-900 border border-white/10 text-xs text-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleCopyMonthlySummary(client)}
                          className="px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          {copiedClientId === client.id ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              ¡Copiado!
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copiar resumen
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {(client.visits || []).length === 0 ? (
                      <p className="text-xs text-zinc-500 py-2">
                        Todavía no hay visitas registradas para este cliente. Tocá <strong>Registrar visita</strong> cuando vayas.
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                        {client.visits.map((v) => (
                          <div
                            key={v.id}
                            className="flex items-center justify-between gap-3 rounded-xl bg-zinc-900/90 border border-white/[0.06] px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-bold text-emerald-400">
                                  {formatDateShort(v.date)}
                                </span>
                                <span className="font-bold text-white">{v.serviceLabel}</span>
                                {v.plate && (
                                  <span className="px-1.5 py-0.5 rounded bg-zinc-950 border border-white/10 text-[10px] font-mono text-zinc-200">
                                    {v.plate}
                                  </span>
                                )}
                                {v.addedToCaja && (
                                  <span className="text-[10px] font-bold text-emerald-400">· En Caja</span>
                                )}
                              </div>
                              {v.notes && <p className="text-[11px] text-zinc-400 mt-0.5">{v.notes}</p>}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {v.amount ? (
                                <span className="font-display font-black text-emerald-400">
                                  {formatARS(v.amount)}
                                </span>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => handleDeleteVisit(client.id, v.id)}
                                title="Eliminar visita"
                                className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== MODAL: NUEVO / EDITAR CLIENTE ==================== */}
      {clientModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-3xl bg-zinc-900 border border-white/15 p-5 sm:p-6 my-auto max-h-[92vh] overflow-y-auto space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-lg font-display font-black text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-400" />
                {editingClientId ? 'Editar cliente de mantenimiento' : 'Nuevo cliente de mantenimiento'}
              </h3>
              <button
                type="button"
                onClick={() => setClientModalOpen(false)}
                className="p-2 rounded-xl bg-zinc-950 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveClient} className="space-y-4">
              {/* Tipo: Particular vs Empresa */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setFormClientType('particular')}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-black uppercase flex items-center justify-center gap-1.5 cursor-pointer ${
                    formClientType === 'particular'
                      ? 'bg-emerald-500 border-emerald-400 text-zinc-950'
                      : 'bg-zinc-950 border-white/10 text-zinc-400 hover:text-white'
                  }`}
                >
                  <User className="w-4 h-4" />
                  Particular
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFormClientType('empresa');
                    if (!editingClientId) {
                      setFormVehicleType('flota');
                      setFormPlanLabel('Mantenimiento de Flota / Playa');
                    }
                  }}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-black uppercase flex items-center justify-center gap-1.5 cursor-pointer ${
                    formClientType === 'empresa'
                      ? 'bg-emerald-500 border-emerald-400 text-zinc-950'
                      : 'bg-zinc-950 border-white/10 text-zinc-400 hover:text-white'
                  }`}
                >
                  <Building2 className="w-4 h-4" />
                  Empresa / Agencia
                </button>
              </div>

              {/* Nombre + WhatsApp */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Nombre / Empresa *</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder={formClientType === 'empresa' ? 'Ej: Automotores Cipolletti' : 'Ej: Martín López'}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">WhatsApp</label>
                  <input
                    type="tel"
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="299 5..."
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
              </div>

              {/* Tipo de vehículo (1-tap presets con precios actualizados) */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-zinc-400 uppercase">Tipo de vehículo (carga precio sugerido)</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto', sub: '$60k' },
                      { id: 'suv', label: 'SUV', sub: '$70k' },
                      { id: 'pickup', label: 'Pickup', sub: '$80k' },
                      { id: 'flota', label: 'Flota', sub: 'A medida' },
                    ] as { id: MaintenanceVehicleCategory; label: string; sub: string }[]
                  ).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => handleVehiclePreset(v.id)}
                      className={`p-2 rounded-xl border text-center cursor-pointer transition-colors ${
                        formVehicleType === v.id
                          ? 'bg-emerald-500/20 border-emerald-400 text-white'
                          : 'bg-zinc-950 border-white/10 text-zinc-400 hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-black">{v.label}</div>
                      <div className="text-[10px] text-emerald-400 font-bold">{v.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Modelo + Patente */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Vehículo / Flota</label>
                  <input
                    type="text"
                    value={formVehicleModel}
                    onChange={(e) => setFormVehicleModel(e.target.value)}
                    placeholder={formClientType === 'empresa' ? 'Ej: 4 Hilux / Playa usados' : 'Ej: Toyota Corolla Cross'}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Patente (opcional)</label>
                  <input
                    type="text"
                    value={formPlate}
                    onChange={(e) => setFormPlate(e.target.value.toUpperCase())}
                    placeholder="Ej: AF 123 CD"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white font-mono uppercase"
                  />
                </div>
              </div>

              {/* Dirección + Día/hora habitual */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Dirección / Predio</label>
                  <input
                    type="text"
                    value={formAddress}
                    onChange={(e) => setFormAddress(e.target.value)}
                    placeholder="Ej: Barrio Santa Clara, Cipolletti"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Día / horario preferido</label>
                  <input
                    type="text"
                    value={formPreferredDayTime}
                    onChange={(e) => setFormPreferredDayTime(e.target.value)}
                    placeholder="Ej: Viernes 09:30"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
              </div>

              {/* Frecuencia (presets + custom) */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-zinc-400 uppercase">Frecuencia de visitas</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { days: 7, label: 'Cada 7 d' },
                    { days: 15, label: 'Cada 15 d' },
                    { days: 30, label: 'Cada 30 d' },
                  ].map((opt) => (
                    <button
                      key={opt.days}
                      type="button"
                      onClick={() => setFormFrequencyDays(opt.days)}
                      className={`py-2 px-2 rounded-xl border text-xs font-bold cursor-pointer ${
                        formFrequencyDays === opt.days
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                          : 'bg-zinc-950 border-white/10 text-zinc-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={formFrequencyDays}
                    onChange={(e) => setFormFrequencyDays(Number(e.target.value) || 15)}
                    title="Días personalizados"
                    className="px-2.5 py-2 rounded-xl bg-zinc-950 border border-white/10 text-xs text-white text-center font-bold"
                  />
                </div>
              </div>

              {/* Próxima visita + qué servicio toca */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Próxima visita</label>
                  <input
                    type="date"
                    value={formNextVisitDate}
                    onChange={(e) => setFormNextVisitDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">¿Qué servicio toca?</label>
                  <select
                    value={formNextVisitType}
                    onChange={(e) => setFormNextVisitType(e.target.value as MaintenanceVisitType)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  >
                    <option value="full">Lavado Full</option>
                    <option value="exterior">Mantenimiento Exterior</option>
                    <option value="personalizado">Personalizado / Flota</option>
                  </select>
                </div>
              </div>

              {/* Plan + Precio mensual */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Nombre del plan</label>
                  <input
                    type="text"
                    value={formPlanLabel}
                    onChange={(e) => setFormPlanLabel(e.target.value)}
                    placeholder="Abono Mensual (1 Full + 1 Exterior)"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Valor mensual ($ ARS)</label>
                  <input
                    type="number"
                    min={0}
                    value={formMonthlyPrice}
                    onChange={(e) => setFormMonthlyPrice(e.target.value)}
                    placeholder="60000"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white font-bold"
                  />
                </div>
              </div>

              {/* Notas */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-zinc-400 uppercase">Notas útiles</label>
                <input
                  type="text"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Ej: Canilla en el garage, avisar 15 min antes, Factura C a fin de mes"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setClientModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-zinc-300 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wide cursor-pointer"
                >
                  {editingClientId ? 'Guardar cambios' : 'Guardar cliente'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: REGISTRAR VISITA ==================== */}
      {visitTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-3xl bg-zinc-900 border border-emerald-500/35 p-5 sm:p-6 my-auto space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-lg font-display font-black text-white">Registrar visita</h3>
                <p className="text-xs text-emerald-400 font-semibold">{visitTarget.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setVisitTarget(null)}
                className="p-2 rounded-xl bg-zinc-950 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmVisit} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Fecha realizada</label>
                  <input
                    type="date"
                    value={visitDate}
                    onChange={(e) => {
                      const d = e.target.value;
                      setVisitDate(d);
                      if (d) setVisitNextDate(addDaysIso(d, visitTarget.frequencyDays || 15));
                    }}
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-sm text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Servicio realizado</label>
                  <select
                    value={visitType}
                    onChange={(e) => {
                      const t = e.target.value as MaintenanceVisitType;
                      setVisitType(t);
                      if (t === 'full') setVisitNextType('exterior');
                      else if (t === 'exterior') setVisitNextType('full');
                    }}
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-sm text-white"
                  >
                    <option value="full">Lavado Full</option>
                    <option value="exterior">Mantenimiento Exterior</option>
                    <option value="personalizado">Personalizado</option>
                  </select>
                </div>
              </div>

              {visitType === 'personalizado' && (
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Detalle del servicio</label>
                  <input
                    type="text"
                    value={visitCustomLabel}
                    onChange={(e) => setVisitCustomLabel(e.target.value)}
                    placeholder="Ej: 4 Exteriores en playa + 1 Full"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-sm text-white"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Patente(s)</label>
                  <input
                    type="text"
                    value={visitPlate}
                    onChange={(e) => setVisitPlate(e.target.value.toUpperCase())}
                    placeholder="Ej: AF 123 CD"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-sm text-white font-mono uppercase"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-zinc-400 uppercase">Monto cobrado (opc.)</label>
                  <input
                    type="number"
                    min={0}
                    value={visitAmount}
                    onChange={(e) => setVisitAmount(e.target.value)}
                    placeholder="Ej: 25000"
                    className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-sm text-white"
                  />
                </div>
              </div>

              {Number(visitAmount) > 0 && (
                <label className="flex items-center gap-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-3.5 py-2.5 text-xs text-emerald-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={visitAddToCaja}
                    onChange={(e) => setVisitAddToCaja(e.target.checked)}
                    className="accent-emerald-500 w-4 h-4"
                  />
                  <span>Cargar también {formatARS(Number(visitAmount))} como ingreso en Caja</span>
                </label>
              )}

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-zinc-400 uppercase">Observaciones (opcional)</label>
                <input
                  type="text"
                  value={visitNotes}
                  onChange={(e) => setVisitNotes(e.target.value)}
                  placeholder="Ej: Quedó impecable, próxima pide techo"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-sm text-white"
                />
              </div>

              {/* Automatic Next Visit Box */}
              <div className="rounded-2xl bg-zinc-950 border border-white/10 p-3.5 space-y-2.5">
                <div className="text-[11px] font-black uppercase tracking-wider text-emerald-400">
                  Próxima visita automática (+{visitTarget.frequencyDays || 15} días)
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <input
                    type="date"
                    value={visitNextDate}
                    onChange={(e) => setVisitNextDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-white/10 text-xs text-white"
                  />
                  <select
                    value={visitNextType}
                    onChange={(e) => setVisitNextType(e.target.value as MaintenanceVisitType)}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-white/10 text-xs text-white"
                  >
                    <option value="full">Lavado Full</option>
                    <option value="exterior">Mantenimiento Exterior</option>
                    <option value="personalizado">Personalizado</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setVisitTarget(null)}
                  className="px-4 py-2.5 rounded-xl bg-zinc-950 border border-white/10 text-zinc-300 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wide cursor-pointer"
                >
                  Confirmar visita
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
