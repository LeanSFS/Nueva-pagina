import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from './firebase.ts';

export interface TelegramSettings {
  enabled: boolean;
  botToken: string;
  chatId: string;
}

const LOCAL_STORAGE_KEY = 'lys_telegram_settings_v1';

export const telegramService = {
  async getSettings(): Promise<TelegramSettings> {
    // 1. Try LocalStorage first (instant & reliable fallback)
    let localConfig: TelegramSettings = {
      enabled: false,
      botToken: '',
      chatId: ''
    };
    try {
      const stored = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (stored) {
        localConfig = JSON.parse(stored);
      }
    } catch (e) {
      console.warn('Could not read Telegram settings from localStorage:', e);
    }

    // 2. Try Firestore to keep it synced across devices if admin is logged in
    try {
      const docRef = doc(db, 'settings', 'telegram');
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        const firestoreConfig = snap.data() as TelegramSettings;
        // Merge & update localStorage if firestore is newer/exists
        const merged = { ...localConfig, ...firestoreConfig };
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(merged));
        } catch { /* ignore */ }
        return merged;
      }
    } catch (err) {
      // Ignored if permissions are not set yet or offline
      console.log('Using local fallback for Telegram settings: Firestore not readable yet.');
    }

    return localConfig;
  },

  async saveSettings(settings: TelegramSettings): Promise<void> {
    // 1. Save to local storage
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(settings));
    } catch (e) {
      console.error('Error saving Telegram settings to localStorage:', e);
    }

    // 2. Try to save to Firestore settings
    try {
      const docRef = doc(db, 'settings', 'telegram');
      await setDoc(docRef, settings, { merge: true });
    } catch (err) {
      console.warn('Could not sync Telegram settings to Firestore (permissions or unregistered):', err);
    }
  },

  async sendBookingNotification(booking: {
    nombre: string;
    telefono: string;
    tipo: string;
    servicio: string;
    fecha: string;
    hora: string;
    direccion: string;
    modalidad?: 'taller' | 'domicilio';
    precioTotal?: number;
    recargoDomicilio?: number;
    indicacionesDomicilio?: string;
  }): Promise<boolean> {
    try {
      const settings = await this.getSettings();
      if (!settings.enabled || !settings.botToken || !settings.chatId) {
        console.log('Telegram notifications are disabled or incomplete.');
        return false;
      }

      const escapeHtml = (v: string) =>
        String(v || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');

      // Format date beautifully (YYYY-MM-DD -> DD/MM/YYYY)
      const parts = booking.fecha.split('-');
      const formattedDate = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : booking.fecha;
      const modalidadLabel =
        booking.modalidad === 'domicilio'
          ? '🏠 A domicilio'
          : '📍 Nuestro domicilio (Venezuela 1659)';
      const priceLine =
        typeof booking.precioTotal === 'number' && booking.precioTotal > 0
          ? `💰 <b>Total:</b> $${Math.round(booking.precioTotal).toLocaleString('es-AR')}${
              booking.modalidad === 'domicilio' && booking.recargoDomicilio && booking.recargoDomicilio > 0
                ? ` (incl. viático $${Math.round(booking.recargoDomicilio).toLocaleString('es-AR')})`
                : ''
            }\n`
          : '';
      const notesLine = booking.indicacionesDomicilio?.trim()
        ? `📝 <b>Ref:</b> ${escapeHtml(booking.indicacionesDomicilio.trim())}\n`
        : '';

      const text =
        `📅 <b>NUEVO TURNO RESERVADO</b> 🧼\n\n` +
        `👤 <b>Cliente:</b> ${escapeHtml(booking.nombre)}\n` +
        `📞 <b>Teléfono:</b> ${escapeHtml(booking.telefono)}\n` +
        `🚗 <b>Vehículo:</b> ${escapeHtml(booking.tipo)}\n` +
        `🧼 <b>Servicio:</b> ${escapeHtml(booking.servicio)}\n` +
        priceLine +
        `📆 <b>Fecha:</b> ${escapeHtml(formattedDate)}\n` +
        `⏰ <b>Hora:</b> ${escapeHtml(booking.hora)} hs\n` +
        `🚚 <b>Modalidad:</b> ${modalidadLabel}\n` +
        `📍 <b>Dirección:</b> ${escapeHtml(booking.direccion)}\n` +
        notesLine +
        `\n⚡ <i>Enviado automáticamente por LyS Lavados</i>`;

      const url = `https://api.telegram.org/bot${settings.botToken.trim()}/sendMessage`;
      const response = await fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          chat_id: settings.chatId.trim(),
          text,
          parse_mode: 'HTML'
        })
      });

      if (!response.ok) {
        const errText = await response.text();
        console.warn('Telegram Bot API response error:', errText);
        return false;
      }

      console.log('Telegram notification sent successfully!');
      return true;
    } catch (error) {
      console.warn('Failed to send Telegram notification:', error);
      return false;
    }
  }
};
