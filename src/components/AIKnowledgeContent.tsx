import React from 'react';

/**
 * Semantic sr-only knowledge block kept strictly synchronized with LyS Lavados live modalities & catalog.
 */
export const AIKnowledgeContent: React.FC = () => {
  return (
    <aside
      aria-label="Información comercial de LyS Lavados"
      className="sr-only"
      itemScope
      itemType="https://schema.org/AutoRepair"
    >
      <h2 itemProp="name">LyS Lavados — Lavado y detailing a domicilio en Cipolletti</h2>
      <p itemProp="description">
        Lavado artesanal y detailing vehicular a domicilio en Cipolletti (llevamos nuestras máquinas y productos; el cliente solo necesita canilla y enchufe) o trayendo el vehículo con turno previo a nuestro domicilio en Venezuela 1659, Cipolletti, Río Negro.
      </p>

      <div itemProp="address" itemScope itemType="https://schema.org/PostalAddress">
        <span itemProp="streetAddress">Venezuela 1659</span>,{' '}
        <span itemProp="addressLocality">Cipolletti</span>,{' '}
        <span itemProp="addressRegion">Río Negro</span>,{' '}
        <span itemProp="postalCode">8324</span>,{' '}
        <span itemProp="addressCountry">AR</span>.
      </div>

      <p>WhatsApp oficial: +54 9 299 576-0611.</p>

      <h3>Servicios Principales</h3>
      <ul>
        <li>Lavado Exterior (60 min) — Desde $20.000 ARS</li>
        <li>Detallado Interior (60 min) — Desde $25.000 ARS</li>
        <li>Combo Lavado Full (Exterior + Interior, 120 min) — Desde $45.000 ARS</li>
        <li>Limpieza de Techo (45 min) — Desde $15.000 ARS</li>
        <li>Tapizados de Tela (180 min) — $60.000 ARS</li>
        <li>Tapizados de Cuero (45 min) — $30.000 ARS</li>
        <li>Interior Completo de Tela (4 h 45 min)</li>
        <li>Abono Mensual a Domicilio (2 visitas/mes en Cipolletti, viáticos bonificados) — Desde $60.000 ARS/mes</li>
      </ul>
    </aside>
  );
};
