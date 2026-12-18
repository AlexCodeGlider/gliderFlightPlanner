type Child = Node | string | null | undefined | false;

interface Props {
  class?: string;
  attrs?: Record<string, string | number | boolean | undefined>;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (event: HTMLElementEventMap[K]) => void }>;
}

/** Creates an element. Strings always become text nodes, never HTML, so names typed by users are safe. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  for (const [name, value] of Object.entries(props.attrs ?? {})) {
    if (value === undefined || value === false) continue;
    el.setAttribute(name, value === true ? '' : String(value));
  }
  for (const [name, handler] of Object.entries(props.on ?? {})) el.addEventListener(name, handler as EventListener);
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

export const ft = (value: number): string => `${Math.round(value).toLocaleString('en-US')} ft`;

let nextId = 0;

export interface Field {
  el: HTMLElement;
  sync(): void;
}

export interface NumberFieldOptions {
  label: string;
  unit?: string;
  range: () => readonly [number, number];
  step?: number;
  hint?: () => string;
  get: () => number | null;
  /** Receives null while the typed value is missing or out of range. */
  set: (value: number | null) => void;
  readOnly?: () => boolean;
  compact?: boolean;
}

export function numberField(o: NumberFieldOptions): Field {
  const id = `f${++nextId}`;
  const input = h('input', {
    attrs: { id, type: 'number', inputmode: 'decimal', step: o.step ?? 1, 'aria-describedby': `${id}-hint` },
    on: {
      input: () => {
        o.set(read());
        show();
      },
    },
  });
  const hint = h('p', { class: 'hint', attrs: { id: `${id}-hint` } });

  function read(): number | null {
    const value = input.valueAsNumber;
    const [min, max] = o.range();
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  }
  function show(): void {
    const [min, max] = o.range();
    const bad = o.get() === null;
    input.setAttribute('aria-invalid', String(bad));
    const text = bad ? `Enter ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}${o.unit ? ` ${o.unit}` : ''}.` : (o.hint?.() ?? '');
    hint.textContent = text;
    hint.classList.toggle('error', bad);
    hint.hidden = text === '';
  }

  return {
    el: h(
      'div',
      { class: o.compact ? 'field compact' : 'field' },
      h('label', { attrs: { for: id } }, o.label),
      h('div', { class: 'input' }, input, o.unit ? h('span', { class: 'unit', attrs: { 'aria-hidden': true } }, o.unit) : null),
      hint,
    ),
    sync() {
      const value = o.get();
      const [min, max] = o.range();
      input.min = String(min);
      input.max = String(max);
      input.readOnly = o.readOnly?.() ?? false;
      if (value !== null && document.activeElement !== input && input.valueAsNumber !== value) input.value = String(value);
      if (value === null && read() !== null) input.value = '';
      show();
    },
  };
}

export function selectField<T extends string | number>(o: {
  label: string;
  options: () => { value: T; label: string }[];
  get: () => T;
  set: (value: T) => void;
  hint?: () => string;
}): Field {
  const id = `f${++nextId}`;
  const select = h('select', {
    attrs: { id },
    on: {
      change: () => {
        const chosen = o.options().find((x) => String(x.value) === select.value);
        if (chosen) o.set(chosen.value);
      },
    },
  });
  const hint = h('p', { class: 'hint' });
  return {
    el: h('div', { class: 'field' }, h('label', { attrs: { for: id } }, o.label), h('div', { class: 'input' }, select), hint),
    sync() {
      const options = o.options();
      const key = options.map((x) => `${x.value}|${x.label}`).join('\n');
      if (select.dataset.key !== key) {
        select.dataset.key = key;
        select.replaceChildren(...options.map((x) => h('option', { attrs: { value: x.value } }, x.label)));
      }
      select.value = String(o.get());
      hint.textContent = o.hint?.() ?? '';
      hint.hidden = hint.textContent === '';
    },
  };
}
