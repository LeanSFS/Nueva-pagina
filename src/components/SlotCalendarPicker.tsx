/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { memo, useMemo } from 'react';
import { Calendar, Clock, RefreshCw, AlertTriangle } from 'lucide-react';
import {
  AvailabilitySnapshot,
  BookingModality,
  DomicilioSettings,
  computeCalendarDaysFromSnapshot,
  formatDuration,
} from '../services/bookingEngine.ts';

interface DateChipProps {
  str: string;
  weekday: string;
  dayNum: number;
  slotsCount: number;
  isSelected: boolean;
  onSelect: (dateIso: string) => void;
}

const DateChip = memo<DateChipProps>(({ str, weekday, dayNum, slotsCount, isSelected, onSelect }) => {
  const isFull = slotsCount === 0;
  const isLow = slotsCount === 1;
  return (
    <button
      type="button"
      disabled={isFull}
      onClick={() => onSelect(str)}
      aria-pressed={isSelected}
      className={`min-h-[74px] px-2.5 py-2.5 rounded-xl border text-center transition-colors flex flex-col items-center justify-center gap-1 select-none ${
        isSelected
          ? 'bg-emerald-500 border-emerald-400 text-zinc-950 font-black shadow-md shadow-emerald-500/20'
          : isFull
            ? 'bg-zinc-950/60 border-white/[0.04] text-zinc-600 cursor-not-allowed opacity-45'
            : 'bg-zinc-900 border-white/[0.08] text-white hover:border-emerald-500/40 active:bg-zinc-800 cursor-pointer'
      }`}
    >
      <span
        className={`text-[10px] font-extrabold uppercase tracking-wider leading-none ${
          isSelected ? 'text-zinc-950/80' : 'text-zinc-400'
        }`}
      >
        {weekday}
      </span>
      <span className="text-lg font-display font-black leading-none">{dayNum}</span>
      <span
        className={`text-[10px] font-bold px-1.5 py-0.5 rounded leading-none ${
          isSelected
            ? 'bg-zinc-950/15 text-zinc-950'
            : isFull
              ? 'bg-rose-500/10 text-rose-400'
              : isLow
                ? 'bg-amber-500/15 text-amber-300'
                : 'bg-emerald-500/15 text-emerald-400'
        }`}
      >
        {isFull ? 'Lleno' : `${slotsCount} ${slotsCount === 1 ? 'libre' : 'libres'}`}
      </span>
    </button>
  );
});
DateChip.displayName = 'DateChip';

interface TimeSlotButtonProps {
  time: string;
  isSelected: boolean;
  onSelect: (time: string) => void;
}

const TimeSlotButton = memo<TimeSlotButtonProps>(({ time, isSelected, onSelect }) => (
  <button
    type="button"
    onClick={() => onSelect(time)}
    aria-pressed={isSelected}
    className={`min-h-[52px] px-4 py-3 rounded-xl border font-display font-black text-base flex items-center justify-center gap-2 transition-colors select-none cursor-pointer ${
      isSelected
        ? 'bg-emerald-500 border-emerald-400 text-zinc-950 shadow-md shadow-emerald-500/25'
        : 'bg-zinc-900 border-white/10 text-white hover:border-emerald-500/50 active:bg-zinc-800'
    }`}
  >
    <Clock className={`w-4 h-4 ${isSelected ? 'text-zinc-950' : 'text-emerald-400'}`} />
    <span>{time} hs</span>
  </button>
));
TimeSlotButton.displayName = 'TimeSlotButton';

interface SlotCalendarPickerProps {
  snapshot: AvailabilitySnapshot | null;
  isLoading: boolean;
  workDurationMinutes: number;
  modalidad: BookingModality;
  domicilioConfig?: Partial<DomicilioSettings> | null;
  selectedDateStr: string;
  selectedTime: string | null;
  onSelectDate: (dateIso: string) => void;
  onSelectTime: (time: string) => void;
  onRetry: () => void;
  conflictMessage?: string | null;
}

