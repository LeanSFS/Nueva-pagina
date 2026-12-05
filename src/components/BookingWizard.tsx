/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Home,
  MapPin,
  Check,
  CheckCircle2,
  Clock,
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  Loader2,
  Sparkles,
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
  getServicePriceForVehicle,
  resolveDomicilioBufferMinutes,
  resolveDomicilioViatico,
} from '../services/bookingEngine.ts';
import { SlotCalendarPicker } from './SlotCalendarPicker.tsx';
import { BookingReceiptCard } from './BookingReceiptCard.tsx';

interface BookingWizardProps {
  catalog: CatalogSnapshot;
  initialModality?: BookingModality;
  preselectedServiceIds?: string[];
  onClose: () => void;
}

const WIZARD_DRAFT_KEY = 'lys_cotizador_draft_v2';

interface WizardDraft {
  step: number;
  modalidad: BookingModality;
  vehicle: VehicleType | null;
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

function readWizardDraft(): Partial<WizardDraft> | null {
  try {
    const raw = sessionStorage.getItem(WIZARD_DRAFT_KEY);
    return raw ? (JSON.parse(raw) as Partial<WizardDraft>) : null;
  } catch {
    return null;
  }
}

export const BookingWizard: React.FC<BookingWizardProps> = ({
  catalog,
  initialModality,
  preselectedServiceIds,
  onClose,
}) => {
  const savedDraft = useMemo(() => readWizardDraft(), []);

  const [step, setStep] = useState<number>(() => {
    if (preselectedServiceIds && preselectedServiceIds.length > 0) return 1;
    return savedDraft?.step && savedDraft.step >= 1 && savedDraft.step <= 4 ? savedDraft.step : 1;
  });

  const [modalidad, setModalidad] = useState<BookingModality>(() => {
    if (initialModality) return initialModality;
    if (savedDraft?.modalidad === 'domicilio' || savedDraft?.modalidad === 'taller') {
      return savedDraft.modalidad;
    }
    return catalog.domicilioConfig.enabled ? 'domicilio' : 'taller';
  });

  const [vehicle, setVehicle] = useState<VehicleType | null>(savedDraft?.vehicle || null);
  const [selectedServices, setSelectedServices] = useState<string[]>(
    preselectedServiceIds && preselectedServiceIds.length > 0
      ? preselectedServiceIds
      : Array.isArray(savedDraft?.selectedServices)
        ? savedDraft!.selectedServices
        : []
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
  // NEVER pre-accept location on normal entry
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
  const resetIdempotencyKey = useCallback(() => {
    idempotencyKeyRef.current = generateIdempotencyKey();
  }, []);

  // Sync with shared availability cache asynchronously (polling active only while wizard is open & tab visible)
  useEffect(() => {
    let active = true;
    let unsub: (() => void) | null = null;
    setIsLoadingSlots(true);

    import('../services/availabilityService.ts')
      .then((mod) => {
        if (!active) return;
        unsub = mod.subscribeAvailability(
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

    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, []);

  // Preserve form state across back steps and app switches (e.g. returning from WhatsApp)
  useEffect(() => {
    try {
      const draft: WizardDraft = {
        step,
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
      sessionStorage.setItem(WIZARD_DRAFT_KEY, JSON.stringify(draft));
    } catch {}
  }, [
    step,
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

  // Auto-select first open day when entering Step 3 so time slots appear immediately
  useEffect(() => {
    if (step !== 3 || !calendarDays.length) return;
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
  }, [step, calendarDays, selectedDateStr, selectedTime]);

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
      resetIdempotencyKey();
    },
    [resetIdempotencyKey]
  );

  const handleSelectTime = useCallback(
    (time: string) => {
      setSelectedTime(time);
      setConflictMessage(null);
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

  const handleConfirmBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSubmitError(null);
    setConflictMessage(null);

    if (!vehicle || selectedServices.length === 0 || !selectedDateStr || !selectedTime) {
      setSubmitError('Completá vehículo, servicio, día y horario antes de confirmar.');
      return;
    }
    if (!clientName.trim()) {
      setSubmitError('Ingresá tu nombre.');
      return;
    }
    if (clientPhone.replace(/\D/g, '').length < 8) {
      setSubmitError('Ingresá un número de WhatsApp válido.');
      return;
    }
    if (modalidad === 'domicilio') {
      if (domicilioAddress.trim().length < 5) {
        setSubmitError('Ingresá tu dirección completa en Cipolletti.');
        return;
      }
      if (!domicilioHasWaterAndPower) {
        setSubmitError('Confirmá que contás con canilla y enchufe disponibles.');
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
      setConflictMessage('Ese horario no alcanza para la duración total del servicio. Elegí otro.');
      setSelectedTime(null);
      setStep(3);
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
          setStep(3);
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
        sessionStorage.removeItem(WIZARD_DRAFT_KEY);
      } catch {}
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const configuredViatico = resolveDomicilioViatico('domicilio', catalog.domicilioConfig);

  const hasExterior = selectedServices.includes('lavado_exterior');
  const hasInterior = selectedServices.includes('detallado_interior');
  const comboFullActive = Boolean(hasExterior && hasInterior && exteriorSrv && interiorSrv);
  const comboRawSum = useMemo(() => {
    if (!vehicle || !exteriorSrv || !interiorSrv) return 0;
    return getServicePriceForVehicle(exteriorSrv, vehicle) + getServicePriceForVehicle(interiorSrv, vehicle);
  }, [vehicle, exteriorSrv, interiorSrv]);
  const comboFinalPrice = comboRawSum;

  if (receipt) {
    return (
      <section className="max-w-2xl mx-auto px-4 py-6">
        <BookingReceiptCard
          receipt={receipt}
          onNewBooking={() => {
            setReceipt(null);
            setStep(1);
            setSelectedTime(null);
            resetIdempotencyKey();
          }}
          onGoHome={onClose}
        />
      </section>
    );
  }

  const renderServiceCard = (srv: CatalogSnapshot['services'][number]) => {
    if (!vehicle) return null;
    const checked = selectedServices.includes(srv.id);
    const srvPrice = getServicePriceForVehicle(srv, vehicle);
    const showComboHint =
      (srv.id === 'lavado_exterior' && hasInterior && !hasExterior) ||
      (srv.id === 'detallado_interior' && hasExterior && !hasInterior);

    return (
      <button
        key={srv.id}
        id={srv.id}
        type="button"
        onClick={() => handleToggleService(srv.id)}
        aria-pressed={checked}
        className={`w-full p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
          checked
            ? 'bg-emerald-500/12 border-emerald-400 text-white'
            : showComboHint
              ? 'bg-zinc-900/90 border-emerald-500/35 text-zinc-100 hover:border-emerald-400'
              : 'bg-zinc-900/80 border-white/[0.08] text-zinc-100 hover:border-white/25'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span
              className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                checked
                  ? 'bg-emerald-500 border-emerald-400 text-zinc-950'
                  : 'border-zinc-600'
              }`}
            >
              {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
            </span>
            <div className="min-w-0">
              <div className="font-display font-black text-sm sm:text-base leading-tight">
                {srv.name}
              </div>
              <p className="text-xs text-zinc-400 mt-1 leading-snug">
                {srv.description}
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                <span className="inline-flex items-center gap-1 text-[11px] text-zinc-300">
                  <Clock className="w-3 h-3 text-emerald-400" />
                  {formatDuration(srv.duration || 60)}
                </span>
                {showComboHint && (
                  <span className="text-[11px] font-bold text-emerald-400">
                    · Sumalo para armar el Combo Lavado Full
                  </span>
                )}
              </div>
            </div>
          </div>
          <span className="font-display font-black text-sm sm:text-base text-emerald-400 shrink-0">
            {formatARS(srvPrice)}
          </span>
        </div>
      </button>
    );
  };

  return (
    <section className="max-w-2xl mx-auto px-4 pt-4 pb-28 space-y-5">
      {/* Compact Top Bar + Stepper */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={step === 1 ? onClose : () => setStep((s) => Math.max(1, s - 1))}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-300 hover:text-white py-2 px-3 rounded-xl bg-zinc-900 border border-white/10 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          {step === 1 ? 'Volver' : 'Atrás'}
        </button>

        <div className="flex items-center gap-1.5" aria-label="Progreso de reserva">
          {[1, 2, 3, 4].map((n) => (
            <button
              key={n}
              type="button"
              disabled={n > step}
              onClick={() => n < step && setStep(n)}
              className={`h-2 rounded-full transition-all ${
                n === step
                  ? 'w-7 bg-emerald-400'
                  : n < step
                    ? 'w-4 bg-emerald-500/50 cursor-pointer'
                    : 'w-4 bg-zinc-800'
              }`}
              aria-label={`Paso ${n}`}
            />
          ))}
        </div>

        <span className="text-xs font-bold text-zinc-400">Paso {step}/4</span>
      </div>

      {/* STEP 1: MODALIDAD + VEHÍCULO */}
      {step === 1 && (
        <div className="space-y-5">
          <div className="space-y-2.5">
            <h2 className="text-xl sm:text-2xl font-display font-black text-white">
              1. Elegí modalidad y vehículo
            </h2>
            <p className="text-xs sm:text-sm text-zinc-400">
              Elegí si vamos a tu domicilio o si traés el vehículo a nuestro domicilio.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              {catalog.domicilioConfig.enabled && (
                <button
                  type="button"
                  onClick={() => {
                    setModalidad('domicilio');
                    setSelectedTime(null);
                    resetIdempotencyKey();
                  }}
                  aria-pressed={modalidad === 'domicilio'}
                  className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                    modalidad === 'domicilio'
                      ? 'bg-emerald-500/15 border-emerald-400 text-white'
                      : 'bg-zinc-900 border-white/10 text-zinc-200 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-display font-black text-sm sm:text-base">
                      <Home className="w-5 h-5 text-emerald-400 shrink-0" />
                      Quiero que vengan a mi domicilio
                    </span>
                    {modalidad === 'domicilio' && (
                      <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-zinc-300 mt-1.5 leading-snug">
                    En Cipolletti · Llevamos máquinas y productos (necesitás canilla y enchufe).{' '}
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
                onClick={() => {
                  setModalidad('taller');
                  setSelectedTime(null);
                  resetIdempotencyKey();
                }}
                aria-pressed={modalidad === 'taller'}
                className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                  modalidad === 'taller'
                    ? 'bg-emerald-500/15 border-emerald-400 text-white'
                    : 'bg-zinc-900 border-white/10 text-zinc-200 hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-display font-black text-sm sm:text-base">
                    <MapPin className="w-5 h-5 text-emerald-400 shrink-0" />
                    Lo traigo a su domicilio
                  </span>
                  {modalidad === 'taller' && (
                    <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                  )}
                </div>
                <p className="text-xs text-zinc-300 mt-1.5 leading-snug">
                  Nuestro domicilio en {TALLER_SHORT_ADDRESS} · Sin viático de traslado.
                </p>
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            <h3 className="text-xs font-black uppercase tracking-wider text-emerald-400">
              ¿Qué vehículo vamos a lavar?
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {catalog.vehicles.map((v) => {
                const isSelected = vehicle === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    id={v.id}
                    onClick={() => {
                      setVehicle(v.id as VehicleType);
                      resetIdempotencyKey();
                      setStep(2);
                    }}
                    aria-pressed={isSelected}
                    className={`p-3.5 rounded-2xl border text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-500 border-emerald-400 text-zinc-950'
                        : 'bg-zinc-900 border-white/10 text-white hover:border-emerald-500/50 active:bg-zinc-800'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-2xl">{v.icon}</span>
                      <div className="min-w-0">
                        <div className="font-display font-black text-sm">{v.name}</div>
                        <div
                          className={`text-[11px] mt-0.5 line-clamp-2 ${
                            isSelected ? 'text-zinc-900/80' : 'text-zinc-400'
                          }`}
                        >
                          {v.examples}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* STEP 2: SERVICIOS (Single deduplicated list + animated Combo Lavado Full merge) */}
      {step === 2 && vehicle && (
        <div className="space-y-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-display font-black text-white">
              2. Elegí tus servicios
            </h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-0.5">
              Si elegís Exterior + Interior se unen automáticamente en{' '}
              <strong className="text-emerald-400">Combo Lavado Full</strong>.
            </p>
          </div>

          <div className="space-y-2.5">
            {comboFullActive ? (
              <>
                {/* Merged Combo Lavado Full Card with animation */}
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
                        Lavado Exterior + Detallado Interior unidos en un solo pack completo.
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

                  {/* Quick chips to unmerge either half */}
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

                {/* Friendly animated nudge to keep adding optional services */}
                {additionalServices.length > 0 && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200">
                    <span className="font-semibold">
                      ¡Combo activado! Podés sumar más servicios abajo si querés
                    </span>
                    <ChevronDown className="w-4 h-4 text-emerald-400 animate-nudge-down shrink-0" />
                  </div>
                )}
              </>
            ) : (
              <>
                {exteriorSrv && renderServiceCard(exteriorSrv)}
                {interiorSrv && renderServiceCard(interiorSrv)}
              </>
            )}

            {/* Additional services (Techo, Tapizados Tela, Tapizados Cuero, etc.) */}
            {additionalServices.map((srv) => renderServiceCard(srv))}
          </div>

          {/* Compact Mobile-First Floating Bottom Bar */}
          {selectedServices.length > 0 && (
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
                  onClick={() => setStep(3)}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] text-zinc-950 font-display font-black text-sm uppercase tracking-wide inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  Siguiente
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* STEP 3: FECHA Y HORA */}
      {step === 3 && (
        <div className="space-y-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-display font-black text-white">
              3. Elegí día y horario
            </h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-0.5">
              Horarios reales disponibles para tu servicio ({formatDuration(workDurationMinutes)}).
            </p>
          </div>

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

          {/* Compact Floating Bottom Bar for Step 3 */}
          <div className="fixed bottom-3 inset-x-3 z-40 max-w-2xl mx-auto">
            <div className="rounded-2xl bg-zinc-950/95 border border-emerald-500/40 px-3.5 py-2.5 shadow-[0_10px_30px_rgba(0,0,0,0.85)] flex items-center justify-between gap-3">
              <div className="min-w-0 leading-tight">
                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 truncate">
                  {selectedDateStr && selectedTime
                    ? `${selectedDateStr} · ${selectedTime} hs`
                    : 'Elegí un horario'}
                </div>
                <div className="text-lg font-display font-black text-emerald-400 leading-tight">
                  {formatARS(pricing.totalPrice)}
                </div>
              </div>

              <button
                type="button"
                disabled={!selectedDateStr || !selectedTime}
                onClick={() => setStep(4)}
                className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 active:scale-[0.98] text-zinc-950 font-display font-black text-sm uppercase tracking-wide inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                Siguiente
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: DATOS Y CONFIRMACIÓN */}
      {step === 4 && (
        <form onSubmit={handleConfirmBooking} className="space-y-4" noValidate>
          <div>
            <h2 className="text-xl sm:text-2xl font-display font-black text-white">
              4. Confirmá tus datos
            </h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-0.5">
              Revisá el resumen y tocá confirmar para reservar el horario.
            </p>
          </div>

          {/* Recap Card */}
          <div className="rounded-2xl bg-zinc-900 border border-white/10 p-4 space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <span className="text-zinc-400">Servicio</span>
              <span className="font-bold text-white text-right">{pricing.serviceLabel}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-zinc-400">Modalidad</span>
              <span className="font-bold text-white text-right">
                {modalidad === 'domicilio'
                  ? 'A domicilio en Cipolletti'
                  : `Nuestro domicilio (${TALLER_SHORT_ADDRESS})`}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-zinc-400">Fecha y hora</span>
              <span className="font-bold text-emerald-300">
                {selectedDateStr} · {selectedTime} hs
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-zinc-400">Duración</span>
              <span className="font-semibold text-zinc-200">{formatDuration(workDurationMinutes)}</span>
            </div>
            {modalidad === 'domicilio' && (
              <div className="flex justify-between gap-2">
                <span className="text-zinc-400">Viático</span>
                <span className="font-semibold text-emerald-300">
                  {pricing.viatico === 0 ? '$0 (bonificado)' : formatARS(pricing.viatico)}
                </span>
              </div>
            )}
            <div className="pt-2 border-t border-white/10 flex justify-between gap-2">
              <span className="font-black uppercase text-xs text-zinc-300">Total</span>
              <span className="text-lg font-display font-black text-emerald-400">
                {formatARS(pricing.totalPrice)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="wiz-name" className="block text-xs font-bold text-zinc-300 mb-1">
                Nombre y apellido
              </label>
              <input
                id="wiz-name"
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
              <label htmlFor="wiz-phone" className="block text-xs font-bold text-zinc-300 mb-1">
                WhatsApp
              </label>
              <input
                id="wiz-phone"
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
                <label htmlFor="wiz-addr" className="block text-xs font-bold text-zinc-300 mb-1">
                  Dirección en Cipolletti (calle y altura)
                </label>
                <input
                  id="wiz-addr"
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
                <label htmlFor="wiz-notes" className="block text-xs font-bold text-zinc-300 mb-1">
                  Referencias o indicaciones (opcional)
                </label>
                <input
                  id="wiz-notes"
                  type="text"
                  value={domicilioNotes}
                  onChange={(e) => setDomicilioNotes(e.target.value)}
                  placeholder="Ej: Portón negro, casa con rejas"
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
                Si preferís que vayamos a tu domicilio, podés volver al paso 1 sin perder tus selecciones.
              </span>
            </label>
          )}

          {submitError && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/15 border border-rose-500/40 p-3.5 text-sm text-rose-200 flex items-start gap-2.5"
            >
              <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-4 px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-zinc-950 font-display font-black text-base uppercase tracking-wide flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 cursor-pointer"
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
        </form>
      )}
    </section>
  );
};

export default BookingWizard;
