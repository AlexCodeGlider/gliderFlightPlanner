import data from './aircraft.json';

export type Category = 'airplane' | 'glider';

export interface AircraftSource {
  document: string;
  page: string;
  conditions: string;
  /** Glide distance read from the handbook. The preset's ratio may never exceed it. */
  reading?: { distanceNm: number; heightFt: number };
  url?: string;
  note?: string;
}

export interface Aircraft {
  id: string;
  name: string;
  category: Category;
  glideRatio: number;
  bestGlideKt: number;
  /** Missing means nobody has checked the figures against a manual. */
  source?: AircraftSource;
}

export const PRESETS: readonly Aircraft[] = data as Aircraft[];

export const LIMITS: Record<Category, { glideRatio: [number, number]; bestGlideKt: [number, number] }> = {
  airplane: { glideRatio: [4, 25], bestGlideKt: [40, 150] },
  glider: { glideRatio: [10, 75], bestGlideKt: [35, 100] },
};

/** Planning values, explained in the guide. */
export const DEFAULTS: Record<Category, { marginPct: number; reactionFt: number }> = {
  airplane: { marginPct: 33, reactionFt: 500 },
  glider: { marginPct: 50, reactionFt: 0 },
};
