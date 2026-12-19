import { DEFAULTS, LIMITS, PRESETS, type Aircraft, type Category } from './data/aircraft.ts';

export interface SiteState {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** null = not known (still loading, lookup failed, or the typed value is invalid). */
  elevationFt: number | null;
  elevationFrom: 'loading' | 'usgs' | 'pilot' | 'failed';
  /** What USGS said, kept so an override can be compared with it. */
  usgsFt: number | null;
}

export interface ManualWind {
  altFt: number | null;
  dirTrue: number | null;
  speedKt: number | null;
}

export type BaseLayer = 'sectional' | 'topo' | 'satellite';

/** A null number means the pilot typed something unusable; nothing is calculated until it is fixed. */
export interface AppState {
  aircraft: { id: string; name: string; category: Category; glideRatio: number | null; bestGlideKt: number | null } | null;
  myAircraft: Aircraft[];
  sites: SiteState[];
  marginPct: number | null;
  arrivalAglFt: number | null;
  reactionFt: number | null;
  /** Least height to keep above the ground along the glide. */
  clearanceFt: number | null;
  windError: 'auto' | number;
  ringFromFt: number;
  ringToFt: number;
  ringEveryFt: number;
  windMode: 'forecast' | 'manual';
  /** Unix ms. null = no usable time entered. */
  plannedTime: number | null;
  manualWind: ManualWind[];
  baseLayer: BaseLayer;
  view: { lat: number; lon: number; zoom: number };
}

export const RANGES = {
  marginPct: [0, 75],
  arrivalAglFt: [1000, 3000],
  reactionFt: [0, 2000],
  // Never under 500 ft: terrain data can miss up to about 350 ft of a sharp peak.
  clearanceFt: [500, 3000],
  elevationFt: [-300, 14_500],
  windAltFt: [0, 30_000],
  windDir: [0, 360],
  windSpeed: [0, 150],
} as const;

export const RING_MIN_FT = 1000;
export const RING_MAX_FT = 18_000;
export const RING_STEPS = [500, 1000, 2000];
export const WIND_ERRORS = [0, 5, 10, 15, 20];
export const MAX_SITES = 50;

export function defaultState(): AppState {
  return {
    aircraft: null,
    myAircraft: [],
    sites: [],
    marginPct: DEFAULTS.airplane.marginPct,
    arrivalAglFt: 1500,
    reactionFt: DEFAULTS.airplane.reactionFt,
    clearanceFt: 1000,
    windError: 'auto',
    ringFromFt: 3000,
    ringToFt: 11_000,
    ringEveryFt: 2000,
    windMode: 'forecast',
    plannedTime: null,
    manualWind: [],
    baseLayer: 'sectional',
    view: { lat: 39.5, lon: -98.5, zoom: 5 },
  };
}

const KEY = 'engine-out-glide-planner';

const num = (v: unknown, [min, max]: readonly [number, number]): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
const str = (v: unknown, max = 60): string => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : [];

