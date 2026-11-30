'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../docs/speakers-cup/index.html'), 'utf8');
const appScript = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
const ONLINE_KEY = 'elite-speakers-cup-v1';
const OFFLINE_KEY = 'elite-speakers-cup-offline-test-copy';

function classList() {
  const values = new Set();
  return {
    add: (...names) => names.forEach(name => values.add(name)),
    remove: (...names) => names.forEach(name => values.delete(name)),
    contains: name => values.has(name),
    toggle(name, force) {
      const enabled = force === undefined ? !values.has(name) : force;
      if (enabled) values.add(name); else values.delete(name);
      return enabled;
    },
  };
}

function boot({ embedded = null, storageKey, saved = new Map(), storageDenied = false } = {}) {
  const handlers = new Map();
  const elements = new Map();
  const intervals = new Map();
  let now = 0;
  let timerId = 0;
  function element(id, tagName = 'DIV') {
    return {
      id, tagName, textContent: '', value: '', open: false, hidden: false,
      dataset: {}, style: {}, attributes: {}, classList: classList(),
      setAttribute(name, value) { this.attributes[name] = String(value); },
      addEventListener(name, fn) { this[name] = fn; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      closest(selector) { return selector === 'button' && this.tagName === 'BUTTON' ? this : null; },
      reportValidity: () => true,
    };
  }
  for (const [, tag, id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)) {
    elements.set(id, element(id, tag.toUpperCase()));
  }
  elements.get('exportConfig').textContent = JSON.stringify(embedded);
  if (storageKey) elements.get('exportConfig').dataset.storageKey = storageKey;
  const phases = ['prep', 'a', 'b'].map(phase => {
    const button = element('phase-' + phase, 'BUTTON');
    button.dataset.phase = phase;
    return button;
  });
  const document = {
    body: element('body', 'BODY'),
    getElementById(id) {
      assert.ok(elements.has(id), 'App requested an existing element: ' + id);
      return elements.get(id);
    },
    querySelectorAll(selector) {
      assert.equal(selector, '[data-phase]');
      return phases;
    },
    addEventListener(name, fn) { handlers.set(name, fn); },
  };
  const context = vm.createContext({
    document, structuredClone, console,
    window: {},
    performance: { now: () => now },
    localStorage: {
      getItem(key) {
        if (storageDenied) throw new Error('Storage unavailable');
        return saved.get(key) ?? null;
      },
      setItem(key, value) {
        if (storageDenied) throw new Error('Storage unavailable');
        saved.set(key, value);
      },
    },
    setInterval(fn, ms) { const id = ++timerId; intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout() { return ++timerId; },
    clearTimeout() {},
    confirm: () => true,
    __bellCount: 0,
  });
  vm.runInContext(appScript, context, { filename: 'Speakers_Cup_inline.js' });
  vm.runInContext('ringBell = () => { globalThis.__bellCount++; };', context);
  return {
    elements, phases, saved, document,
    run: code => vm.runInContext(code, context),
    state: () => JSON.parse(vm.runInContext('JSON.stringify({config, KEY, phase, matchIndex, remaining, running, deadline})', context)),
    advance(ms) {
      now += ms;
      // A deadline-based timer must remain correct even if a browser delays ticks.
      for (const [id, interval] of [...intervals]) {
        if (intervals.has(id)) interval.fn();
      }
    },
    key(key, { target = document.body, repeat = false } = {}) {
      let prevented = false;
      handlers.get('keydown')({ key, target, repeat, preventDefault() { prevented = true; } });
      return prevented;
    },
    bellCount: () => context.__bellCount,
  };
}

const defaults = boot().state().config;
const configured = (title, extra = {}) => ({ ...structuredClone(defaults), title, ...extra });

test('online startup restores saved configuration', () => {
  const saved = new Map([[ONLINE_KEY, JSON.stringify(configured('Saved online'))]]);
  const app = boot({ saved });
  assert.equal(app.state().config.title, 'Saved online');
  assert.equal(app.elements.get('eventTitle').textContent, 'Saved online');
});

test('a fresh offline copy uses embedded settings and its own storage namespace', () => {
  const saved = new Map([[ONLINE_KEY, JSON.stringify(configured('Other online class'))]]);
  const app = boot({ embedded: configured('Offline handout'), storageKey: OFFLINE_KEY, saved });
  assert.equal(app.state().config.title, 'Offline handout');
  assert.equal(app.state().KEY, OFFLINE_KEY);
});

test('saving offline edits survives reload without overwriting online settings', () => {
  const embedded = configured('Original offline export');
  const online = JSON.stringify(configured('Online unchanged'));
  const saved = new Map([[ONLINE_KEY, online]]);
  const app = boot({ embedded, storageKey: OFFLINE_KEY, saved });
  app.elements.get('settings').onclick();
  app.elements.get('editTitle').value = 'Edited in classroom';
  app.elements.get('editorForm').onsubmit({ preventDefault() {} });
  assert.equal(app.state().config.title, 'Edited in classroom');
  const reloaded = boot({ embedded, storageKey: OFFLINE_KEY, saved });
  assert.equal(reloaded.state().config.title, 'Edited in classroom');
  assert.equal(saved.get(ONLINE_KEY), online);
  assert.equal(JSON.parse(saved.get(OFFLINE_KEY)).title, 'Edited in classroom');
});

test('embedded settings survive denied or corrupt storage', () => {
  const embedded = configured('Reliable offline settings');
  const denied = boot({ embedded, storageKey: OFFLINE_KEY, storageDenied: true });
  assert.equal(denied.state().config.title, embedded.title);
  const corrupt = boot({ embedded, storageKey: OFFLINE_KEY, saved: new Map([[OFFLINE_KEY, '{broken json']]) });
  assert.equal(corrupt.state().config.title, embedded.title);
  const invalid = boot({ embedded, storageKey: OFFLINE_KEY, saved: new Map([[OFFLINE_KEY, '{"version":1,"matches":[null]}']]) });
  assert.equal(invalid.state().config.title, embedded.title);
});

test('null match data is rejected without throwing', () => {
  const app = boot();
  assert.equal(app.run('valid({...defaults, matches:[null]})'), false);
  assert.equal(app.run('readConfig(JSON.stringify({...defaults, matches:[null]}))'), null);
});

test('pause and resume preserve the remaining time, and expiry rings once', () => {
  const app = boot({ embedded: configured('Timer test', { prep: 10 }) });
  app.elements.get('start').onclick();
  app.advance(2400);
  assert.ok(Math.abs(app.state().remaining - 7.6) < 0.0001);
  app.elements.get('start').onclick();
  assert.equal(app.state().running, false);
  app.advance(20000);
  assert.ok(Math.abs(app.state().remaining - 7.6) < 0.0001);
  app.elements.get('start').onclick();
  app.advance(7500);
  assert.equal(app.state().running, true);
  assert.equal(app.elements.get('timer').textContent, 1);
  app.advance(100);
  assert.equal(app.state().remaining, 0);
  assert.equal(app.state().running, false);
  assert.equal(app.bellCount(), 1);
  app.advance(20000);
  assert.equal(app.bellCount(), 1);
  assert.equal(app.elements.get('timerState').textContent, 'Time’s up!');
});

test('phase and match shortcuts work while a button has focus', () => {
  const app = boot();
  const target = app.elements.get('start');
  assert.equal(app.key('2', { target }), true);
  assert.equal(app.state().phase, 'a');
  assert.equal(app.state().remaining, 60);
  app.key('ArrowRight', { target });
  assert.equal(app.state().matchIndex, 1);
  assert.equal(app.state().phase, 'prep');
  app.key('f', { target });
  assert.equal(app.document.body.classList.contains('presentation'), true);
});

test('repeated shortcuts are prevented without toggling or resetting', () => {
  const app = boot();
  assert.equal(app.key(' ', { repeat: true }), true);
  assert.equal(app.state().running, false);
  app.key(' ');
  app.advance(2100);
  const before = app.state().remaining;
  app.key('r', { repeat: true });
  app.key('2', { target: app.elements.get('start'), repeat: true });
  assert.equal(app.state().running, true);
  assert.equal(app.state().phase, 'prep');
  assert.equal(app.state().remaining, before);
});

test('Space on a focused button leaves native activation to toggle only once', () => {
  const app = boot();
  const target = app.elements.get('start');
  assert.equal(app.key(' ', { target }), false);
  assert.equal(app.state().running, false);
  target.onclick(); // The browser's native button activation after keyup.
  assert.equal(app.state().running, true);
});

test('typing in settings never triggers global shortcuts', () => {
  const app = boot();
  assert.equal(app.key('2', { target: app.elements.get('editTitle') }), false);
  assert.equal(app.state().phase, 'prep');
  app.elements.get('settings').onclick();
  assert.equal(app.key('2'), false);
  assert.equal(app.state().phase, 'prep');
});
