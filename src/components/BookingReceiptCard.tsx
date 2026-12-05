/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Calendar,
  MapPin,
  Car,
  Sparkles,
  MessageCircle,
  Copy,
  Check,
  Home,
  Building2,
} from 'lucide-react';
import { BookingReceipt, formatARS } from '../services/bookingEngine.ts';

interface BookingReceiptCardProps {
  receipt: BookingReceipt;
  onNewBooking?: () => void;
  onGoHome?: () => void;
}

export const BookingReceiptCard: React.FC<BookingReceiptCardProps> = ({
  receipt,
  onNewBooking,
  onGoHome,
}) => {
  const [copied, setCopied] = useState(false);
  const isConfirmed = receipt.status === 'confirmado';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(receipt.whatsappText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard not available
    }
  };

  return (
    <div
      className="w-full max-w-xl mx-auto rounded-3xl bg-zinc-950 border border-emerald-500/30 p-5 sm:p-7 shadow-2xl space-y-5"
      role="status"
      aria-live="polite"
    >
      {/* Header Status */}
      <div className="flex items-start gap-3.5">
        <div
          className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
            isConfirmed
              ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
              : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
          }`}
        >
          {isConfirmed ? <CheckCircle2 className="w-6 h-6" /> : <Clock className="w-6 h-6" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`text-[11px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-md ${
                isConfirmed
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'bg-amber-400 text-zinc-950'
              }`}
            >
              {receipt.statusLabel}
            </span>
            <span className="text-xs font-mono font-bold text-zinc-400">
              Reserva {receipt.reservationCode}
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-display font-black text-white mt-1.5 leading-tight">
            {isConfirmed
              ? `¡Listo, ${receipt.clientName}! Tu turno está confirmado`
              : `¡Gracias, ${receipt.clientName}! Recibimos tu solicitud`}
          </h2>
          <p className="text-sm text-zinc-300 mt-1 leading-relaxed">
            {receipt.statusDetail}
          </p>
        </div>
      </div>

      {/* Receipt Details (strictly derived from persisted booking) */}
      <div className="rounded-2xl bg-zinc-900/80 border border-white/[0.08] divide-y divide-white/[0.06] text-sm">
        <div className="p-3.5 flex items-center justify-between gap-3">
          <span className="text-zinc-400 flex items-center gap-2 shrink-0">
            {receipt.modalidad === 'domicilio' ? (
              <Home className="w-4 h-4 text-emerald-400" />
            ) : (
              <Building2 className="w-4 h-4 text-emerald-400" />
            )}
            Modalidad
          </span>
          <span className="font-bold text-white text-right">{receipt.modalidadLabel}</span>
        </div>

        <div className="p-3.5 flex items-start justify-between gap-3">
          <span className="text-zinc-400 flex items-center gap-2 shrink-0">
            <MapPin className="w-4 h-4 text-emerald-400" />
            Dirección
          </span>
          <span className="font-semibold text-white text-right break-words">
            {receipt.addressLabel}
          </span>
        </div>

        <div className="p-3.5 flex items-center justify-between gap-3">
          <span className="text-zinc-400 flex items-center gap-2 shrink-0">
            <Car className="w-4 h-4 text-emerald-400" />
            Vehículo
          </span>
          <span className="font-semibold text-white text-right">{receipt.vehicleLabel}</span>
        </div>

        <div className="p-3.5 flex items-start justify-between gap-3">
          <span className="text-zinc-400 flex items-center gap-2 shrink-0">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            Servicio
          </span>
          <span className="font-semibold text-white text-right">{receipt.serviceLabel}</span>
        </div>

        <div className="p-3.5 flex items-center justify-between gap-3">
          <span className="text-zinc-400 flex items-center gap-2 shrink-0">
            <Calendar className="w-4 h-4 text-emerald-400" />
            Fecha y hora
          </span>
          <span className="font-bold text-emerald-300 text-right">
            {receipt.dateFormatted} · {receipt.timeLabel} hs
          </span>
        </div>

        {receipt.durationFormatted && (
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-400 flex items-center gap-2 shrink-0">
              <Clock className="w-4 h-4 text-emerald-400" />
              Duración estimada
            </span>
            <span className="font-semibold text-zinc-200 text-right">{receipt.durationFormatted}</span>
          </div>
        )}

        {receipt.modalidad === 'domicilio' && (
          <div className="p-3.5 flex items-center justify-between gap-3">
            <span className="text-zinc-400">Viático a domicilio</span>
            <span className="font-semibold text-zinc-200">
              {receipt.viatico === 0 ? '$0 (bonificado)' : formatARS(receipt.viatico)}
            </span>
          </div>
        )}

        <div className="p-4 flex items-center justify-between gap-3 bg-emerald-500/[0.06]">
          <span className="font-bold text-white uppercase tracking-wide text-xs">Total a abonar</span>
          <span className="text-xl font-display font-black text-emerald-400">
            {formatARS(receipt.totalPrice)}
          </span>
        </div>
      </div>

      {/* Explicit Re-clickable WhatsApp Action — receipt stays visible even if user closes WhatsApp */}
      <div className="space-y-2.5 pt-1">
        <a
          href={receipt.whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="w-full py-3.5 px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] text-zinc-950 font-display font-black text-sm sm:text-base uppercase tracking-wide flex items-center justify-center gap-2.5 transition-colors shadow-lg shadow-emerald-500/20"
        >
          <MessageCircle className="w-5 h-5" />
          Abrir WhatsApp
        </a>
        <p className="text-[11px] text-zinc-400 text-center leading-snug">
          Podés tocar “Abrir WhatsApp” las veces que necesites. Este comprobante queda visible en pantalla aunque vuelvas desde WhatsApp.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleCopy}
            className="py-2.5 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Comprobante copiado' : 'Copiar comprobante'}
          </button>

          {onNewBooking ? (
            <button
              type="button"
              onClick={onNewBooking}
              className="py-2.5 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 text-xs font-bold transition-colors cursor-pointer"
            >
              Hacer otra reserva
            </button>
          ) : onGoHome ? (
            <button
              type="button"
              onClick={onGoHome}
              className="py-2.5 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 text-xs font-bold transition-colors cursor-pointer"
            >
              Volver al inicio
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
};
