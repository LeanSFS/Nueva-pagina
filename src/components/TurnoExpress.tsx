/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Home,
  MapPin,
  Check,
  Clock,
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  Loader2,
  Sparkles,
  CheckCircle2,
  ChevronDown,
  X,
} from 'lucide-react';
import { VehicleType } from '../types.ts';
import {
  AvailabilitySnapshot,
  BookingModality,
  BookingReceipt,
  CatalogSnapshot,
  TALLER_SHORT_ADDRESS,
  buildBookingReceipt,
  calculateBookingDurationMinutes,
  calculateBookingPricing,
  computeCalendarDaysFromSnapshot,
  computeRequiredBlockedSlots,
  formatARS,
  formatDuration,
  generateIdempotencyKey,
  getInitialCatalogSync,
  getServicePriceForVehicle,
  resolveDomicilioBufferMinutes,
  resolveDomicilioViatico,
} from '../services/bookingEngine.ts';
import { SlotCalendarPicker } from './SlotCalendarPicker.tsx';
import { BookingReceiptCard } from './BookingReceiptCard.tsx';

interface TurnoExpressProps {
  onBack?: () => void;
}

const DRAFT_KEY = 'lys_express_draft_v2';

interface ExpressDraft {
  modalidad: BookingModality;
  vehicle: VehicleType;
  selectedServices: string[];
  selectedDateStr: string;
  selectedTime: string | null;
  clientName: string;
  clientPhone: string;
  domicilioAddress: string;
  domicilioNotes: string;
  domicilioHasWaterAndPower: boolean;
  tallerLocationConfirmed: boolean;
}

function readInitialModalityFromUrl(): BookingModality | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const mod = (params.get('modalidad') || '').toLowerCase();
    if (mod === 'domicilio' || params.get('domicilio') === '1' || window.location.hash.toLowerCase().includes('domicilio')) {
      return 'domicilio';
    }
    if (mod === 'taller') return 'taller';
  } catch {}
  return null;
}

function readDraft(): Partial<ExpressDraft> | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<ExpressDraft>;
  } catch {
    return null;
  }
}

