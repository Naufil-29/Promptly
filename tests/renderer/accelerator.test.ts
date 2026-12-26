import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceleratorLabel, toAccelerator, type KeyPress } from '../../src/renderer/accelerator.js';

function press(code: string, mods: Partial<KeyPress> = {}): KeyPress {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods };
}

test('Ctrl+Alt+F', () => {
  assert.equal(toAccelerator(press('KeyF', { ctrlKey: true, altKey: true })), 'CommandOrControl+Alt+F');
});

test('modifier order is always the same', () => {
  assert.equal(
    toAccelerator(press('Digit1', { shiftKey: true, ctrlKey: true })),
    'CommandOrControl+Shift+1',
  );
});

test('a plain letter, or Shift + letter, is refused', () => {
  assert.equal(toAccelerator(press('KeyF')), null);
  assert.equal(toAccelerator(press('KeyF', { shiftKey: true })), null);
});

test('only a modifier held down → not finished yet', () => {
  assert.equal(toAccelerator(press('ControlLeft', { ctrlKey: true })), null);
});

test('function keys need a modifier too', () => {
  assert.equal(toAccelerator(press('F9')), null);
  assert.equal(toAccelerator(press('F9', { altKey: true })), 'Alt+F9');
});

test('labels are friendly', () => {
  assert.equal(acceleratorLabel('CommandOrControl+Alt+F'), 'Ctrl+Alt+F');
  assert.equal(acceleratorLabel('Super+Shift+S'), 'Win+Shift+S');
});
