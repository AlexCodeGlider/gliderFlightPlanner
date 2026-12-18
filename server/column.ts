import { fromMotion, type WindLevel } from '../src/glide/wind.ts';
import type { Field } from './grib2.ts';

const FT_PER_M = 3.28084;
const KT_PER_MS = 1.943844;

interface Sample {
  heightM: number;
  east: number;
  north: number;
  tempK: number | undefined;
}

export interface Column {
  groundM: number;
  /** Keyed by level, so the same level can be matched between two forecast hours. */
  samples: Map<string, Sample>;
}

/** Vertical profile at the grid point nearest to a location. Null when the location is off the grid. */
export function extractColumn(fields: readonly Field[], lat: number, lon: number): Column | null {
  const grid = fields[0]!.grid;
  const index = grid.indexOf(lat, lon);
  if (index === null) return null;
  const read = (parameter: Field['parameter'], type: Field['level']['type'], value: number): number | undefined => {
    const v = fields.find((f) => f.parameter === parameter && f.level.type === type && Math.abs(f.level.value - value) < 1e-6)?.values[index];
    return v !== undefined && Number.isFinite(v) ? v : undefined;
  };
  const wind = (type: Field['level']['type'], value: number): [number, number] | undefined => {
    const u = read('u', type, value);
    const v = read('v', type, value);
    return u === undefined || v === undefined ? undefined : grid.toTrue(u, v, lon);
  };

  const groundM = read('height', 'surface', 0);
  if (groundM === undefined) throw new Error('No ground height in forecast');
  const samples = new Map<string, Sample>();

  const t2 = read('temperature', 'above-ground', 2);
  for (const agl of [10, 80]) {
    const w = wind('above-ground', agl);
    if (w) samples.set(`${agl}m`, { heightM: groundM + agl, east: w[0], north: w[1], tempK: t2 });
  }

  const pressures = [...new Set(fields.filter((f) => f.parameter === 'u' && f.level.type === 'isobaric').map((f) => f.level.value))].sort((a, b) => b - a);
  const heights = new Map<number, number>();
  for (const p of pressures) {
    const z = read('height', 'isobaric', p);
    if (z !== undefined) heights.set(p, z);
  }
  for (const p of pressures) {
    const w = wind('isobaric', p);
    const tempK = read('temperature', 'isobaric', p);
    const heightM = heights.get(p) ?? estimateHeight(p, heights, read);
    if (w && heightM !== undefined) samples.set(`${p}`, { heightM, east: w[0], north: w[1], tempK });
  }
  return { groundM, samples };
}

/** HRRR's file has winds at 925 and 300 mb without their heights. Work them out from neighbouring levels. */
function estimateHeight(
  p: number,
  heights: ReadonlyMap<number, number>,
  read: (parameter: Field['parameter'], type: Field['level']['type'], value: number) => number | undefined,
): number | undefined {
  const known = [...heights].sort((a, b) => b[0] - a[0]);
  const below = known.filter(([q]) => q > p).at(-1);
  const above = known.find(([q]) => q < p);
  // Height is close to linear in log pressure between two levels.
  if (below && above) return below[1] + ((above[1] - below[1]) * Math.log(below[0] / p)) / Math.log(below[0] / above[0]);
  if (!below) return undefined;
  // Above the last height: hypsometric equation with a standard 6.5 K/km lapse over the layer.
  const t = read('temperature', 'isobaric', below[0]);
  if (t === undefined) return undefined;
  const firstGuess = 29.27 * t * Math.log(below[0] / p);
  return below[1] + 29.27 * (t - 0.0065 * (firstGuess / 2)) * Math.log(below[0] / p);
}

/** Blends two forecast hours and drops levels that are underground or inside the near-surface winds. */
export function blend(a: Column, b: Column, fraction: number): { modelGroundFt: number; levels: WindLevel[] } {
  const mix = (x: number, y: number) => x + fraction * (y - x);
  const groundM = mix(a.groundM, b.groundM);
  const levels: WindLevel[] = [];
  for (const [key, s] of a.samples) {
    const t = b.samples.get(key);
    if (!t) continue;
    const heightM = mix(s.heightM, t.heightM);
    if (!key.endsWith('m') && heightM < groundM + 120) continue;
    const { dirTrue, speedKt } = fromMotion(mix(s.east, t.east) * KT_PER_MS, mix(s.north, t.north) * KT_PER_MS);
    const tempC = s.tempK !== undefined && t.tempK !== undefined ? round(mix(s.tempK, t.tempK) - 273.15, 1) : undefined;
    levels.push({ altFt: Math.round(heightM * FT_PER_M), dirTrue: round(dirTrue, 1), speedKt: round(speedKt, 1), ...(tempC === undefined ? {} : { tempC }) });
  }
  levels.sort((x, y) => x.altFt - y.altFt);
  const top = levels.at(-1);
  if (levels.length < 4 || !top || top.altFt < 18_000) throw new Error('Forecast is missing levels');
  if (levels.some((l) => l.speedKt > 250 || (l.tempC !== undefined && (l.tempC < -90 || l.tempC > 60)))) throw new Error('Forecast values are not believable');
  return { modelGroundFt: Math.round(groundM * FT_PER_M), levels };
}

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
