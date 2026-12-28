import test from 'node:test';
import assert from 'node:assert/strict';
import { installSoftKeyboard } from '../web/input-soft-keyboard.js';

function createSoftKeyboardHarness({ onBeforePaste = null } = {}) {
  const listeners = new Map();
  const stageListeners = new Map();
  const softKeyboard = {
    value: '\u200b',
    selectionStart: 1,
    selectionEnd: 1,
    inputMode: 'text',
    setAttribute() {},
    focus() {
      globalThis.document.activeElement = softKeyboard;
    },
    blur() {
      if (globalThis.document.activeElement === softKeyboard) globalThis.document.activeElement = null;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
  };
  const stage = {
    addEventListener(type, fn) {
      if (!stageListeners.has(type)) stageListeners.set(type, []);
      stageListeners.get(type).push(fn);
    },
  };

  globalThis.document = {
    activeElement: softKeyboard,
    getElementById: () => null,
  };

  const modifierBits = { ShiftLeft: 1, ControlLeft: 2, AltLeft: 4, MetaLeft: 8 };
  const latched = new Set();
  const events = [];
  let copyActions = 0;
  let pasteCalls = 0;

  const modifiers = () => {
    let bits = 0;
    for (const code of latched) bits |= modifierBits[code] || 0;
    return bits;
  };
  const consumeLatched = () => {
    const codes = [...latched];
    latched.clear();
    return codes;
  };
  const emitKey = (action, code, flags) => {
    events.push({ type: 'key', action, code, modifiers: flags });
  };
  const releaseLatchedCodes = (codes, emit) => {
    for (const code of codes) emit('up', code, modifiers());
  };
  const keyTap = (code, shift = false) => {
    const mods = modifiers();
    const consumed = latched.size && !modifierBits[code] ? consumeLatched() : [];
    if (shift && !(mods & 1)) emitKey('down', 'ShiftLeft', mods | 1);
    emitKey('down', code, shift ? mods | 1 : mods);
    emitKey('up', code, shift ? mods | 1 : mods);
    if (shift && !(mods & 1)) emitKey('up', 'ShiftLeft', mods);
    if (consumed.length) releaseLatchedCodes(consumed, emitKey);
  };
  const clearLatched = () => {
    const consumed = consumeLatched();
    if (consumed.length) releaseLatchedCodes(consumed, emitKey);
  };

  const api = installSoftKeyboard({
    stage,
    touchViewer: true,
    softKeyboard,
    latched,
    modifiers,
    send: (msg) => events.push(msg),
    transmit: (msg) => events.push(msg),
    emitKey,
    enqueue: (fn) => fn(),
    paste: (onDone, _onSkip, onFail) => {
      pasteCalls++;
      if (onBeforePaste) {
        onBeforePaste() ? onDone() : onFail?.();
      } else {
        onDone();
      }
    },
    keyTap,
    clearLatched,
    consumeLatched,
    releaseLatchedCodes,
    onBeforePaste,
    onRemoteClipboardAction: () => {
      copyActions++;
    },
  });

  function latch(code) {
    api.resetSoftKeyboardBuffer({
      flushComposition: !latched.has(code) && Boolean(modifierBits[code] & 14),
    });
    latched.add(code);
    emitKey('down', code, modifiers());
  }

  return {
    api,
    softKeyboard,
    latched,
    events,
    latch,
    getCopyActions: () => copyActions,
    getPasteCalls: () => pasteCalls,
  };
}

test('Meta latched + composing c emits KeyC shortcut, releases Meta, and suppresses trailing commit', () => {
  const h = createSoftKeyboardHarness();
  h.latch('MetaLeft');
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bc';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'c' });

  // Simulate IME trailing updates and commit after cancellation
  h.softKeyboard.value = '\u200bcat';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'cat' });
  h.softKeyboard.dispatch('compositionend', { data: 'cat' });
  h.softKeyboard.dispatch('input', { isComposing: false, inputType: 'insertFromComposition', data: 'cat' });

  assert.equal(h.latched.size, 0);
  assert.equal(h.getCopyActions(), 1);
  assert.deepEqual(h.events, [
    { type: 'key', action: 'down', code: 'MetaLeft', modifiers: 8 },
    { type: 'key', action: 'down', code: 'KeyC', modifiers: 8 },
    { type: 'key', action: 'up', code: 'KeyC', modifiers: 8 },
    { type: 'key', action: 'up', code: 'MetaLeft', modifiers: 0 },
  ]);
});

test('Meta latched + composing v uses onBeforePaste flow and suppresses trailing commit', () => {
  const h = createSoftKeyboardHarness({ onBeforePaste: () => true });
  h.latch('MetaLeft');
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bv';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'v' });
  h.softKeyboard.dispatch('compositionend', { data: 'v' });
  h.softKeyboard.dispatch('input', { isComposing: false, inputType: 'insertFromComposition', data: 'v' });

  assert.equal(h.latched.size, 0);
  assert.equal(h.getPasteCalls(), 1);
  assert.deepEqual(h.events, [
    { type: 'key', action: 'down', code: 'MetaLeft', modifiers: 8 },
    { type: 'key', action: 'down', code: 'KeyV', modifiers: 8 },
    { type: 'key', action: 'up', code: 'KeyV', modifiers: 8 },
    { type: 'key', action: 'up', code: 'MetaLeft', modifiers: 0 },
  ]);
});

