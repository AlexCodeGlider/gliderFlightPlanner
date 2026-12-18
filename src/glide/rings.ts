import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';
import { destination } from './geo.ts';
import { BEARINGS, siteRings, type GlideSettings, type Site, type SiteRing } from './glide.ts';
import type { WindLevel } from './wind.ts';

export interface SiteInput extends Site {
  id: string;
  wind: readonly WindLevel[];
  /** Overrides the general wind error, because sites can use winds from different sources. */
  windErrorKt?: number;
}

export interface RingSet {
  /** One entry per altitude, lowest first. Coordinates are [lon, lat]; holes are kept. */
  merged: { altitudeFt: number; area: MultiPolygon }[];
  bySite: Map<string, SiteRing[]>;
}

export function ringPolygon(site: Site, rangesNm: readonly number[]): Polygon {
  const points = rangesNm.map((r, i) => destination(site.lon, site.lat, (i * 360) / BEARINGS, r));
  points.push(points[0]!);
  return [points];
}

export function computeRings(
  sites: readonly SiteInput[],
  settings: GlideSettings,
  altitudesFt: readonly number[],
): RingSet {
  const altitudes = [...altitudesFt].sort((a, b) => a - b);
  const bySite = new Map<string, SiteRing[]>();
  for (const site of sites) {
    const own = { ...settings, windErrorKt: site.windErrorKt ?? settings.windErrorKt };
    bySite.set(site.id, siteRings(site, site.wind, own, altitudes));
  }

  const merged = altitudes.map((altitudeFt, i) => {
    const polygons: Polygon[] = [];
    for (const site of sites) {
      const ring = bySite.get(site.id)![i]!;
      if (ring.kind === 'ring') polygons.push(ringPolygon(site, ring.rangesNm));
    }
    return { altitudeFt, area: union(polygons) };
  });
  return { merged, bySite };
}

function union(polygons: Polygon[]): MultiPolygon {
  const [first, ...rest] = polygons;
  if (!first) return [];
  try {
    return polygonClipping.union(first, ...rest);
  } catch {
    // The library can fail on near-coincident edges. Overlapping outlines are untidy but still correct.
    return polygons;
  }
}
