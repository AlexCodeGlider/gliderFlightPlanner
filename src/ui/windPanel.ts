import type { SiteWind } from '../planner.ts';
import { RANGES, type AppState, type ManualWind } from '../state.ts';
import { h, numberField, type Field } from './dom.ts';
import type { Panel, PanelActions } from './panels.ts';

export const MANUAL_ERROR_KT = 5;

export function manualWind(state: AppState): SiteWind {
  if (state.manualWind.length === 0) return { problem: 'Enter the wind. For calm, add a row with 0 kt.' };
  const levels = state.manualWind.flatMap((w) =>
    w.altFt === null || w.dirTrue === null || w.speedKt === null ? [] : [{ altFt: w.altFt, dirTrue: w.dirTrue, speedKt: w.speedKt }],
  );
  if (levels.length !== state.manualWind.length) return { problem: 'Complete every wind row.' };
  if (new Set(levels.map((l) => l.altFt)).size !== levels.length) return { problem: 'Two wind rows have the same altitude.' };
  return { levels: levels.sort((a, b) => a.altFt - b.altFt), defaultErrorKt: MANUAL_ERROR_KT };
}

export function manualWindTable(state: AppState, act: PanelActions): { el: HTMLElement; sync(): void } {
  const rows = new Map<ManualWind, { el: HTMLElement; fields: Field[] }>();
  const body = h('div', { class: 'wind-rows' });
  const add = h('button', {
    class: 'button quiet',
    attrs: { type: 'button' },
    on: {
      click: () => {
        const top = Math.max(-3000, ...state.manualWind.map((w) => w.altFt ?? 0));
        state.manualWind.push({ altFt: Math.min(30_000, top + 3000), dirTrue: null, speedKt: null });
        act.changed();
      },
    },
  }, 'Add wind level');

  function row(wind: ManualWind) {
    const field = (key: keyof ManualWind, label: string, unit: string, range: readonly [number, number], step: number) =>
      numberField({
        label, unit, step, compact: true,
        range: () => range,
        get: () => wind[key],
        set: (v) => {
          wind[key] = v;
          act.changed();
        },
      });
    const fields = [
      field('altFt', 'Altitude', 'ft MSL', RANGES.windAltFt, 500),
      field('dirTrue', 'From', '°T', RANGES.windDir, 10),
      field('speedKt', 'Speed', 'kt', RANGES.windSpeed, 1),
    ];
    const remove = h('button', {
      class: 'icon',
      attrs: { type: 'button', 'aria-label': 'Remove wind level', title: 'Remove' },
      on: {
        click: () => {
          state.manualWind = state.manualWind.filter((w) => w !== wind);
          act.changed();
        },
      },
    }, '×');
    return { el: h('div', { class: 'wind-row' }, ...fields.map((f) => f.el), remove), fields };
  }

  return {
    el: h('div', { class: 'stack' }, body, add,
      h('p', { class: 'hint' }, 'Directions are true, as in forecasts. A runway or ATIS wind is magnetic. Wind is blended between rows, and the top and bottom rows carry on beyond the table. Used for every site.')),
    sync() {
      for (const [wind, r] of rows) {
        if (!state.manualWind.includes(wind)) {
          r.el.remove();
          rows.delete(wind);
        }
      }
      for (const wind of state.manualWind) {
        if (!rows.has(wind)) {
          const r = row(wind);
          rows.set(wind, r);
          body.append(r.el);
        }
        rows.get(wind)!.fields.forEach((f) => f.sync());
      }
      add.disabled = state.manualWind.length >= 12;
    },
  };
}

export function windPanel(state: AppState, act: PanelActions): Panel {
  const table = manualWindTable(state, act);
  return { el: h('section', { attrs: { id: 'panel-winds' } }, h('h2', {}, 'Winds'), table.el), sync: () => table.sync() };
}