/** Rebuilds state from storage, checking every field. Saved data can be old, damaged or edited. */
export function restore(json: string | null): AppState {
  const state = defaultState();
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json ?? '');
    if (typeof parsed !== 'object' || parsed === null) return state;
    raw = parsed as Record<string, unknown>;
  } catch {
    return state;
  }

  state.myAircraft = list(raw.myAircraft).flatMap((a) => {
    const category: Category = a.category === 'glider' ? 'glider' : 'airplane';
    const glideRatio = num(a.glideRatio, LIMITS[category].glideRatio);
    const bestGlideKt = num(a.bestGlideKt, LIMITS[category].bestGlideKt);
    const name = str(a.name);
    const id = str(a.id);
    return glideRatio && bestGlideKt && name && id.startsWith('my-') ? [{ id, name, category, glideRatio, bestGlideKt }] : [];
  });

  const saved = list([raw.aircraft])[0];
  if (saved) {
    const id = str(saved.id);
    // Always take preset figures from the current app, so a corrected preset replaces an old saved one.
    const known = [...PRESETS, ...state.myAircraft].find((a) => a.id === id);
    const category: Category = saved.category === 'glider' ? 'glider' : 'airplane';
    if (known) state.aircraft = { ...known };
    else if (id === 'custom')
      state.aircraft = {
        id,
        name: str(saved.name),
        category,
        glideRatio: num(saved.glideRatio, LIMITS[category].glideRatio),
        bestGlideKt: num(saved.bestGlideKt, LIMITS[category].bestGlideKt),
      };
  }

  state.sites = list(raw.sites)
    .slice(0, MAX_SITES)
    .flatMap((s, i): SiteState[] => {
      const lat = num(s.lat, [-90, 90]);
      const lon = num(s.lon, [-180, 180]);
      if (lat === null || lon === null) return [];
      const elevationFt = num(s.elevationFt, RANGES.elevationFt);
      const from = s.elevationFrom === 'pilot' ? 'pilot' : 'usgs';
      return [
        {
          id: `s${i + 1}`,
          name: str(s.name),
          lat,
          lon,
          elevationFt,
          elevationFrom: elevationFt === null ? 'loading' : from,
          usgsFt: num(s.usgsFt, RANGES.elevationFt),
        },
      ];
    });

  const category = state.aircraft?.category ?? 'airplane';
  state.marginPct = num(raw.marginPct, RANGES.marginPct) ?? DEFAULTS[category].marginPct;
  state.reactionFt = num(raw.reactionFt, RANGES.reactionFt) ?? DEFAULTS[category].reactionFt;
  state.arrivalAglFt = num(raw.arrivalAglFt, RANGES.arrivalAglFt) ?? state.arrivalAglFt;
  state.clearanceFt = num(raw.clearanceFt, RANGES.clearanceFt) ?? state.clearanceFt;
  if (WIND_ERRORS.includes(raw.windError as number)) state.windError = raw.windError as number;
  const ringLimits = [RING_MIN_FT, RING_MAX_FT] as const;
  const from = num(raw.ringFromFt, ringLimits) ?? state.ringFromFt;
  const to = num(raw.ringToFt, ringLimits) ?? state.ringToFt;
  if (from <= to) [state.ringFromFt, state.ringToFt] = [from, to];
  if (RING_STEPS.includes(raw.ringEveryFt as number)) state.ringEveryFt = raw.ringEveryFt as number;
  if (raw.windMode === 'manual') state.windMode = 'manual';
  state.plannedTime = num(raw.plannedTime, [0, 8.64e15]);
  state.manualWind = list(raw.manualWind).slice(0, 12).map((w) => ({
    altFt: num(w.altFt, RANGES.windAltFt),
    dirTrue: num(w.dirTrue, RANGES.windDir),
    speedKt: num(w.speedKt, RANGES.windSpeed),
  }));
  if (raw.baseLayer === 'topo' || raw.baseLayer === 'satellite') state.baseLayer = raw.baseLayer;
  const view = list([raw.view])[0];
  const lat = num(view?.lat, [-85, 85]);
  const lon = num(view?.lon, [-180, 180]);
  const zoom = num(view?.zoom, [3, 16]);
  if (lat !== null && lon !== null && zoom !== null) state.view = { lat, lon, zoom };
  return state;
}

export function load(): AppState {
  try {
    return restore(localStorage.getItem(KEY));
  } catch {
    return defaultState(); // Storage blocked by the browser
  }
}

export function save(state: AppState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the app still works, it just won't remember.
  }
}

export function clearSaved(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing stored
  }
}

export function ringAltitudes(state: Pick<AppState, 'ringFromFt' | 'ringToFt' | 'ringEveryFt'>): number[] {
  const out: number[] = [];
  for (let a = state.ringFromFt; a <= state.ringToFt; a += state.ringEveryFt) out.push(a);
  return out;
}
