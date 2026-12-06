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
  const timeouts = new Map();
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
      focus() {},
      closest(selector) { return selector === 'button' && this.tagName === 'BUTTON' ? this : null; },
      reportValidity: () => true,
    };
  }
  for (const [, tag, id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)) {
    elements.set(id, element(id, tag.toUpperCase()));
  }
  elements.get('exportConfig').textContent = JSON.stringify(embedded);
  if (storageKey) elements.get('exportConfig').dataset.storageKey = storageKey;
  const phases = ['prepA', 'a', 'prepB', 'b'].map(phase => {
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
    document, structuredClone, console, Blob,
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
    setTimeout(fn, ms = 0) { const id = ++timerId; timeouts.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    confirm: () => true,
    __bellCount: 0,
  });
  vm.runInContext(appScript, context, { filename: 'Speakers_Cup_inline.js' });
  vm.runInContext('ringBell = () => { globalThis.__bellCount++; };', context);
  return {
    elements, phases, saved, document,
    run: code => vm.runInContext(code, context),
    state: () => JSON.parse(vm.runInContext('JSON.stringify({config, KEY, phase, phaseOrder, firstSpeaker, drawState, matchIndex, remaining, running, deadline})', context)),
    pendingTimeouts: () => [...timeouts.values()],
    advance(ms) {
      now += ms;
      for (const [id, timeout] of [...timeouts].sort((a, b) => a[1].at - b[1].at)) {
        if (timeouts.has(id) && timeout.at <= now) {
          timeouts.delete(id);
          timeout.fn();
        }
      }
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

function startMatch(app, face = 1) {
  app.run('randomDie = () => ' + face + ';');
  app.elements.get('rollDice').onclick();
  app.advance(2000);
  assert.equal(app.state().drawState, 'result');
  app.elements.get('beginMatch').onclick();
  assert.equal(app.state().drawState, 'done');
  return app;
}

function bootStarted(options, face = 1) {
  return startMatch(boot(options), face);
}

function assertConcealed(app) {
  assert.equal(app.state().phase, null);
  assert.equal(app.state().running, false);
  assert.equal(app.elements.get('matchup').hidden, true);
  assert.equal(app.elements.get('turns').hidden, true);
  assert.equal(app.elements.get('draw').hidden, false);
  for (const suffix of ['A', 'B']) {
    assert.equal(app.elements.get('question' + suffix).textContent, '');
    assert.equal(app.elements.get('hint' + suffix).textContent, '');
  }
}

const defaults = boot().state().config;
const configured = (title, extra = {}) => ({ ...structuredClone(defaults), title, ...extra });
const OLD_DEFAULT_TITLE = 'Young English Speakers Cup';
const DEFAULT_TITLE = 'English Speaking Stars';
const LEGACY_FIRST_TOPICS = {
  a: {
    question: 'If you had a magic wand, what would you change in the world?',
    hint: 'Think about a problem, your solution and who it would help.',
  },
  b: {
    question: 'If you could become an animal for one day, what would you do? Why?',
    hint: 'Think about its abilities and an adventure you could have.',
  },
};
const NEW_FIRST_TOPICS = {
  a: {
    question: 'If you could start a new school club, what would it be? Why?',
    hint: 'Explain what members would do and how the club would help pupils.',
  },
  b: {
    question: 'If you could plan a special class trip, where would you go? Why?',
    hint: 'Describe what your class would do there and what everyone could learn.',
  },
};

function distinctTopics() {
  const config = configured('Sequential speaking test', { prep: 10, speech: 20 });
  config.matches = config.matches.slice(0, 2).map((match, index) => ({
    ...match,
    a: { ...match.a, question: `A question marker ${index}`, hint: `A hint marker ${index}` },
    b: { ...match.b, question: `B question marker ${index}`, hint: `B hint marker ${index}` },
  }));
  return config;
}

function assertCurrentSpeaker(app, speaker) {
  const current = speaker.toLowerCase();
  const waiting = current === 'a' ? 'b' : 'a';
  const currentSuffix = current.toUpperCase();
  const waitingSuffix = waiting.toUpperCase();
  const match = app.state().config.matches[app.state().matchIndex];
  assert.equal(app.elements.get('speaker' + currentSuffix).hidden, false, 'Current speaker stage is visible');
  assert.equal(app.elements.get('speaker' + waitingSuffix).hidden, false, 'Both contestants remain visible');
  assert.equal(app.elements.get('topic' + currentSuffix).hidden, false, 'Current topic is visible');
  assert.equal(app.elements.get('topic' + waitingSuffix).hidden, true, 'Waiting topic is hidden');
  assert.equal(app.elements.get('locked' + currentSuffix).hidden, true);
  assert.equal(app.elements.get('locked' + waitingSuffix).hidden, false);
  assert.equal(app.elements.get('question' + currentSuffix).textContent, match[current].question);
  assert.equal(app.elements.get('hint' + currentSuffix).textContent, match[current].hint);
  assert.equal(app.elements.get('question' + waitingSuffix).textContent, '', 'Waiting question is removed from the display');
  assert.equal(app.elements.get('hint' + waitingSuffix).textContent, '', 'Waiting hint is removed from the display');
  for (const element of app.elements.values()) {
    for (const attribute of ['aria-label', 'aria-description', 'aria-valuetext', 'title']) {
      const accessibleText = element.attributes[attribute] || '';
      assert.ok(!accessibleText.includes(match[waiting].question), `${attribute} must not disclose the waiting question`);
      assert.ok(!accessibleText.includes(match[waiting].hint), `${attribute} must not disclose the waiting hint`);
    }
  }
}

test('fresh startup uses English Speaking Stars as the default title', () => {
  const app = boot();
  assert.equal(app.state().config.title, DEFAULT_TITLE);
  assert.equal(app.elements.get('eventTitle').textContent, DEFAULT_TITLE);
  assert.equal(app.state().drawState, 'ready');
  assert.equal(app.state().firstSpeaker, null);
  assertConcealed(app);
});

test('ready, rolling and result screens cannot reveal topics or run a phase', () => {
  const app = boot({ embedded: distinctTopics() });
  app.run('randomDie = () => 2;');
  const tryPhaseInputs = () => {
    for (const key of [' ', '1', '2', '3', '4', 'r']) app.key(key);
    app.elements.get('start').onclick();
    app.elements.get('nextPhase').onclick();
    for (const button of app.phases) button.onclick();
    app.run("selectPhase('prepB'); advancePhase(); toggleTimer();");
    assertConcealed(app);
  };
  app.elements.get('beginMatch').onclick();
  assert.equal(app.state().drawState, 'ready');
  tryPhaseInputs();
  app.elements.get('rollDice').onclick();
  assert.equal(app.state().drawState, 'rolling');
  tryPhaseInputs();
  app.advance(2000);
  assert.equal(app.state().drawState, 'result');
  assert.equal(app.state().firstSpeaker, 'b');
  tryPhaseInputs();
  app.elements.get('beginMatch').onclick();
  assertCurrentSpeaker(app, 'B');
});

test('odd and even dice results create the corresponding full turn order', () => {
  for (const face of [1, 2, 3, 4, 5, 6]) {
    const app = bootStarted({ embedded: distinctTopics() }, face);
    const first = face % 2 ? 'a' : 'b';
    const second = first === 'a' ? 'b' : 'a';
    const order = ['prep' + first.toUpperCase(), first, 'prep' + second.toUpperCase(), second];
    assert.equal(app.state().firstSpeaker, first);
    assert.deepEqual(app.state().phaseOrder, order);
    assert.deepEqual(app.phases.map(button => button.dataset.phase), order);
    assert.equal(app.elements.get('draw').hidden, true);
    assert.equal(app.elements.get('matchup').hidden, false);
    assert.equal(app.elements.get('turns').hidden, false);
    for (let step = 0; step < order.length; step++) {
      assert.equal(app.state().phase, order[step]);
      assert.equal(app.state().remaining, step % 2 ? 20 : 10);
      assertCurrentSpeaker(app, step < 2 ? first : second);
      const inactive = (step < 2 ? second : first).toUpperCase();
      assert.equal(app.elements.get('status' + inactive).textContent, step < 2 ? 'Waiting · topic hidden' : 'Listening now');
      if (step < 3) app.elements.get('nextPhase').onclick();
    }
    // Numbered shortcuts track the displayed sequence even when B goes first.
    for (let step = 0; step < order.length; step++) {
      app.key(String(step + 1));
      assert.equal(app.state().phase, order[step]);
      assertCurrentSpeaker(app, step < 2 ? first : second);
    }
  }
});

test('a completed draw cannot be rerolled or restart an active speaking timer', () => {
  const app = boot();
  app.run('randomDie = () => 1;');
  app.elements.get('rollDice').onclick();
  app.elements.get('rollDice').onclick();
  app.advance(2000);
  assert.equal(app.state().firstSpeaker, 'a');
  app.run('randomDie = () => 2;');
  app.elements.get('rollDice').onclick();
  app.advance(2000);
  assert.equal(app.state().firstSpeaker, 'a');
  app.elements.get('beginMatch').onclick();
  app.elements.get('start').onclick();
  app.advance(1200);
  app.elements.get('rollDice').onclick();
  app.elements.get('beginMatch').onclick();
  assert.equal(app.state().phase, 'prepA');
  assert.equal(app.state().running, true);
  assert.ok(Math.abs(app.state().remaining - 28.8) < 0.0001);
});

test('navigating during a roll cancels its callbacks and keeps the new match concealed', () => {
  const app = boot({ embedded: distinctTopics() });
  app.run('randomDie = () => 2;');
  app.elements.get('rollDice').onclick();
  app.advance(500);
  app.key('ArrowRight');
  assert.equal(app.state().matchIndex, 1);
  app.advance(10000);
  assert.equal(app.state().drawState, 'ready');
  assert.equal(app.state().firstSpeaker, null);
  assertConcealed(app);
  startMatch(app, 1);
  assert.equal(app.state().firstSpeaker, 'a');
  assertCurrentSpeaker(app, 'A');
});

test('saving settings during a roll cancels it and requires a fresh draw', () => {
  const app = boot({ embedded: distinctTopics() });
  app.run('randomDie = () => 2;');
  app.elements.get('rollDice').onclick();
  app.advance(500);
  app.elements.get('settings').onclick();
  app.elements.get('editPrep').value = '15';
  app.elements.get('editorForm').onsubmit({ preventDefault() {} });
  app.advance(10000);
  assert.equal(app.state().config.prep, 15);
  assert.equal(app.state().drawState, 'ready');
  assert.equal(app.state().firstSpeaker, null);
  assertConcealed(app);
  startMatch(app, 2);
  assert.equal(app.state().remaining, 15);
  assertCurrentSpeaker(app, 'B');
});

test('the exact former default title migrates in saved online and embedded offline settings', () => {
  const previous = configured(OLD_DEFAULT_TITLE, { prep: 17, speech: 43 });
  const expected = { ...structuredClone(previous), title: DEFAULT_TITLE };
  const online = boot({ saved: new Map([[ONLINE_KEY, JSON.stringify(previous)]]) });
  const offline = boot({ embedded: previous, storageKey: OFFLINE_KEY });
  for (const app of [online, offline]) {
    assert.deepEqual(app.state().config, expected, 'Migration preserves the configured matches and durations');
    assert.equal(app.elements.get('eventTitle').textContent, DEFAULT_TITLE);
  }
});

test('title migration preserves custom titles, including titles containing the former default', () => {
  for (const title of ['Classroom Speaking Challenge', OLD_DEFAULT_TITLE + ' — Class 6A']) {
    const previous = configured(title);
    const online = boot({ saved: new Map([[ONLINE_KEY, JSON.stringify(previous)]]) });
    const offline = boot({ embedded: previous, storageKey: OFFLINE_KEY });
    assert.deepEqual(online.state().config, previous);
    assert.deepEqual(offline.state().config, previous);
  }
});

test('legacy first-match topics migrate online and offline while preserving names, timing and later rounds', () => {
  const previous = configured('Custom school event', { prep: 23, speech: 71 });
  for (const speaker of ['a', 'b']) {
    Object.assign(previous.matches[0][speaker], LEGACY_FIRST_TOPICS[speaker], { name: 'Custom ' + speaker });
    Object.assign(previous.matches[1][speaker], LEGACY_FIRST_TOPICS[speaker]);
  }
  const expected = structuredClone(previous);
  for (const speaker of ['a', 'b']) Object.assign(expected.matches[0][speaker], NEW_FIRST_TOPICS[speaker]);
  for (const app of [
    boot({ saved: new Map([[ONLINE_KEY, JSON.stringify(previous)]]) }),
    boot({ embedded: previous, storageKey: OFFLINE_KEY }),
  ]) {
    assert.deepEqual(app.state().config, expected);
    startMatch(app);
    assertCurrentSpeaker(app, 'A');
    app.key('3');
    assertCurrentSpeaker(app, 'B');
  }
});

test('first-match topic migration preserves custom hints and fully customized questions', () => {
  for (const customQuestions of [false, true]) {
    const previous = configured('Teacher-authored prompts');
    for (const speaker of ['a', 'b']) {
      previous.matches[0][speaker].question = customQuestions ? 'Teacher question ' + speaker : LEGACY_FIRST_TOPICS[speaker].question;
      previous.matches[0][speaker].hint = 'Teacher hint ' + speaker;
    }
    const expected = structuredClone(previous);
    if (!customQuestions) for (const speaker of ['a', 'b']) expected.matches[0][speaker].question = NEW_FIRST_TOPICS[speaker].question;
    for (const app of [
      boot({ saved: new Map([[ONLINE_KEY, JSON.stringify(previous)]]) }),
      boot({ embedded: previous, storageKey: OFFLINE_KEY }),
    ]) assert.deepEqual(app.state().config, expected);
  }
});

test('four sequential phases use preparation and speech durations for their respective speakers', () => {
  const app = bootStarted({ embedded: configured('Phase durations', { prep: 17, speech: 43 }) });
  assert.equal(app.state().phase, 'prepA');
  assert.equal(app.state().remaining, 17);
  for (const [key, phase, seconds] of [['2', 'a', 43], ['3', 'prepB', 17], ['4', 'b', 43], ['1', 'prepA', 17]]) {
    assert.equal(app.key(key), true);
    assert.equal(app.state().phase, phase);
    assert.equal(app.state().remaining, seconds);
    assert.equal(app.state().running, false);
  }
});

test('the second topic stays concealed through either first speaker preparation, pause, reset and expiry', () => {
  for (const face of [1, 2]) {
    const app = bootStarted({ embedded: distinctTopics() }, face);
    const first = face % 2 ? 'a' : 'b';
    for (const [key, phase, duration] of [['1', 'prep' + first.toUpperCase(), 10], ['2', first, 20]]) {
      app.key(key);
      assert.equal(app.state().phase, phase);
      assertCurrentSpeaker(app, first);
      app.elements.get('start').onclick();
      app.advance(2500);
      assertCurrentSpeaker(app, first);
      app.elements.get('start').onclick();
      app.advance(30000);
      assert.equal(app.state().running, false);
      assertCurrentSpeaker(app, first);
      app.key('r');
      assert.equal(app.state().remaining, duration);
      assertCurrentSpeaker(app, first);
      app.elements.get('start').onclick();
      app.advance(duration * 1000);
      assert.equal(app.state().remaining, 0);
      assert.equal(app.state().running, false);
      assert.equal(app.state().phase, phase, 'Expiry does not reveal the next speaker');
      assertCurrentSpeaker(app, first);
    }
    assert.equal(app.bellCount(), 2);
  }
});

test('B preparation reveals B and conceals A, and B speech keeps the same topic', () => {
  const app = bootStarted({ embedded: distinctTopics() });
  app.key('3');
  assert.equal(app.state().phase, 'prepB');
  assertCurrentSpeaker(app, 'B');
  app.elements.get('start').onclick();
  app.advance(10000);
  assert.equal(app.state().phase, 'prepB');
  assertCurrentSpeaker(app, 'B');
  app.key('4');
  assert.equal(app.state().phase, 'b');
  assert.equal(app.state().remaining, 20);
  assertCurrentSpeaker(app, 'B');
  app.elements.get('start').onclick();
  app.advance(20000);
  assert.equal(app.state().phase, 'b');
  assertCurrentSpeaker(app, 'B');
});

test('moving forward or back stops the timer and returns to a fresh concealed draw', () => {
  const app = bootStarted({ embedded: distinctTopics() });
  for (const [key, index] of [['ArrowRight', 1], ['ArrowLeft', 0]]) {
    app.key('4');
    app.elements.get('start').onclick();
    app.advance(2300);
    assertCurrentSpeaker(app, 'B');
    app.key(key);
    assert.equal(app.state().matchIndex, index);
    assert.equal(app.state().firstSpeaker, null);
    assert.equal(app.state().drawState, 'ready');
    assert.equal(app.state().remaining, 10);
    assertConcealed(app);
    startMatch(app);
  }
});

test('the next-step button advances all four phases then opens the next match draw', () => {
  const app = bootStarted({ embedded: distinctTopics() });
  assert.equal(app.state().phase, 'prepA');
  assertCurrentSpeaker(app, 'A');
  const nextStep = app.elements.get('nextPhase');
  assert.equal(typeof nextStep.onclick, 'function');
  for (const [phase, seconds, speaker, matchIndex] of [
    ['a', 20, 'A', 0],
    ['prepB', 10, 'B', 0],
    ['b', 20, 'B', 0],
  ]) {
    app.elements.get('start').onclick();
    app.advance(1500);
    nextStep.onclick();
    assert.equal(app.state().phase, phase);
    assert.equal(app.state().matchIndex, matchIndex);
    assert.equal(app.state().remaining, seconds);
    assert.equal(app.state().running, false, 'Advancing requires an explicit start for the next timer');
    assertCurrentSpeaker(app, speaker);
    app.advance(1000);
    assert.equal(app.state().remaining, seconds, 'The previous interval cannot run the new phase timer');
  }
  nextStep.onclick();
  assert.equal(app.state().matchIndex, 1);
  assert.equal(app.state().drawState, 'ready');
  assertConcealed(app);
});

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

test('offline download clears the current matchup and starts at a fresh draw with edited settings', () => {
  const app = bootStarted({ embedded: distinctTopics() }, 2);
  app.key('2');
  app.key('f');
  app.elements.get('settings').onclick();
  app.elements.get('editTitle').value = 'Offline classroom edition';
  const copies = new Map();
  for (const [id, source] of [...app.elements, ['body', app.document.body]]) {
    const copy = {
      textContent: source.textContent, hidden: source.hidden, open: source.open,
      dataset: { ...source.dataset }, classList: classList(),
      setAttribute(name) { this[name] = true; },
      removeAttribute(name) { this[name] = false; },
    };
    for (const name of ['active', 'winner', 'rolling', 'presentation']) {
      if (source.classList.contains(name)) copy.classList.add(name);
    }
    copies.set(id, copy);
  }
  app.document.documentElement = {
    cloneNode() {
      return { querySelector: selector => copies.get(selector === 'body' ? 'body' : selector.slice(1)), outerHTML: html };
    },
  };
  app.run('download = (blob, name) => { globalThis.__downloadName = name; };');
  app.elements.get('downloadApp').onclick();
  assert.equal(app.run('globalThis.__downloadName'), 'English_Speaking_Stars_Offline.html');
  assert.equal(JSON.parse(copies.get('exportConfig').textContent).title, 'Offline classroom edition');
  assert.match(copies.get('exportConfig').dataset.storageKey, /^elite-speakers-cup-offline-/);
  assert.equal(copies.get('matchup').hidden, true);
  assert.equal(copies.get('turns').hidden, true);
  assert.equal(copies.get('draw').hidden, false);
  assert.equal(copies.get('beginMatch').hidden, true);
  assert.equal(copies.get('rollDice').hidden, false);
  assert.equal(copies.get('rollDice').disabled, false);
  assert.equal(copies.get('diceFace').dataset.face, '1');
  assert.equal(copies.get('editor').open, false);
  assert.equal(copies.get('body').classList.contains('presentation'), false);
  for (const suffix of ['A', 'B']) {
    assert.equal(copies.get('question' + suffix).textContent, '');
    assert.equal(copies.get('hint' + suffix).textContent, '');
    assert.equal(copies.get('topic' + suffix).hidden, true);
    assert.equal(copies.get('locked' + suffix).hidden, false);
    assert.equal(copies.get('speaker' + suffix).hidden, false);
    assert.equal(copies.get('speaker' + suffix).classList.contains('active'), false);
    assert.equal(copies.get('draw' + suffix).classList.contains('winner'), false);
  }
  assert.equal(app.state().drawState, 'done', 'Export must not reset the live match');
  assert.equal(app.state().phase, 'b');
  assertCurrentSpeaker(app, 'B');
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
  const app = bootStarted({ embedded: configured('Timer test', { prep: 10 }) });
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
  assert.equal(app.elements.get('timerState').textContent, 'Time’s up! Choose the next step.');
});

test('phase and match shortcuts work while a button has focus', () => {
  const app = bootStarted();
  const target = app.elements.get('start');
  assert.equal(app.key('2', { target }), true);
  assert.equal(app.state().phase, 'a');
  assert.equal(app.state().remaining, 60);
  app.key('ArrowRight', { target });
  assert.equal(app.state().matchIndex, 1);
  assert.equal(app.state().phase, null);
  app.key('f', { target });
  assert.equal(app.document.body.classList.contains('presentation'), true);
});

test('repeated shortcuts are prevented without toggling or resetting', () => {
  const app = bootStarted();
  assert.equal(app.key(' ', { repeat: true }), true);
  assert.equal(app.state().running, false);
  app.key(' ');
  app.advance(2100);
  const before = app.state().remaining;
  app.key('r', { repeat: true });
  app.key('2', { target: app.elements.get('start'), repeat: true });
  assert.equal(app.state().running, true);
  assert.equal(app.state().phase, 'prepA');
  assert.equal(app.state().remaining, before);
});

test('Space on a focused button leaves native activation to toggle only once', () => {
  const app = bootStarted();
  const target = app.elements.get('start');
  assert.equal(app.key(' ', { target }), false);
  assert.equal(app.state().running, false);
  target.onclick(); // The browser's native button activation after keyup.
  assert.equal(app.state().running, true);
});

test('typing in settings never triggers global shortcuts', () => {
  const app = bootStarted();
  assert.equal(app.key('2', { target: app.elements.get('editTitle') }), false);
  assert.equal(app.state().phase, 'prepA');
  app.elements.get('settings').onclick();
  assert.equal(app.key('2'), false);
  assert.equal(app.state().phase, 'prepA');
});
