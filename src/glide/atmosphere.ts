/**
 * Standard-atmosphere relations (troposphere, valid to about 36,000 ft).
 * Altitudes are feet MSL, speeds knots, temperatures °C.
 */
const T0_K = 288.15;
const LAPSE_K_PER_FT = 0.0019812;
const PRESSURE_EXPONENT = 5.25588;

export function isaTempC(altFt: number): number {
  return T0_K - LAPSE_K_PER_FT * altFt - 273.15;
}

/** Air density relative to sea-level standard. Uses forecast temperature when there is one. */
export function densityRatio(altFt: number, tempC?: number): number {
  const delta = (1 - (LAPSE_K_PER_FT * altFt) / T0_K) ** PRESSURE_EXPONENT;
  const theta = ((tempC ?? isaTempC(altFt)) + 273.15) / T0_K;
  return delta / theta;
}

/** True airspeed for a calibrated airspeed. Compressibility is ignored (negligible at glide speeds). */
export function trueAirspeed(casKt: number, altFt: number, tempC?: number): number {
  return casKt / Math.sqrt(densityRatio(altFt, tempC));
}
