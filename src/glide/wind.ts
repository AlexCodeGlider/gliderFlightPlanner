const DEG = Math.PI / 180;

/** Wind at one altitude. Direction is where the wind blows FROM, in degrees TRUE. */
export interface WindLevel {
  altFt: number; // MSL
  dirTrue: number;
  speedKt: number;
  tempC?: number;
}

/** Wind at an altitude as components of the air's motion (positive east / north). */
export interface AirMotion {
  eastKt: number;
  northKt: number;
  tempC: number | undefined;
}

export function toMotion(level: WindLevel): AirMotion {
  return {
    eastKt: -level.speedKt * Math.sin(level.dirTrue * DEG),
    northKt: -level.speedKt * Math.cos(level.dirTrue * DEG),
    tempC: level.tempC,
  };
}

export function fromMotion(eastKt: number, northKt: number): { dirTrue: number; speedKt: number } {
  const speedKt = Math.hypot(eastKt, northKt);
  if (speedKt < 1e-9) return { dirTrue: 0, speedKt: 0 };
  return { dirTrue: (Math.atan2(-eastKt, -northKt) / DEG + 360) % 360, speedKt };
}

/**
 * Wind at any altitude, interpolating the east/north components between levels.
 * Outside the supplied levels the nearest level is held constant.
 * Throws when there is no wind data at all: callers must never mistake "unknown" for "calm".
 */
export function windAt(levels: readonly WindLevel[], altFt: number): AirMotion {
  const sorted = isSorted(levels) ? levels : [...levels].sort((a, b) => a.altFt - b.altFt);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) throw new Error('No wind data');
  if (altFt <= first.altFt) return toMotion(first);
  if (altFt >= last.altFt) return toMotion(last);
  let i = 1;
  while (sorted[i]!.altFt < altFt) i++;
  const lo = sorted[i - 1]!;
  const hi = sorted[i]!;
  const f = (altFt - lo.altFt) / (hi.altFt - lo.altFt);
  const a = toMotion(lo);
  const b = toMotion(hi);
  return {
    eastKt: a.eastKt + f * (b.eastKt - a.eastKt),
    northKt: a.northKt + f * (b.northKt - a.northKt),
    tempC: a.tempC !== undefined && b.tempC !== undefined ? a.tempC + f * (b.tempC - a.tempC) : undefined,
  };
}

function isSorted(levels: readonly WindLevel[]): boolean {
  for (let i = 1; i < levels.length; i++) if (levels[i]!.altFt < levels[i - 1]!.altFt) return false;
  return true;
}