export const TurnoExpress: React.FC<TurnoExpressProps> = ({ onBack }) => {
  const initialCatalog = useMemo(() => getInitialCatalogSync(), []);
  const [catalog, setCatalog] = useState<CatalogSnapshot>(initialCatalog);

  const urlModality = useMemo(() => readInitialModalityFromUrl(), []);
  const savedDraft = useMemo(() => readDraft(), []);

  // Modality is chosen FIRST. URL param (?modalidad=domicilio) pre-selects domicilio clearly;
  // on normal entry, location confirmation always starts false.
  const [modalidad, setModalidad] = useState<BookingModality>(() => {
    if (urlModality) return urlModality;
    if (savedDraft?.modalidad === 'domicilio' || savedDraft?.modalidad === 'taller') {
      return savedDraft.modalidad;
    }
    return initialCatalog.domicilioConfig.enabled ? 'domicilio' : 'taller';
  });

  const [vehicle, setVehicle] = useState<VehicleType>(savedDraft?.vehicle || 'auto');
  const [selectedServices, setSelectedServices] = useState<string[]>(
    Array.isArray(savedDraft?.selectedServices) && savedDraft!.selectedServices.length > 0
      ? savedDraft!.selectedServices
      : ['lavado_exterior', 'detallado_interior']
  );

  const [selectedDateStr, setSelectedDateStr] = useState<string>(savedDraft?.selectedDateStr || '');
  const [selectedTime, setSelectedTime] = useState<string | null>(savedDraft?.selectedTime || null);

  const [clientName, setClientName] = useState<string>(savedDraft?.clientName || '');
  const [clientPhone, setClientPhone] = useState<string>(savedDraft?.clientPhone || '');
  const [domicilioAddress, setDomicilioAddress] = useState<string>(savedDraft?.domicilioAddress || '');
  const [domicilioNotes, setDomicilioNotes] = useState<string>(savedDraft?.domicilioNotes || '');
  const [domicilioHasWaterAndPower, setDomicilioHasWaterAndPower] = useState<boolean>(
    Boolean(savedDraft?.domicilioHasWaterAndPower)
  );
  const [tallerLocationConfirmed, setTallerLocationConfirmed] = useState<boolean>(
    Boolean(savedDraft?.tallerLocationConfirmed)
  );

  const [availability, setAvailability] = useState<AvailabilitySnapshot | null>(null);
  const [isLoadingSlots, setIsLoadingSlots] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<BookingReceipt | null>(null);

  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const calendarSectionRef = useRef<HTMLDivElement | null>(null);
  const clientDataSectionRef = useRef<HTMLDivElement | null>(null);

  const resetIdempotencyKey = useCallback(() => {
    idempotencyKeyRef.current = generateIdempotencyKey();
  }, []);

  // Load live catalog & bounded 15-day availability in parallel AFTER first paint
  useEffect(() => {
    let active = true;
    let unsubAvailability: (() => void) | null = null;
    setIsLoadingSlots(true);

    Promise.all([
      import('../services/catalogCache.ts'),
      import('../services/availabilityService.ts'),
    ])
      .then(([catalogMod, availabilityMod]) => {
        if (!active) return;
        catalogMod.loadCatalog(false).then((snap) => {
          if (!active) return;
          setCatalog(snap);
          if (!snap.domicilioConfig.enabled && modalidad === 'domicilio') {
            setModalidad('taller');
          }
        });
        unsubAvailability = availabilityMod.subscribeAvailability(
          (snap) => {
            if (!active) return;
            setAvailability(snap);
            setIsLoadingSlots(false);
          },
          { enablePolling: true, immediateFetch: true }
        );
      })
      .catch(() => {
        if (active) setIsLoadingSlots(false);
      });

    const onCatalogUpdated = () => {
      import('../services/catalogCache.ts')
        .then((mod) => mod.loadCatalog(true))
        .then((snap) => {
          if (active) setCatalog(snap);
        })
        .catch(() => null);
    };
    window.addEventListener('lys_catalog_updated', onCatalogUpdated);

    return () => {
      active = false;
      window.removeEventListener('lys_catalog_updated', onCatalogUpdated);
      if (unsubAvailability) unsubAvailability();
    };
  }, []);

  // Persist draft in sessionStorage so returning from WhatsApp or app switch never loses inputs
  useEffect(() => {
    try {
      const draft: ExpressDraft = {
        modalidad,
        vehicle,
        selectedServices,
        selectedDateStr,
        selectedTime,
        clientName,
        clientPhone,
        domicilioAddress,
        domicilioNotes,
        domicilioHasWaterAndPower,
        tallerLocationConfirmed,
      };
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [
    modalidad,
    vehicle,
    selectedServices,
    selectedDateStr,
    selectedTime,
    clientName,
    clientPhone,
    domicilioAddress,
    domicilioNotes,
    domicilioHasWaterAndPower,
    tallerLocationConfirmed,
  ]);

  const visibleServices = useMemo(
    () => catalog.services.filter((s) => !s.isHidden),
    [catalog.services]
  );

  const exteriorSrv = useMemo(
    () => visibleServices.find((s) => s.id === 'lavado_exterior') || null,
    [visibleServices]
  );
  const interiorSrv = useMemo(
    () => visibleServices.find((s) => s.id === 'detallado_interior') || null,
    [visibleServices]
  );
  const additionalServices = useMemo(
    () =>
      visibleServices.filter(
        (s) => s.id !== 'lavado_exterior' && s.id !== 'detallado_interior'
      ),
    [visibleServices]
  );

  const pricing = useMemo(
    () =>
      calculateBookingPricing({
        selectedServiceIds: selectedServices,
        vehicle,
        services: catalog.services,
        modalidad,
        domicilioConfig: catalog.domicilioConfig,
      }),
    [selectedServices, vehicle, catalog.services, modalidad, catalog.domicilioConfig]
  );

  const workDurationMinutes = useMemo(
    () => calculateBookingDurationMinutes(selectedServices, catalog.services),
    [selectedServices, catalog.services]
  );

  const calendarDays = useMemo(
    () =>
      computeCalendarDaysFromSnapshot({
        snapshot: availability,
        workDurationMinutes,
        modalidad,
        domicilioConfig: catalog.domicilioConfig,
      }),
    [availability, workDurationMinutes, modalidad, catalog.domicilioConfig]
  );

  // Auto-select first day with available slots when none is chosen
  useEffect(() => {
    if (!calendarDays.length) return;
    const current = calendarDays.find((d) => d.str === selectedDateStr);
    if (!current || current.slotsCount === 0) {
      const firstOpen = calendarDays.find((d) => d.slotsCount > 0);
      if (firstOpen) {
        setSelectedDateStr(firstOpen.str);
        setSelectedTime(null);
      }
    } else if (selectedTime && !current.slots.includes(selectedTime)) {
      setSelectedTime(null);
    }
  }, [calendarDays, selectedDateStr, selectedTime]);

  const handleModalityChange = useCallback(
    (next: BookingModality) => {
      setModalidad(next);
      setSelectedTime(null);
      setConflictMessage(null);
      setSubmitError(null);
      resetIdempotencyKey();
    },
    [resetIdempotencyKey]
  );

  const handleVehicleSelect = useCallback(
    (vId: VehicleType) => {
      setVehicle(vId);
      setSubmitError(null);
      resetIdempotencyKey();
    },
    [resetIdempotencyKey]
  );

  const handleToggleService = useCallback(
    (serviceId: string) => {
      setSelectedServices((prev) => {
        const exists = prev.includes(serviceId);
        let next = exists ? prev.filter((id) => id !== serviceId) : [...prev, serviceId];
        if (!exists && serviceId === 'tapizados_tela') {
          next = next.filter((id) => id !== 'tapizados_cuero');
        } else if (!exists && serviceId === 'tapizados_cuero') {
          next = next.filter((id) => id !== 'tapizados_tela');
        }
        return next;
      });
      setSelectedTime(null);
      setConflictMessage(null);
      setSubmitError(null);
      resetIdempotencyKey();
    },
    [resetIdempotencyKey]
  );

  const handleSelectDate = useCallback(
    (dateIso: string) => {
      setSelectedDateStr(dateIso);
      setSelectedTime(null);
      setConflictMessage(null);
      setSubmitError(null);
      resetIdempotencyKey();
    },
    [resetIdempotencyKey]
  );

  const handleSelectTime = useCallback(
    (time: string) => {
      setSelectedTime(time);
      setConflictMessage(null);
      setSubmitError(null);
      resetIdempotencyKey();
    },
    [resetIdempotencyKey]
  );

  const handleRetrySlots = useCallback(async () => {
    setIsLoadingSlots(true);
    try {
      const { fetchAvailabilitySnapshot } = await import('../services/availabilityService.ts');
      await fetchAvailabilitySnapshot(true);
    } finally {
      setIsLoadingSlots(false);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSubmitError(null);
    setConflictMessage(null);

    if (selectedServices.length === 0) {
      setSubmitError('Elegí al menos un servicio para continuar.');
      return;
    }
    if (!selectedDateStr || !selectedTime) {
      setSubmitError('Elegí un día y un horario disponible.');
      calendarSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!clientName.trim()) {
      setSubmitError('Ingresá tu nombre para registrar el turno.');
      return;
    }
    const cleanPhone = clientPhone.replace(/\D/g, '');
    if (cleanPhone.length < 8) {
      setSubmitError('Ingresá un número de WhatsApp válido (con código de área).');
      return;
    }
    if (modalidad === 'domicilio') {
      if (domicilioAddress.trim().length < 5) {
        setSubmitError('Ingresá la dirección completa en Cipolletti donde lavamos tu vehículo.');
        return;
      }
      if (!domicilioHasWaterAndPower) {
        setSubmitError('Confirmá que contás con canilla y enchufe disponibles en el domicilio.');
        return;
      }
    } else if (!tallerLocationConfirmed) {
      setSubmitError(`Confirmá que traés el vehículo a nuestro domicilio en ${TALLER_SHORT_ADDRESS}.`);
      return;
    }

    const bufferMinutes = resolveDomicilioBufferMinutes(modalidad, catalog.domicilioConfig);
    const blockedSlots = computeRequiredBlockedSlots({
      dateIso: selectedDateStr,
      startHour: selectedTime,
      workDurationMinutes,
      bufferMinutes,
    });

    if (!blockedSlots) {
      setConflictMessage(
        'La duración de este servicio excede el horario de cierre en ese bloque. Elegí otro horario.'
      );
      setSelectedTime(null);
      calendarSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const vehicleObj = catalog.vehicles.find((v) => v.id === vehicle);
    const vehicleName = vehicleObj?.name || vehicle;
    const viatico = resolveDomicilioViatico(modalidad, catalog.domicilioConfig);
    const finalAddress = modalidad === 'domicilio' ? domicilioAddress.trim() : TALLER_SHORT_ADDRESS;

    setIsSubmitting(true);
    try {
      const { createBooking } = await import('../services/availabilityService.ts');
      const result = await createBooking({
        fecha: selectedDateStr,
        hora: selectedTime,
        tipo: vehicleName,
        servicio: pricing.serviceLabel,
        nombre: clientName.trim(),
        telefono: clientPhone.trim(),
        direccion: finalAddress,
        blockedSlots,
        modalidad,
        recargoDomicilio: viatico,
        precioTotal: pricing.totalPrice, // Strictly numeric!
        indicacionesDomicilio: modalidad === 'domicilio' ? domicilioNotes.trim() : undefined,
        cumpleRequisitosDomicilio: modalidad === 'domicilio' ? domicilioHasWaterAndPower : undefined,
        idempotencyKey: idempotencyKeyRef.current,
      });

      if (!result.ok || !result.booking) {
        if (result.conflict) {
          setConflictMessage(
            result.error || 'Ese horario acaba de ser reservado. Elegí otro disponible.'
          );
          setSelectedTime(null);
          resetIdempotencyKey();
          calendarSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          setSubmitError(
            result.error || 'Error de conexión al guardar la reserva. Tus datos siguen cargados para reintentar.'
          );
        }
        return;
      }

      const builtReceipt = buildBookingReceipt(result.booking, {
        whatsappPhone: catalog.domicilioConfig.whatsappHelpPhone,
        durationMinutes: workDurationMinutes,
      });
      setReceipt(builtReceipt);
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {}
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNewBooking = () => {
    setReceipt(null);
    setSelectedTime(null);
    setSubmitError(null);
    setConflictMessage(null);
    resetIdempotencyKey();
  };

  const handleGoHome = () => {
    if (onBack) {
      onBack();
    } else {
      window.location.href = '/';
    }
  };

  const configuredViatico = resolveDomicilioViatico('domicilio', catalog.domicilioConfig);

  const hasExterior = selectedServices.includes('lavado_exterior');
  const hasInterior = selectedServices.includes('detallado_interior');
  const comboFullActive = Boolean(hasExterior && hasInterior && exteriorSrv && interiorSrv);
  const comboRawSum = useMemo(() => {
    if (!exteriorSrv || !interiorSrv) return 0;
    return getServicePriceForVehicle(exteriorSrv, vehicle) + getServicePriceForVehicle(interiorSrv, vehicle);
  }, [vehicle, exteriorSrv, interiorSrv]);
  const comboFinalPrice = comboRawSum;

  const renderServiceRow = (srv: CatalogSnapshot['services'][number]) => {
    const checked = selectedServices.includes(srv.id);
    const srvPrice = getServicePriceForVehicle(srv, vehicle);
    const showComboHint =
      (srv.id === 'lavado_exterior' && hasInterior && !hasExterior) ||
      (srv.id === 'detallado_interior' && hasExterior && !hasInterior);

    return (
      <button
        key={srv.id}
        type="button"
        onClick={() => handleToggleService(srv.id)}
        aria-pressed={checked}
        className={`w-full p-3.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
          checked
            ? 'bg-emerald-500/12 border-emerald-500/60 text-white'
            : showComboHint
              ? 'bg-zinc-900/85 border-emerald-500/35 text-zinc-100 hover:border-emerald-400'
              : 'bg-zinc-900/70 border-white/[0.08] text-zinc-200 hover:border-white/20'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
              checked
                ? 'bg-emerald-500 border-emerald-400 text-zinc-950'
                : 'border-zinc-600'
            }`}
          >
            {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
          </span>
          <div className="min-w-0">
            <div className="font-bold text-sm leading-tight">{srv.name}</div>
            <div className="text-[11px] text-zinc-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span>{formatDuration(srv.duration || 60)}</span>
              {showComboHint && (
                <span className="text-emerald-400 font-semibold">· Sumalo para Combo Full</span>
              )}
            </div>
          </div>
        </div>
        <span className="font-display font-black text-sm text-emerald-300 shrink-0">
          {formatARS(srvPrice)}
        </span>
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-[#060606] text-white font-sans antialiased pb-28">
      {/* Compact Header */}
      <header className="sticky top-0 z-30 bg-[#060606]/95 border-b border-white/[0.08]">
        <div className="max-w-2xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleGoHome}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-300 hover:text-white py-1.5 px-2.5 rounded-lg hover:bg-white/5 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Inicio</span>
          </button>

          <picture>
            <source
              type="image/webp"
              srcSet="/logo-nav-1x.webp 1x, /logo-nav-2x.webp 2x, /logo-nav-3x.webp 3x"
            />
            <img
              src="/logo-nav.png"
              alt="LyS Lavados"
              width={98}
              height={56}
              className="h-9 w-auto object-contain"
            />
          </picture>

          <span className="text-[11px] font-black uppercase tracking-wider text-emerald-400">
            Turno Express
          </span>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-5 space-y-6">
        {receipt ? (
          <BookingReceiptCard
            receipt={receipt}
            onNewBooking={handleNewBooking}
            onGoHome={handleGoHome}
          />
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6" noValidate>
            {/* Title */}
            <div>
              <h1 className="text-2xl sm:text-3xl font-display font-black tracking-tight text-white">
                Sacá tu turno en 1 minuto
              </h1>
              <p className="text-xs sm:text-sm text-zinc-400 mt-1">
                Elegí modalidad, servicio y horario real disponible. Precio visible al instante.
              </p>
            </div>

            {/* 1. MODALIDAD AL PRINCIPIO */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
                  1. ¿Dónde querés el servicio?
                </h2>
                {urlModality === 'domicilio' && modalidad === 'domicilio' && (
                  <span className="text-[11px] font-semibold text-emerald-300">
                    A domicilio seleccionado
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {catalog.domicilioConfig.enabled && (
                  <button
                    type="button"
                    onClick={() => handleModalityChange('domicilio')}
                    aria-pressed={modalidad === 'domicilio'}
                    className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                      modalidad === 'domicilio'
                        ? 'bg-emerald-500/15 border-emerald-400 text-white'
                        : 'bg-zinc-900/90 border-white/10 text-zinc-200 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Home className="w-5 h-5 text-emerald-400 shrink-0" />
                        <span className="font-display font-black text-sm sm:text-base">
                          Quiero que vengan a mi domicilio
                        </span>
                      </div>
                      {modalidad === 'domicilio' && (
                        <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-zinc-300 mt-1.5 leading-snug">
                      Cipolletti · Llevamos máquinas y productos (necesitás canilla y enchufe).{' '}
                      <strong className="text-emerald-300">
                        {configuredViatico === 0
                          ? 'Viático $0 (bonificado)'
                          : `Viático ${formatARS(configuredViatico)}`}
                      </strong>
                    </p>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleModalityChange('taller')}
                  aria-pressed={modalidad === 'taller'}
                  className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                    modalidad === 'taller'
                      ? 'bg-emerald-500/15 border-emerald-400 text-white'
                      : 'bg-zinc-900/90 border-white/10 text-zinc-200 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MapPin className="w-5 h-5 text-emerald-400 shrink-0" />
                      <span className="font-display font-black text-sm sm:text-base">
                        Lo traigo a su domicilio
                      </span>
                    </div>
                    {modalidad === 'taller' && (
                      <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-zinc-300 mt-1.5 leading-snug">
                    Nuestro domicilio en {TALLER_SHORT_ADDRESS} · Sin recargo de traslado.
                  </p>
                </button>
              </div>
            </section>

            {/* 2. VEHÍCULO */}
            <section className="space-y-2.5">
              <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
                2. Tipo de vehículo
              </h2>
              <div className="grid grid-cols-3 gap-2">
                {catalog.vehicles.map((v) => {
                  const active = vehicle === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => handleVehicleSelect(v.id as VehicleType)}
                      aria-pressed={active}
                      className={`p-3 rounded-xl border text-center transition-colors cursor-pointer ${
                        active
                          ? 'bg-emerald-500 border-emerald-400 text-zinc-950 font-black'
                          : 'bg-zinc-900 border-white/10 text-white hover:border-white/25'
                      }`}
                    >
                      <span className="text-xl block leading-none">{v.icon}</span>
                      <span className="text-xs font-bold block mt-1.5 leading-tight">{v.name}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. SERVICIOS (Deduplicated + Combo Lavado Full Merge Animation) */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
                  3. Servicios
                </h2>
                <span className="text-[11px] text-zinc-400">Exterior + Interior = Combo Full</span>
              </div>

              <div className="space-y-2">
                {comboFullActive ? (
                  <>
                    <div className="animate-combo-merge rounded-2xl bg-gradient-to-br from-emerald-500/20 via-emerald-500/10 to-zinc-900 border-2 border-emerald-400 p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase tracking-wider text-emerald-300">
                              <Sparkles className="w-3.5 h-3.5" />
                              Combo Lavado Full
                            </span>
                            <span className="text-[10px] font-black px-2 py-0.5 rounded-md bg-emerald-500 text-zinc-950">
                              PACK COMPLETO
                            </span>
                          </div>
                          <p className="text-xs text-zinc-200 leading-snug">
                            Lavado Exterior + Detallado Interior unidos en un solo pack.
                          </p>
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-200 font-semibold">
                            <Clock className="w-3 h-3" />2 hs aprox.
                          </span>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="font-display font-black text-lg text-emerald-400">
                            {formatARS(comboFinalPrice)}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1 border-t border-emerald-400/20">
                        <button
                          type="button"
                          onClick={() => handleToggleService('lavado_exterior')}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200 bg-zinc-950/70 hover:bg-zinc-900 border border-white/10 px-2.5 py-1 rounded-lg cursor-pointer"
                        >
                          <X className="w-3 h-3 text-zinc-400" />
                          Quitar Exterior
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleService('detallado_interior')}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200 bg-zinc-950/70 hover:bg-zinc-900 border border-white/10 px-2.5 py-1 rounded-lg cursor-pointer"
                        >
                          <X className="w-3 h-3 text-zinc-400" />
                          Quitar Interior
                        </button>
                      </div>
                    </div>

                    {additionalServices.length > 0 && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200">
                        <span className="font-semibold">
                          ¡Combo activado! Podés sumar servicios adicionales abajo
                        </span>
                        <ChevronDown className="w-4 h-4 text-emerald-400 animate-nudge-down shrink-0" />
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {exteriorSrv && renderServiceRow(exteriorSrv)}
                    {interiorSrv && renderServiceRow(interiorSrv)}
                  </>
                )}

                {additionalServices.map((srv) => renderServiceRow(srv))}
              </div>
            </section>

            {/* 4. FECHA Y HORA */}
            <section ref={calendarSectionRef} className="space-y-2.5 scroll-mt-16">
              <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
                4. Día y horario disponible
              </h2>
              <SlotCalendarPicker
                snapshot={availability}
                isLoading={isLoadingSlots}
                workDurationMinutes={workDurationMinutes}
                modalidad={modalidad}
                domicilioConfig={catalog.domicilioConfig}
                selectedDateStr={selectedDateStr}
                selectedTime={selectedTime}
                onSelectDate={handleSelectDate}
                onSelectTime={handleSelectTime}
                onRetry={handleRetrySlots}
                conflictMessage={conflictMessage}
              />
            </section>

            {/* 5. TUS DATOS */}
            <section ref={clientDataSectionRef} className="space-y-3 scroll-mt-16">
              <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
                5. Tus datos para confirmar
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="exp-name" className="block text-xs font-bold text-zinc-300 mb-1">
                    Nombre y apellido
                  </label>
                  <input
                    id="exp-name"
                    type="text"
                    autoComplete="name"
                    required
                    value={clientName}
                    onChange={(e) => {
                      setClientName(e.target.value);
                      resetIdempotencyKey();
                    }}
                    placeholder="Ej: Martín Pérez"
                    className="w-full px-3.5 py-3 rounded-xl bg-zinc-900 border border-white/10 focus:border-emerald-400 outline-none text-sm text-white placeholder:text-zinc-500"
                  />
                </div>
                <div>
                  <label htmlFor="exp-phone" className="block text-xs font-bold text-zinc-300 mb-1">
                    WhatsApp
                  </label>
                  <input
                    id="exp-phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    required
                    value={clientPhone}
                    onChange={(e) => {
                      setClientPhone(e.target.value);
                      resetIdempotencyKey();
                    }}
                    placeholder="Ej: 299 512 3456"
                    className="w-full px-3.5 py-3 rounded-xl bg-zinc-900 border border-white/10 focus:border-emerald-400 outline-none text-sm text-white placeholder:text-zinc-500"
                  />
                </div>
              </div>

              {modalidad === 'domicilio' ? (
                <div className="space-y-3 rounded-2xl bg-zinc-900/70 border border-white/10 p-4">
                  <div>
                    <label htmlFor="exp-addr" className="block text-xs font-bold text-zinc-300 mb-1">
                      Dirección en Cipolletti (calle y altura)
                    </label>
                    <input
                      id="exp-addr"
                      type="text"
                      autoComplete="street-address"
                      required
                      value={domicilioAddress}
                      onChange={(e) => {
                        setDomicilioAddress(e.target.value);
                        resetIdempotencyKey();
                      }}
                      placeholder="Ej: Roca 450, barrio Centro"
                      className="w-full px-3.5 py-3 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-400 outline-none text-sm text-white placeholder:text-zinc-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="exp-notes" className="block text-xs font-bold text-zinc-300 mb-1">
                      Referencias o indicaciones (opcional)
                    </label>
                    <input
                      id="exp-notes"
                      type="text"
                      value={domicilioNotes}
                      onChange={(e) => setDomicilioNotes(e.target.value)}
                      placeholder="Ej: Portón negro, casa de dos pisos"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-400 outline-none text-sm text-white placeholder:text-zinc-500"
                    />
                  </div>
                  <label className="flex items-start gap-2.5 text-xs text-zinc-200 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={domicilioHasWaterAndPower}
                      onChange={(e) => setDomicilioHasWaterAndPower(e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-emerald-500 rounded shrink-0"
                    />
                    <span>
                      Confirmo que hay <strong>canilla de agua y enchufe</strong> cerca del vehículo (nosotros llevamos máquinas y productos).
                    </span>
                  </label>
                </div>
              ) : (
                <label className="flex items-start gap-3 p-4 rounded-2xl bg-zinc-900/70 border border-white/10 text-xs text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tallerLocationConfirmed}
                    onChange={(e) => setTallerLocationConfirmed(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-emerald-500 rounded shrink-0"
                  />
                  <span>
                    <strong className="text-white flex items-center gap-1 mb-0.5">
                      <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                      Confirmo que llevo el vehículo a su domicilio en {TALLER_SHORT_ADDRESS}
                    </strong>
                    Si preferís que vayamos a tu casa, podés cambiarlo arriba sin perder lo elegido.
                  </span>
                </label>
              )}
            </section>

            {/* Error Banner */}
            {submitError && (
              <div
                role="alert"
                className="rounded-xl bg-rose-500/15 border border-rose-500/40 p-3.5 text-sm text-rose-200 flex items-start gap-2.5"
              >
                <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            {/* Submit Button */}
            <div className="pt-1">
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-4 px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-zinc-950 font-display font-black text-base uppercase tracking-wide flex items-center justify-center gap-2 transition-colors shadow-lg shadow-emerald-500/20 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    Verificando horario y reservando...
                  </>
                ) : (
                  <>Confirmar turno · {formatARS(pricing.totalPrice)}</>
                )}
              </button>
              <p className="text-[11px] text-zinc-400 text-center mt-2">
                Revalidamos el horario al confirmar para evitar turnos duplicados.
              </p>
            </div>
          </form>
        )}
      </main>

      {/* Compact Mobile-First Floating Total + Siguiente Bar */}
      {!receipt && selectedServices.length > 0 && (
        <div className="fixed bottom-3 inset-x-3 z-40 max-w-2xl mx-auto">
          <div className="rounded-2xl bg-zinc-950/95 border border-emerald-500/40 px-3.5 py-2.5 shadow-[0_10px_30px_rgba(0,0,0,0.85)] flex items-center justify-between gap-3">
            <div className="min-w-0 leading-tight">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                <span>Total</span>
                <span>·</span>
                <span>{formatDuration(workDurationMinutes)}</span>
                {modalidad === 'domicilio' && pricing.viatico > 0 && (
                  <span className="text-emerald-300">· c/ viático</span>
                )}
              </div>
              <div className="text-lg font-display font-black text-emerald-400 leading-tight">
                {formatARS(pricing.totalPrice)}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                if (!selectedTime) {
                  calendarSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                } else {
                  clientDataSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
              }}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] text-zinc-950 font-display font-black text-sm uppercase tracking-wide inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              Siguiente
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
export default TurnoExpress;