test('Ctrl+Alt latched + composing t emits KeyT with both modifiers and releases both latches', () => {
  const h = createSoftKeyboardHarness();
  h.latch('ControlLeft');
  h.latch('AltLeft');
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bt';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 't' });
  h.softKeyboard.dispatch('compositionend', { data: 't' });
  h.softKeyboard.dispatch('input', { isComposing: false, inputType: 'insertFromComposition', data: 't' });

  assert.equal(h.latched.size, 0);
  assert.deepEqual(h.events, [
    { type: 'key', action: 'down', code: 'ControlLeft', modifiers: 2 },
    { type: 'key', action: 'down', code: 'AltLeft', modifiers: 6 },
    { type: 'key', action: 'down', code: 'KeyT', modifiers: 6 },
    { type: 'key', action: 'up', code: 'KeyT', modifiers: 6 },
    { type: 'key', action: 'up', code: 'ControlLeft', modifiers: 0 },
    { type: 'key', action: 'up', code: 'AltLeft', modifiers: 0 },
  ]);
});

test('Ctrl latched + composing digit 1 emits Digit1 shortcut without duplicate commit', () => {
  const h = createSoftKeyboardHarness();
  h.latch('ControlLeft');
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200b1';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: '1' });
  h.softKeyboard.dispatch('compositionend', { data: '1' });
  h.softKeyboard.dispatch('input', { isComposing: false, inputType: 'insertFromComposition', data: '1' });

  assert.equal(h.latched.size, 0);
  assert.deepEqual(h.events, [
    { type: 'key', action: 'down', code: 'ControlLeft', modifiers: 2 },
    { type: 'key', action: 'down', code: 'Digit1', modifiers: 2 },
    { type: 'key', action: 'up', code: 'Digit1', modifiers: 2 },
    { type: 'key', action: 'up', code: 'ControlLeft', modifiers: 0 },
  ]);
});

test('Shift-only latched does not hijack composing text and commits normally', async () => {
  const h = createSoftKeyboardHarness();
  h.latch('ShiftLeft');
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bC';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'C' });
  assert.deepEqual(h.events, [{ type: 'key', action: 'down', code: 'ShiftLeft', modifiers: 1 }]);

  h.softKeyboard.value = '\u200bCat';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'Cat' });
  h.softKeyboard.dispatch('compositionend', { data: 'Cat' });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(h.latched.size, 0);
  assert.deepEqual(h.events, [
    { type: 'key', action: 'down', code: 'ShiftLeft', modifiers: 1 },
    { type: 'text', text: 'Cat' },
    { type: 'key', action: 'up', code: 'ShiftLeft', modifiers: 0 },
  ]);
});

test('Meta latched + composing non-ASCII or multi-char does not fire premature shortcut', async () => {
  const h = createSoftKeyboardHarness();
  h.latch('MetaLeft');
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bㅎ';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'ㅎ' });
  assert.deepEqual(h.events, [{ type: 'key', action: 'down', code: 'MetaLeft', modifiers: 8 }]);

  h.softKeyboard.value = '\u200b한';
  h.softKeyboard.dispatch('compositionend', { data: '한' });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(h.latched.size, 0);
  assert.deepEqual(h.events, [
    { type: 'key', action: 'down', code: 'MetaLeft', modifiers: 8 },
    { type: 'text', text: '한' },
    { type: 'key', action: 'up', code: 'MetaLeft', modifiers: 0 },
  ]);
});

test('Latching Meta flushes pending composition before modifier down and suppresses duplicate commit', () => {
  const h = createSoftKeyboardHarness();
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bpre';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'pre' });
  assert.deepEqual(h.events, []);

  h.latch('MetaLeft');
  h.softKeyboard.dispatch('compositionend', { data: 'pre' });
  h.softKeyboard.dispatch('input', { isComposing: false, inputType: 'insertFromComposition', data: 'pre' });

  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bc';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'c' });
  h.softKeyboard.dispatch('compositionend', { data: 'c' });

  assert.equal(h.latched.size, 0);
  assert.deepEqual(h.events, [
    { type: 'text', text: 'pre' },
    { type: 'key', action: 'down', code: 'MetaLeft', modifiers: 8 },
    { type: 'key', action: 'down', code: 'KeyC', modifiers: 8 },
    { type: 'key', action: 'up', code: 'KeyC', modifiers: 8 },
    { type: 'key', action: 'up', code: 'MetaLeft', modifiers: 0 },
  ]);
});

test('Default resetSoftKeyboardBuffer cancels active composition without flushing', () => {
  const h = createSoftKeyboardHarness();
  h.softKeyboard.dispatch('compositionstart', {});
  h.softKeyboard.value = '\u200bthe';
  h.softKeyboard.dispatch('input', { isComposing: true, inputType: 'insertCompositionText', data: 'the' });

  h.api.resetSoftKeyboardBuffer();
  h.softKeyboard.dispatch('compositionend', { data: 'the' });
  h.softKeyboard.dispatch('input', { isComposing: false, inputType: 'insertFromComposition', data: 'the' });

  assert.deepEqual(h.events, []);
});
