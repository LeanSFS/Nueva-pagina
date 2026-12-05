/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { firestoreService, GalleryPhoto } from './firestoreService.ts';
import {
  CatalogSnapshot,
  DEFAULT_DOMICILIO_CONFIG,
  VehicleOption,
  getInitialCatalogSync as readInitialCatalogSync,
  normalizeCatalogServices,
} from './bookingEngine.ts';

export type { CatalogSnapshot, VehicleOption };

const CATALOG_TTL_MS = 120_000; // 2 minutes memory reuse across views
const GALLERY_TTL_MS = 300_000; // 5 minutes memory reuse

let cachedCatalog: CatalogSnapshot | null = null;
let inFlightCatalog: Promise<CatalogSnapshot> | null = null;

let cachedGallery: GalleryPhoto[] | null = null;
let galleryLoadedAt = 0;
let inFlightGallery: Promise<GalleryPhoto[]> | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('lys_catalog_updated', () => {
    cachedCatalog = null;
  });
}

/**
 * Returns immediately available catalog from memory or localStorage defaults
 * so UI renders interactively on frame 0 without blocking on Firestore.
 */
export function getInitialCatalogSync(): CatalogSnapshot {
  if (cachedCatalog) return cachedCatalog;
  return readInitialCatalogSync();
}

/**
 * Loads services, vehicles, and domicilioConfig IN PARALLEL with in-flight deduplication.
 * Reuses already-loaded catalog across view changes without re-fetching.
 */
export async function loadCatalog(forceRefresh = false): Promise<CatalogSnapshot> {
  const now = Date.now();
  if (!forceRefresh && cachedCatalog && cachedCatalog.fromNetwork && now - cachedCatalog.loadedAt < CATALOG_TTL_MS) {
    return cachedCatalog;
  }
  if (inFlightCatalog && !forceRefresh) return inFlightCatalog;

  inFlightCatalog = (async () => {
    try {
      const [servicesRes, vehiclesRes, domRes] = await Promise.all([
        firestoreService.getServices().catch(() => null),
        firestoreService.getVehicles().catch(() => null),
        firestoreService.getDomicilioConfig().catch(() => null),
      ]);

      const fallback = getInitialCatalogSync();
      const snapshot: CatalogSnapshot = {
        services:
          Array.isArray(servicesRes) && servicesRes.length > 0
            ? normalizeCatalogServices(servicesRes)
            : normalizeCatalogServices(fallback.services),
        vehicles: Array.isArray(vehiclesRes) && vehiclesRes.length > 0 ? vehiclesRes : fallback.vehicles,
        domicilioConfig: domRes
          ? {
              ...DEFAULT_DOMICILIO_CONFIG,
              ...domRes,
              extraPrice:
                typeof domRes.extraPrice === 'number' && Number.isFinite(domRes.extraPrice)
                  ? domRes.extraPrice
                  : DEFAULT_DOMICILIO_CONFIG.extraPrice,
              bufferMinutes: 0, // Sin margen de traslado a domicilio
            }
          : { ...fallback.domicilioConfig, bufferMinutes: 0 },
        loadedAt: Date.now(),
        fromNetwork: true,
      };
      cachedCatalog = snapshot;
      return snapshot;
    } finally {
      inFlightCatalog = null;
    }
  })();

  return inFlightCatalog;
}

/**
 * Lazy-loads gallery photos ONLY when gallery is about to be rendered.
 */
export async function loadGallery(forceRefresh = false): Promise<GalleryPhoto[]> {
  const now = Date.now();
  if (!forceRefresh && cachedGallery && now - galleryLoadedAt < GALLERY_TTL_MS) {
    return cachedGallery;
  }
  if (inFlightGallery) return inFlightGallery;

  inFlightGallery = (async () => {
    try {
      const photos = await firestoreService.getGallery().catch(() => []);
      cachedGallery = Array.isArray(photos) ? photos : [];
      galleryLoadedAt = Date.now();
      return cachedGallery;
    } finally {
      inFlightGallery = null;
    }
  })();

  return inFlightGallery;
}

export function invalidateCatalogCache(): void {
  cachedCatalog = null;
}