export const SlotCalendarPicker: React.FC<SlotCalendarPickerProps> = ({
  snapshot,
  isLoading,
  workDurationMinutes,
  modalidad,
  domicilioConfig,
  selectedDateStr,
  selectedTime,
  onSelectDate,
  onSelectTime,
  onRetry,
  conflictMessage,
}) => {
  const days = useMemo(
    () =>
      computeCalendarDaysFromSnapshot({
        snapshot,
        workDurationMinutes,
        modalidad,
        domicilioConfig,
      }),
    [snapshot, workDurationMinutes, modalidad, domicilioConfig]
  );

  const selectedDay = useMemo(
    () => days.find((d) => d.str === selectedDateStr) || null,
    [days, selectedDateStr]
  );

  const hasLoadedData = Boolean(snapshot && snapshot.ok && days.length > 0);
  const initialError = Boolean(snapshot && !snapshot.ok && !hasLoadedData);

  return (
    <div className="space-y-4">
      {/* Duration & shift explanation */}
      <div className="rounded-xl bg-zinc-900/80 border border-white/[0.08] px-3.5 py-2.5 text-xs text-zinc-300 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>
            Duración estimada: <strong className="text-white">{formatDuration(workDurationMinutes)}</strong>
          </span>
        </div>
        <span className="text-[11px] text-zinc-400">
          Mañana 07:30–13:30 · Tarde 17:00–21:00
        </span>
      </div>

      {/* Conflict alert if another customer just booked the selected slot */}
      {conflictMessage && (
        <div
          role="alert"
          className="rounded-xl bg-amber-500/15 border border-amber-400/40 p-3.5 text-sm text-amber-200 flex items-start gap-2.5"
        >
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-amber-100">{conflictMessage}</p>
            <p className="text-xs text-amber-200/80 mt-0.5">
              Tus datos quedaron guardados. Elegí otro horario disponible abajo.
            </p>
          </div>
        </div>
      )}

      {/* Initial Error State (NEVER pretend slots are all free or none exist) */}
      {initialError ? (
        <div
          role="alert"
          className="rounded-2xl bg-rose-500/10 border border-rose-500/30 p-5 text-center space-y-3"
        >
          <AlertTriangle className="w-7 h-7 text-rose-400 mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-bold text-white">No pudimos cargar los horarios disponibles</p>
            <p className="text-xs text-zinc-300">
              {snapshot?.error || 'Revisá tu conexión a internet e intentá nuevamente.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs uppercase tracking-wide cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Reintentar
          </button>
        </div>
      ) : !hasLoadedData && isLoading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                className="h-[74px] rounded-xl bg-zinc-900 border border-white/[0.06] animate-pulse"
              />
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* Stale background warning while keeping visible slots interactive */}
          {snapshot?.stale && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-900 border border-amber-500/30 text-[11px] text-amber-300">
              <span>Mostrando los últimos horarios cargados.</span>
              <button
                type="button"
                onClick={onRetry}
                className="font-bold underline text-amber-200 cursor-pointer"
              >
                Actualizar
              </button>
            </div>
          )}

          {/* Day Selector (15-day window) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                Elegí el día (próximos 15 días)
              </span>
              {isLoading && hasLoadedData && (
                <span className="text-[11px] text-zinc-400 flex items-center gap-1">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  Actualizando...
                </span>
              )}
            </div>

            <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
              {days.map((d) => (
                <DateChip
                  key={d.str}
                  str={d.str}
                  weekday={d.date.toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '')}
                  dayNum={d.date.getDate()}
                  slotsCount={d.slotsCount}
                  isSelected={selectedDateStr === d.str}
                  onSelect={onSelectDate}
                />
              ))}
            </div>
          </div>

          {/* Time Slots for selected day */}
          {selectedDay ? (
            <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                  Horarios para el{' '}
                  {selectedDay.date.toLocaleDateString('es-AR', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'short',
                  })}
                </span>
              </div>

              {selectedDay.slots.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {selectedDay.slots.map((time) => (
                    <TimeSlotButton
                      key={time}
                      time={time}
                      isSelected={selectedTime === time}
                      onSelect={onSelectTime}
                    />
                  ))}
                </div>
              ) : (
                <div className="rounded-xl bg-zinc-900/70 border border-white/[0.08] p-4 text-center text-xs text-zinc-300">
                  No hay horarios que alcancen para la duración de este servicio ({formatDuration(workDurationMinutes)}) en este día. Probá otro día de la lista.
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-zinc-400 text-center py-2">
              Tocá un día con lugares libres para ver los horarios disponibles.
            </p>
          )}
        </>
      )}
    </div>
  );
};
