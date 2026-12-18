/** Turns app state plus winds into rings, or into plain reasons why there are none. */
import { computeRings, type RingSet, type SiteInput } from './glide/rings.ts';
import type { GlideSettings } from './glide/glide.ts';
import type { WindLevel } from './glide/wind.ts';
import { ringAltitudes, type AppState, type SiteState } from './state.ts';

export type SiteWind = { levels: WindLevel[]; defaultErrorKt: number } | { problem: string; busy?: boolean };

export interface Plan {
  /** Why nothing is drawn at all. */
  blockers: string[];
  /** Per site: why it has no rings, or which rings are missing. */
  notes: Map<string, string[]>;
  rings: RingSet | null;
}

export const siteLabel = (site: Pick<SiteState, 'name' | 'id'>): string => site.name.trim() || `Site ${site.id.slice(1)}`;

const feet = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`;

export function makePlan(state: AppState, windFor: (site: SiteState) => SiteWind): Plan {
  const { aircraft, marginPct, arrivalAglFt, reactionFt } = state;
  const blockers: string[] = [];
  const notes = new Map<string, string[]>();
  if (!aircraft) blockers.push('Choose an aircraft.');
  else if (aircraft.glideRatio === null || aircraft.bestGlideKt === null) blockers.push('Enter the aircraft’s glide ratio and best glide speed.');
  if (state.sites.length === 0) blockers.push('Tap the map to add a landing site.');
  if (marginPct === null || arrivalAglFt === null || reactionFt === null) blockers.push('Fix the highlighted safety setting.');
  if (blockers.length > 0 || !aircraft?.glideRatio || !aircraft.bestGlideKt || marginPct === null || arrivalAglFt === null || reactionFt === null)
    return { blockers, notes, rings: null };

  const settings: GlideSettings = {
    glideRatio: aircraft.glideRatio,
    bestGlideKt: aircraft.bestGlideKt,
    margin: marginPct / 100,
    windErrorKt: 0,
    arrivalAglFt,
    reactionFt,
  };

  const inputs: SiteInput[] = [];
  const windProblems = new Set<string>();
  for (const site of state.sites) {
    const wind = windFor(site);
    if ('problem' in wind) {
      notes.set(site.id, [wind.problem]);
      windProblems.add(wind.problem);
      continue;
    }
    if (site.elevationFt === null) {
      notes.set(site.id, [site.elevationFrom === 'loading' ? 'Looking up elevation…' : 'No rings until you enter the field elevation.']);
      continue;
    }
    const windErrorKt = state.windError === 'auto' ? wind.defaultErrorKt : state.windError;
    inputs.push({ id: site.id, lat: site.lat, lon: site.lon, elevationFt: site.elevationFt, wind: wind.levels, windErrorKt });
  }
  if (inputs.length === 0) {
    if (windProblems.size === 1 && notes.size === state.sites.length) return { blockers: [...windProblems], notes, rings: null };
    return { blockers: ['No site is ready yet. See the notes on each site.'], notes, rings: null };
  }

  const rings = computeRings(inputs, settings, ringAltitudes(state));
  for (const input of inputs) {
    const list = rings.bySite.get(input.id)!;
    const tooStrong = list.find((r) => r.kind === 'wind-too-strong');
    const drawn = list.some((r) => r.kind === 'ring');
    const site: string[] = [];
    if (tooStrong) site.push(`No ring at ${feet(tooStrong.altitudeFt)} or some altitudes above: the wind is too strong for your glide speed to count on reaching this site from every side.`);
    else if (!drawn) site.push(`All rings are below this site’s minimum of ${feet(input.elevationFt + arrivalAglFt + reactionFt)} MSL. Raise the highest ring.`);
    if (site.length) notes.set(input.id, site);
  }
  return { blockers, notes, rings };
}
