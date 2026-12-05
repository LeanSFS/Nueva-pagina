import React, { useState, useMemo } from 'react';
import {
  Building2,
  CheckCircle2,
  FileText,
  Truck,
  Sparkles,
  Calendar,
  Clock,
  MessageCircle,
  ShieldCheck,
  Car,
  ArrowLeft,
} from 'lucide-react';
import { buildWhatsAppUrl } from '../services/bookingEngine.ts';

interface EmpresasSectionProps {
  whatsappPhone?: string;
  onBackHome: () => void;
}

type CorporateNeed = 'flota' | 'concesionaria' | 'oficina';
type CorporateFreq = 'semanal' | 'quincenal' | 'mensual' | 'demanda';

const NEED_LABELS: Record<CorporateNeed, string> = {
  flota: 'Mantenimiento de flota (camionetas / utilitarios)',
  concesionaria: 'Agencia / Concesionaria (mantenimiento exterior en playa + alistamiento)',
  oficina: 'Vehículos de dirección / Día LyS en oficina',
};

const FREQ_LABELS: Record<CorporateFreq, string> = {
  semanal: 'Semanal',
  quincenal: 'Quincenal (cada 15 días)',
  mensual: 'Mensual',
  demanda: 'A demanda / por unidad',
};

export default function EmpresasSection({
  whatsappPhone,
  onBackHome,
}: EmpresasSectionProps) {
  const [companyName, setCompanyName] = useState('');
  const [need, setNeed] = useState<CorporateNeed>('flota');
  const [vehicleCount, setVehicleCount] = useState('3 a 5 vehículos');
  const [frequency, setFrequency] = useState<CorporateFreq>('quincenal');
  const [extraNotes, setExtraNotes] = useState('');

  const whatsappUrl = useMemo(() => {
    const lines = [
      'Hola LyS Lavados! Te escribo para consultar por el servicio para Empresas (con Factura C).',
      companyName.trim() ? `• Empresa / Agencia: ${companyName.trim()}` : null,
      `• Servicio de interés: ${NEED_LABELS[need]}`,
      `• Cantidad estimada: ${vehicleCount}`,
      `• Frecuencia deseada: ${FREQ_LABELS[frequency]}`,
      extraNotes.trim() ? `• Detalles: ${extraNotes.trim()}` : null,
      '¿Me podrías pasar una propuesta?',
    ].filter(Boolean);
    return buildWhatsAppUrl(lines.join('\n'), whatsappPhone);
  }, [companyName, need, vehicleCount, frequency, extraNotes, whatsappPhone]);

  return (
    <div className="max-w-5xl mx-auto px-4 pt-5 pb-10 space-y-10 sm:space-y-14">
      {/* Back breadcrumb */}
      <div>
        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-400 hover:text-emerald-400 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Volver al inicio
        </button>
      </div>

      {/* HERO CORPORATIVO */}
      <section className="rounded-3xl bg-gradient-to-br from-zinc-900 via-zinc-900/95 to-emerald-950/30 border border-emerald-500/25 p-6 sm:p-10 space-y-6">
        <div className="space-y-3 max-w-3xl">
          <div className="inline-flex items-center gap-2 text-xs font-black uppercase tracking-wider text-emerald-400">
            <Building2 className="w-4 h-4" />
            <span>LyS Empresas · Cipolletti y Alto Valle</span>
          </div>

          <h1 className="text-3xl sm:text-4xl md:text-5xl font-display font-black text-white tracking-tight leading-[1.08]">
            Lavado y mantenimiento para flotas, empresas y concesionarias
          </h1>

          <p className="text-sm sm:text-base text-zinc-300 leading-relaxed">
            Vamos con nuestras máquinas y productos profesionales directo a tu predio, cochera o playa de exhibición.{' '}
            <strong className="text-white">Sin perder horas de personal moviendo vehículos</strong> y con{' '}
            <strong className="text-emerald-400">Factura C oficial</strong>.
          </p>
        </div>

        {/* Key B2B pillars */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="rounded-2xl bg-zinc-950/80 border border-white/[0.08] p-4 flex items-start gap-3">
            <FileText className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-display font-black text-white">Factura C oficial</div>
              <p className="text-xs text-zinc-400 mt-0.5 leading-snug">
                Comprobante fiscal por transferencia y resumen mensual detallado por patente.
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-zinc-950/80 border border-white/[0.08] p-4 flex items-start gap-3">
            <Clock className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-display font-black text-white">Cero tiempo muerto</div>
              <p className="text-xs text-zinc-400 mt-0.5 leading-snug">
                Lavamos en tu oficina, depósito o playa mientras tu equipo trabaja. Solo canilla y enchufe.
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-zinc-950/80 border border-white/[0.08] p-4 flex items-start gap-3">
            <Calendar className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-display font-black text-white">Días fijos y tarifa por volumen</div>
              <p className="text-xs text-zinc-400 mt-0.5 leading-snug">
                Agenda reservada semanal o quincenal con valores preferenciales desde 3 unidades.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 3 MODALIDADES CORPORATIVAS */}
      <section className="space-y-5">
        <div>
          <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
            Soluciones a medida
          </span>
          <h2 className="text-2xl sm:text-3xl font-display font-black text-white mt-1">
            ¿Qué ofrecemos para tu negocio?
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* 1. Flotas */}
          <article className="rounded-2xl bg-zinc-900/80 border border-white/10 p-5 flex flex-col justify-between gap-5">
            <div className="space-y-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Truck className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-display font-black text-white">
                  Mantenimiento de Flotas
                </h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  Ideal para empresas de servicios, constructoras, distribuidoras, estudios e inmobiliarias con camionetas o utilitarios.
                </p>
              </div>
              <ul className="space-y-2 text-xs text-zinc-300 pt-2 border-t border-white/[0.06]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Visitas semanales o quincenales fijas en tu predio</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Tarifa preferencial lavando 3 o más vehículos en la jornada</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Registro por patente para control interno y Factura C mensual</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => {
                setNeed('flota');
                document.getElementById('cotizador-empresas')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="w-full py-2.5 px-4 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-emerald-500/35 text-emerald-400 font-display font-bold text-xs uppercase tracking-wide transition-colors cursor-pointer"
            >
              Cotizar flota
            </button>
          </article>

          {/* 2. Agencias y Concesionarias */}
          <article className="rounded-2xl bg-zinc-900/80 border border-emerald-500/35 p-5 flex flex-col justify-between gap-5">
            <div className="space-y-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Car className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-display font-black text-white">
                  Agencias y Concesionarias
                </h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  Mantené todo tu stock impecable frente a los clientes y prepará cada unidad usada para venderla más rápido.
                </p>
              </div>
              <ul className="space-y-2 text-xs text-zinc-300 pt-2 border-t border-white/[0.06]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-white">Mantenimiento exterior en playa:</strong> lavado periódico para sacar polvo y mantener el brillo de exhibición
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Alistamiento pre-venta y entrega (Lavado Full + interior detallado)</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Limpieza profunda de tapizados de tela, cuero y techo en usados</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => {
                setNeed('concesionaria');
                document.getElementById('cotizador-empresas')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-xs uppercase tracking-wide transition-colors cursor-pointer"
            >
              Cotizar para agencia
            </button>
          </article>

          {/* 3. Vehículos de dirección / Día LyS en tu oficina */}
          <article className="rounded-2xl bg-zinc-900/80 border border-white/10 p-5 flex flex-col justify-between gap-5">
            <div className="space-y-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Sparkles className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-display font-black text-white">
                  Dirección y “Día LyS” en oficina
                </h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  Reservá una jornada fija para mantener los autos de socios, gerentes o como beneficio para tu equipo en el estacionamiento.
                </p>
              </div>
              <ul className="space-y-2 text-xs text-zinc-300 pt-2 border-t border-white/[0.06]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Lavado Full o mantenimiento exterior sin moverse de la oficina</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Abono mensual por empresa o pago individual por colaborador</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Productos pH neutro y acabado profesional que cuida cada unidad</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => {
                setNeed('oficina');
                document.getElementById('cotizador-empresas')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="w-full py-2.5 px-4 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-emerald-500/35 text-emerald-400 font-display font-bold text-xs uppercase tracking-wide transition-colors cursor-pointer"
            >
              Coordinar jornada
            </button>
          </article>
        </div>
      </section>

      {/* CÓMO FUNCIONA */}
      <section className="rounded-3xl bg-zinc-900/60 border border-white/[0.08] p-5 sm:p-7 space-y-4">
        <h2 className="text-lg sm:text-xl font-display font-black text-white flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-400" />
          ¿Cómo funciona la facturación y el mantenimiento mensual?
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-zinc-300">
          <div className="space-y-1">
            <span className="text-emerald-400 font-black uppercase tracking-wider">1. Acuerdo simple</span>
            <p className="leading-relaxed">
              Definimos qué vehículos lavamos, el tipo de servicio (mantenimiento exterior o Lavado Full) y la frecuencia que mejor te sirva.
            </p>
          </div>
          <div className="space-y-1">
            <span className="text-emerald-400 font-black uppercase tracking-wider">2. Registro por patente</span>
            <p className="leading-relaxed">
              En cada visita anotamos fecha, patente y servicio realizado para que tengas control transparente de cada unidad.
            </p>
          </div>
          <div className="space-y-1">
            <span className="text-emerald-400 font-black uppercase tracking-wider">3. Factura C consolidada</span>
            <p className="leading-relaxed">
              Emitimos Factura C oficial con el detalle de las patentes lavadas y aceptamos transferencia bancaria sin trámites de más.
            </p>
          </div>
        </div>
      </section>

      {/* FORMULARIO RÁPIDO DE PRESUPUESTO CORPORATIVO */}
      <section
        id="cotizador-empresas"
        className="rounded-3xl bg-zinc-900/90 border border-emerald-500/30 p-5 sm:p-8 space-y-6"
      >
        <div className="space-y-1">
          <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
            Presupuesto en el día
          </span>
          <h2 className="text-2xl sm:text-3xl font-display font-black text-white">
            Pedí una propuesta para tu empresa o agencia
          </h2>
          <p className="text-xs sm:text-sm text-zinc-400">
            Completá estos datos rápidos y abrimos WhatsApp con tu consulta ya armada para pasarte valores a medida.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-zinc-300 block">
              Nombre de la empresa o agencia
            </label>
            <input
              type="text"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="Ej: Automotores Cipolletti / Constructora Sur"
              className="w-full px-3.5 py-3 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white placeholder:text-zinc-600"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-zinc-300 block">
              Cantidad aproximada de vehículos
            </label>
            <select
              value={vehicleCount}
              onChange={(e) => setVehicleCount(e.target.value)}
              className="w-full px-3.5 py-3 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
            >
              <option value="1 a 2 vehículos">1 a 2 vehículos</option>
              <option value="3 a 5 vehículos">3 a 5 vehículos</option>
              <option value="6 a 10 vehículos">6 a 10 vehículos</option>
              <option value="Más de 10 vehículos">Más de 10 vehículos</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-zinc-300 block">
              ¿Qué servicio necesitás?
            </label>
            <select
              value={need}
              onChange={(e) => setNeed(e.target.value as CorporateNeed)}
              className="w-full px-3.5 py-3 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
            >
              <option value="flota">Mantenimiento de flota (camionetas / utilitarios)</option>
              <option value="concesionaria">Agencia / Concesionaria (mantenimiento exterior + alistamiento)</option>
              <option value="oficina">Vehículos de dirección / Día LyS en oficina</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-zinc-300 block">
              Frecuencia estimada
            </label>
            <select
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as CorporateFreq)}
              className="w-full px-3.5 py-3 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white"
            >
              <option value="semanal">Semanal</option>
              <option value="quincenal">Quincenal (cada 15 días)</option>
              <option value="mensual">Mensual</option>
              <option value="demanda">A demanda / por unidad</option>
            </select>
          </div>

          <div className="sm:col-span-2 space-y-1.5">
            <label className="text-xs font-bold text-zinc-300 block">
              Comentarios opcionales (zona, tipo de vehículos, días preferidos)
            </label>
            <input
              type="text"
              value={extraNotes}
              onChange={(e) => setExtraNotes(e.target.value)}
              placeholder="Ej: Parque industrial Cipolletti, 4 Hilux que vuelven de campo"
              className="w-full px-3.5 py-3 rounded-xl bg-zinc-950 border border-white/10 focus:border-emerald-500 outline-none text-sm text-white placeholder:text-zinc-600"
            />
          </div>
        </div>

        <a
          href={whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="w-full sm:w-auto px-6 py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-display font-black text-sm uppercase tracking-wide inline-flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-colors"
        >
          <MessageCircle className="w-4 h-4 shrink-0" />
          Pedir presupuesto por WhatsApp
        </a>
      </section>
    </div>
  );
}
