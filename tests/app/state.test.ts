import { describe, expect, it } from 'vitest';
import { PRESETS, LIMITS } from '../../src/data/aircraft.ts';
import { inCoverage } from '../../src/data/coverage.ts';
import { lookUpElevation, parseElevation } from '../../src/data/elevation.ts';
import { defaultState, restore, ringAltitudes } from '../../src/state.ts';

describe('elevation lookup', () => {
  it('reads a normal answer, as a number or a string', () => {
    expect(parseElevation('{"value":776.9456746588487,"resolution":1}')).toBe(777);
    expect(parseElevation('{"value":"776.9"}')).toBe(777);
    expect(parseElevation('{"value":-200.4}')).toBe(-200);
    expect(parseElevation('{"value":0}')).toBe(0);
  });
  it('treats everything else as a failure, never as zero', () => {
    // The first one is what the service really sends, with HTTP 200, outside its coverage.
    for (const body of ['Invalid or missing input parameters.', '', '{}', 'null', '{"value":null}', '{"value":""}', '{"value":"abc"}', '{"value":-1000000}', '{"value":99999}', '[]'])
      expect(parseElevation(body), body).toBeNull();
  });
  it('returns null when the network fails, after one retry', async () => {
    let calls = 0;
    const failing = (async () => {
      calls++;
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    expect(await lookUpElevation(34, -118, failing)).toBeNull();
    expect(calls).toBe(2);
    expect(await lookUpElevation(34, -118, (async () => new Response('busy', { status: 503 })) as typeof fetch)).toBeNull();
  });
});

describe('coverage', () => {
  it('accepts the US and rejects clearly foreign points', () => {
    for (const [lat, lon] of [[34.2, -118.5], [61.2, -149.9], [21.3, -157.9], [18.4, -66], [44.9, -67]] as const) expect(inCoverage(lat, lon)).toBe(true);
    for (const [lat, lon] of [[47, 8], [51.5, 0], [-33, -70], [19.4, -99]] as const) expect(inCoverage(lat, lon)).toBe(false);
  });
});

describe('saved state', () => {
  it('starts fresh when nothing usable is stored', () => {
    for (const bad of [null, '', '{', 'null', '[]', '42']) expect(restore(bad)).toEqual(defaultState());
  });
  it('survives a round trip', () => {
    const s = defaultState();
    s.aircraft = { id: 'custom', name: 'N1', category: 'airplane', glideRatio: 8.5, bestGlideKt: 70 };
    s.sites = [{ id: 's1', name: 'Home', lat: 34, lon: -118, elevationFt: 800, elevationFrom: 'pilot', usgsFt: 777 }];
    s.marginPct = 40;
    s.manualWind = [{ altFt: 3000, dirTrue: 270, speedKt: 20 }];
    expect(restore(JSON.stringify(s))).toEqual(s);
  });
  it('drops out-of-range values instead of using them', () => {
    const s = restore(JSON.stringify({ marginPct: -50, arrivalAglFt: 0, clearanceFt: 0, windError: -10, ringEveryFt: 0, ringFromFt: 9000, ringToFt: 2000, sites: [{ lat: 34, lon: -118, elevationFt: 'x' }, { lat: 999, lon: 0 }], aircraft: { id: 'custom', glideRatio: 900, bestGlideKt: 70 } }));
    expect(s.marginPct).toBe(10);
    expect(s.arrivalAglFt).toBe(1000);
    expect(s.clearanceFt).toBe(1000);
    expect(s.windError).toBe('auto');
    expect(ringAltitudes(s).length).toBeGreaterThan(0);
    expect(s.sites).toHaveLength(1);
    expect(s.sites[0]).toMatchObject({ elevationFt: null, elevationFrom: 'loading' });
    expect(s.aircraft!.glideRatio).toBeNull();
  });
  it('uses current preset figures, not ones saved by an older version', () => {
    const s = restore(JSON.stringify({ aircraft: { id: 'c172s', name: 'old', category: 'airplane', glideRatio: 24, bestGlideKt: 50 } }));
    expect(s.aircraft).toMatchObject({ bestGlideKt: 68 });
    expect(s.aircraft!.glideRatio).toBeLessThan(10);
  });
});

describe('aircraft presets', () => {
  it('have unique ids and figures within the input limits', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const p of PRESETS) {
      const { glideRatio: r, bestGlideKt: v } = LIMITS[p.category];
      expect(p.glideRatio >= r[0] && p.glideRatio <= r[1] && p.bestGlideKt >= v[0] && p.bestGlideKt <= v[1], p.name).toBe(true);
    }
  });
  it('every airplane cites a document, page and conditions', () => {
    for (const p of PRESETS.filter((x) => x.category === 'airplane')) {
      expect(p.source?.document, p.name).toBeTruthy();
      expect(p.source?.page, p.name).toBeTruthy();
      expect(p.source?.conditions, p.name).toBeTruthy();
    }
  });
});
