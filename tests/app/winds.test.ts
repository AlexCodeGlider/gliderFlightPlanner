import { describe, expect, it } from 'vitest';
import { forecastErrorKt, timeProblem, WindStore } from '../../src/data/winds.ts';
import { HOUR, type WindsResponse } from '../../src/data/windTypes.ts';
import { defaultState } from '../../src/state.ts';
import { fromInput, nextFullHour, toInput, zuluText } from '../../src/ui/time.ts';
import { siteWind } from '../../src/ui/windPanel.ts';

const NOW = Date.parse('2026-12-18T17:20:00Z');
const TIME = Date.parse('2026-12-18T22:00:00Z');
const A = { lat: 34.21, lon: -118.49 };
const level = { altFt: 1000, dirTrue: 270, speedKt: 20 };

function store(reply: (points: string[]) => Response | Promise<Response>) {
  const calls: string[] = [];
  let clock = NOW;
  let changes = 0;
  const s = new WindStore(
    () => changes++,
    (async (url: string) => {
      calls.push(url);
      return reply(new URL(url, 'https://x.test').searchParams.get('at')!.split(';'));
    }) as unknown as typeof fetch,
    () => clock,
  );
  return { s, calls, changes: () => changes, advance: (ms: number) => (clock += ms) };
}
const good = (over: Partial<WindsResponse> = {}) => (points: string[]) =>
  Response.json({ model: 'HRRR', run: '2026-12-18T16:00:00.000Z', valid: new Date(TIME).toISOString(), fallback: false, points: points.map(() => ({ lat: 0, lon: 0, modelGroundFt: 0, levels: [level] })), ...over });
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('wind store', () => {
  it('loads once, grouping nearby sites into one request', async () => {
    const t = store(good());
    t.s.load([A, { lat: 34.3, lon: -118.2 }, { lat: 42.25, lon: -71.25 }], TIME);
    t.s.load([A], TIME);
    expect(t.calls).toHaveLength(2);
    expect(t.s.get(A, TIME).state).toBe('loading');
    await settle();
    expect(t.s.get(A, TIME)).toMatchObject({ state: 'ready', forecast: { model: 'HRRR' } });
    expect(t.s.get(A, TIME + HOUR).state).toBe('loading'); // another time is never answered from this one
  });

  it('winds over an hour old stop counting and are fetched again', async () => {
    const t = store(good());
    t.s.load([A], TIME);
    await settle();
    t.advance(HOUR + 1);
    expect(t.s.get(A, TIME).state).toBe('loading');
    t.s.load([A], TIME);
    expect(t.calls).toHaveLength(2);
  });

  it.each([
    ['network failure', () => { throw new TypeError('offline'); }],
    ['server error', () => Response.json({ error: 'NOAA is down.' }, { status: 502 })],
    ['web page instead of data', () => new Response('<html>')],
    ['another time', good({ valid: '2026-12-18T21:00:00.000Z' })],
    ['missing point', good({ points: [] })],
    ['empty profile', good({ points: [{ lat: 0, lon: 0, modelGroundFt: 0, levels: [] }] })],
  ])('reports a failure and waits for a retry: %s', async (_, reply) => {
    const t = store(reply as () => Response);
    t.s.load([A], TIME);
    await settle();
    expect(t.s.get(A, TIME).state).toBe('failed');
    t.s.load([A], TIME);
    expect(t.calls).toHaveLength(1);
    t.s.load([A], TIME, true);
    expect(t.calls).toHaveLength(2);
  });
});

describe('wind for a site', () => {
  const state = { ...defaultState(), plannedTime: TIME };
  const ready = (model: 'HRRR' | 'GFS') => ({ state: 'ready' as const, forecast: { model, run: '2026-12-18T16:00:00Z', valid: new Date(TIME).toISOString(), fallback: false, point: { ...A, modelGroundFt: 0, levels: [level] } } });

  it('uses forecast levels with the model’s error allowance', () => {
    expect(siteWind(state, ready('HRRR'), NOW)).toEqual({ levels: [level], defaultErrorKt: 5 });
    expect(siteWind(state, ready('GFS'), NOW)).toMatchObject({ defaultErrorKt: 10 });
  });
  it('gives a reason instead of winds when loading, failed, passed, too far off or unset', () => {
    expect(siteWind(state, { state: 'loading' }, NOW)).toHaveProperty('problem');
    expect(siteWind(state, { state: 'failed', problem: 'x' }, NOW)).toEqual({ problem: 'x' });
    expect(siteWind(state, ready('HRRR'), TIME + HOUR)).toMatchObject({ problem: expect.stringContaining('passed') });
    expect(siteWind(state, ready('HRRR'), TIME - 8 * 24 * HOUR)).toMatchObject({ problem: expect.stringContaining('7 days') });
    expect(siteWind({ ...state, plannedTime: null }, ready('HRRR'), NOW)).toHaveProperty('problem');
  });
  it('allows more error further ahead', () => {
    const f = (days: number) => forecastErrorKt({ model: 'GFS', run: new Date(NOW).toISOString(), valid: new Date(NOW + days * 24 * HOUR).toISOString() });
    expect([f(1), f(3), f(5)]).toEqual([10, 10, 15]);
  });
});

describe('times', () => {
  it('round-trips through the input in Zulu and local', () => {
    expect(toInput(TIME, true)).toBe('2026-12-18T22:00');
    expect(fromInput('2026-12-18T22:00', true)).toBe(TIME);
    expect(fromInput(toInput(TIME, false), false)).toBe(TIME);
    expect(fromInput('', false)).toBeNull();
    expect(zuluText(TIME)).toBe('Fri 18 Dec 2200Z');
  });
  it('picks the next full hour, and knows when a time has passed', () => {
    expect(nextFullHour(NOW)).toBe(Date.parse('2026-12-18T18:00:00Z'));
    expect(nextFullHour(TIME)).toBe(TIME + HOUR);
    expect(timeProblem(NOW, NOW)).toBeNull();
    expect(timeProblem(NOW - HOUR, NOW)).toMatch(/passed/);
  });
});
