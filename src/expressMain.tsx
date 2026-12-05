/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import TurnoExpress from './components/TurnoExpress.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TurnoExpress />
  </StrictMode>
);
