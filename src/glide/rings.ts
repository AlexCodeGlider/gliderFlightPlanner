import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';
import { destination } from './geo.ts';
import { BEARINGS, siteRings, type GlideSettings, type Site, type SiteRing } from './glide.ts';
import type { TerrainProfile } from './terrain.ts';
import type { WindLevel } from './wind.ts';

export interface SiteInput extends Site {
  id: string;
  wind: readonly WindLevel[];
  /** Overrides the general wind error, because sites can use winds from different sources. */
  windErrorKt?: number;
  /** null leaves terrain out altogether. The app never does that. */
  terrain: TerrainProfile | null;
}

export interface RingSet {
  /** One entry per altitude, lowest first. Coordinates are [lon, lat]; holes are kept. */
  merged: { altitudeFt: number; area: MultiPolygon }[];
  bySite: Map<string, SiteRing[]>;
}

/** Most directions one straight edge may span. Five degrees costs 0.1% of the distance on a circle. */
const MAX_SPAN = Math.max(1, Math.round((5 * BEARINGS) / 360));

/**
 * Directions to keep, so smooth rings have few points and merge quickly. A point is dropped only where the
 * straight edge that replaces it stays inside the ring, so this never enlarges one.
 */
export function outline(rangesNm: readonly number[]): number[] {
  const step = (2 * Math.PI) / BEARINGS;
  const at = (i: number) => rangesNm[i % BEARINGS]!;
  const replaceable = (from: number, to: number): boolean => {
    const a = at(from);
    const b = at(to);
    const whole = Math.sin((to - from) * step);
    for (let i = from + 1; i < to; i++) {
      // Where the straight edge crosses this direction
      const edge = (a * b * whole) / (a * Math.sin((i - from) * step) + b * Math.sin((to - i) * step));
      if (!(edge <= at(i) && edge >= at(i) * 0.995 - 0.01)) return false;
    }
    return true;
  };
  const kept: number[] = [];
  for (let i = 0; i < BEARINGS; ) {
    kept.push(i);
    let next = i + 1;
    while (next - i < MAX_SPAN && next < BEARINGS && replaceable(i, next + 1)) next++;
    i = next;
  }
  return kept;
}

export function ringPolygon(site: Site, rangesNm: readonly number[]): Polygon {
  const points = outline(rangesNm).map((i) => destination(site.lon, site.lat, (i * 360) / BEARINGS, rangesNm[i]!));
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
    bySite.set(site.id, siteRings(site, site.wind, own, altitudes, site.terrain));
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
