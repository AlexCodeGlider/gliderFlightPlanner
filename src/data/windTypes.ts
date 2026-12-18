/** Shared by the browser and the winds function. */
import type { WindLevel } from '../glide/wind.ts';

export interface WindPoint {
  lat: number;
  lon: number;
  /** Ground elevation in the forecast model, which is smoother than real terrain. */
  modelGroundFt: number;
  levels: WindLevel[];
}

export interface WindsResponse {
  model: 'HRRR' | 'GFS';
  /** ISO times. */
  run: string;
  valid: string;
  /** Set when HRRR should have been used but couldn't be. */
  fallback: boolean;
  points: WindPoint[];
}

export interface WindsError {
  error: string;
}

export const HOUR = 3_600_000;
export const MAX_DAYS = 7;
export const MAX_POINTS = 50;

/**
 * Sites in the same half-degree box share one NOAA request. Keys look like "68,-237" (latitude and
 * longitude in half degrees).
 */
export const boxOf = (lat: number, lon: number): string => `${Math.floor(lat * 2)},${Math.floor(lon * 2)}`;
