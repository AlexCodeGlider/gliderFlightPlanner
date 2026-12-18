import { describe, expect, it } from 'vitest';
import { LIMITS, PRESETS } from '../../src/data/aircraft.ts';

describe('aircraft presets', () => {
  it('have unique ids and values inside the limits', () => {
    expect(new Set(PRESETS.map((a) => a.id)).size).toBe(PRESETS.length);
    for (const a of PRESETS) {
      const { glideRatio, bestGlideKt } = LIMITS[a.category];
      expect(a.glideRatio, a.name).toBeGreaterThanOrEqual(glideRatio[0]);
      expect(a.glideRatio, a.name).toBeLessThanOrEqual(glideRatio[1]);
      expect(a.bestGlideKt, a.name).toBeGreaterThanOrEqual(bestGlideKt[0]);
      expect(a.bestGlideKt, a.name).toBeLessThanOrEqual(bestGlideKt[1]);
    }
  });

  it('cite a document, page and conditions for every airplane', () => {
    for (const a of PRESETS.filter((p) => p.category === 'airplane')) {
      expect(a.source?.document, a.name).toBeTruthy();
      expect(a.source?.page, a.name).toBeTruthy();
      expect(a.source?.conditions, a.name).toBeTruthy();
    }
  });

  it('never round a handbook distance up, or drift far below it', () => {
    for (const a of PRESETS) {
      const r = a.source?.reading;
      if (!r) continue;
      const book = (r.distanceNm * 6076.12) / r.heightFt;
      expect(a.glideRatio, a.name).toBeLessThanOrEqual(book);
      expect(a.glideRatio, a.name).toBeGreaterThan(book - 0.12);
    }
  });
});
