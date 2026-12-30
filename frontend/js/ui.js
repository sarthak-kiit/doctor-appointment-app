import { timeZone } from './session.js';

// Builds an element. Text is always inserted as text, never as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

let toastTimer;
export function toast(message, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = bad ? 'bad' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ''; }, 6000);
}

// Runs an action with its button disabled, and shows any error.
export async function run(button, action) {
  if (button) button.disabled = true;
  try {
    return await action();
  } catch (error) {
    toast(error.message, true);
    return undefined;
  } finally {
    if (button) button.disabled = false;
  }
}

export const button = (label, action, className) => h('button', {
  type: 'button', class: className, onclick: (e) => run(e.currentTarget, action),
}, label);

export function field(label, name, props = {}, hint = '') {
  const { options, multiline, value, ...rest } = props;
  let input;
  if (options) {
    input = h('select', { name, required: true, ...rest }, options.map(([id, text]) => h('option', { value: id }, text)));
  } else if (multiline) {
    input = h('textarea', { name, required: true, ...rest });
  } else {
    input = h('input', { name, required: true, ...rest });
  }
  if (value !== undefined) input.value = value;
  return h('label', {}, label, hint && h('small', {}, ` ${hint}`), input);
}

export function form(fields, submitLabel, action) {
  return h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      run(e.submitter, () => action(Object.fromEntries(new FormData(e.target))));
    },
  }, fields, h('button', {}, submitLabel));
}

export const title = (heading, text) => h('div', { class: 'intro' }, h('h1', {}, heading), text && h('p', { class: 'muted' }, text));
export const empty = (text) => h('div', { class: 'card muted' }, text);
export const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);

const format = (options) => {
  const f = new Intl.DateTimeFormat('en-IN', { timeZone, ...options });
  return (iso) => f.format(new Date(iso));
};
export const showDay = format({ weekday: 'short', day: 'numeric', month: 'short' });
export const showTime = format({ hour: 'numeric', minute: '2-digit' });
// A calendar date such as 2027-01-04, which has no time zone.
export const showDate = (date) => new Intl.DateTimeFormat('en-IN', {
  weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
}).format(new Date(date));
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
