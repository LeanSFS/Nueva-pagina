/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const isExpressRoute = () => {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase();
  const h = window.location.hash.toLowerCase();
  return p.startsWith('/turnoexpress') || h === '#turnoexpress' || h === '#express';
};

const LazyTurnoExpress = React.lazy(() => import('./components/TurnoExpress.tsx'));

const BootFallback = () => (
  <div className="min-h-screen bg-[#060606] text-white flex items-center justify-center">
    <div className="w-7 h-7 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
  </div>
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isExpressRoute() ? (
      <Suspense fallback={<BootFallback />}>
        <LazyTurnoExpress />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>
);
