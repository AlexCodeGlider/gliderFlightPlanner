import { describe, expect, it } from 'vitest';
import { makePlan, type SiteWind } from '../../src/planner.ts';
import { defaultState, type AppState, type SiteState } from '../../src/state.ts';
import { manualWind } from '../../src/ui/windPanel.ts';

const calm = (): SiteWind => ({ levels: [{ altFt: 0, dirTrue: 0, speedKt: 0 }], defaultErrorKt: 5 });
const site = (over: Partial<SiteState> = {}): SiteState => ({ id: 's1', name: 'Home', lat: 34, lon: -118, elevationFt: 800, elevationFrom: 'usgs', usgsFt: 800, ...over });
function ready(over: Partial<AppState> = {}): AppState {
  return { ...defaultState(), aircraft: { id: 'c172s', name: 'C172S', category: 'airplane', glideRatio: 9, bestGlideKt: 68 }, sites: [site()], ...over };
}

describe('plan', () => {
  it('draws rings when everything is known', () => {
    const p = makePlan(ready(), calm);
    expect(p.blockers).toEqual([]);
    expect(p.rings!.merged.some((m) => m.area.length)).toBe(true);
  });

  it.each([
    ['no aircraft', { aircraft: null }],
    ['unusable glide ratio', { aircraft: { id: 'custom', name: '', category: 'airplane' as const, glideRatio: null, bestGlideKt: 68 } }],
    ['no sites', { sites: [] }],
    ['unusable margin', { marginPct: null }],
    ['unusable arrival height', { arrivalAglFt: null }],
    ['unusable reaction height', { reactionFt: null }],
    ['elevation still loading', { sites: [site({ elevationFt: null, elevationFrom: 'loading' })] }],
    ['elevation failed', { sites: [site({ elevationFt: null, elevationFrom: 'failed' })] }],
  ])('draws nothing and says why: %s', (_, over) => {
    const p = makePlan(ready(over), calm);
    expect(p.rings).toBeNull();
    expect(p.blockers.length).toBeGreaterThan(0);
  });

  it('never falls back to calm when winds are missing', () => {
    const p = makePlan(ready(), () => ({ problem: 'Winds unavailable.' }));
    expect(p.rings).toBeNull();
    expect(p.blockers).toEqual(['Winds unavailable.']);
  });

  it('leaves out only the site with a problem and flags it', () => {
    const p = makePlan(ready({ sites: [site(), site({ id: 's2', elevationFt: null, elevationFrom: 'failed' })] }), calm);
    expect([...p.rings!.bySite.keys()]).toEqual(['s1']);
    expect(p.notes.get('s2')![0]).toMatch(/elevation/);
  });

  it('tells the pilot when wind removes rings', () => {
    const p = makePlan(ready(), () => ({ levels: [{ altFt: 0, dirTrue: 270, speedKt: 90 }], defaultErrorKt: 5 }));
    expect(p.notes.get('s1')![0]).toMatch(/too strong/);
    expect(p.rings!.merged.every((m) => m.area.length === 0)).toBe(true);
  });

  it('applies the source’s wind error unless the pilot picks one', () => {
    const width = (s: AppState) => {
      const ring = makePlan(s, calm).rings!.bySite.get('s1')!.at(-1)!;
      return ring.kind === 'ring' ? ring.rangesNm[0]! : 0;
    };
    expect(width(ready({ windError: 0 }))).toBeGreaterThan(width(ready()));
    expect(width(ready({ windError: 5 }))).toBe(width(ready()));
    expect(width(ready({ windError: 10 }))).toBeLessThan(width(ready()));
  });
});

describe('manual wind', () => {
  const wind = (rows: AppState['manualWind']) => manualWind(ready({ manualWind: rows }));
  it('needs complete, distinct rows', () => {
    expect(wind([])).toHaveProperty('problem');
    expect(wind([{ altFt: 3000, dirTrue: null, speedKt: 10 }])).toHaveProperty('problem');
    expect(wind([{ altFt: 3000, dirTrue: 10, speedKt: 10 }, { altFt: 3000, dirTrue: 50, speedKt: 20 }])).toHaveProperty('problem');
  });
  it('sorts rows by altitude', () => {
    const w = wind([{ altFt: 9000, dirTrue: 10, speedKt: 30 }, { altFt: 0, dirTrue: 20, speedKt: 5 }]);
    expect('levels' in w && w.levels.map((l) => l.altFt)).toEqual([0, 9000]);
  });

  it('says what it is waiting for while the only site has no elevation yet', () => {
    const plan = makePlan(ready({ sites: [site({ elevationFt: null, elevationFrom: 'loading' })] }), calm);
    expect(plan.rings).toBeNull();
    expect(plan.blockers).toEqual(['Looking up elevation…']);
  });
});
