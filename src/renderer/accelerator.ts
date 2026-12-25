// Turns a key press into an Electron shortcut string ("accelerator"), and back into a label.
// Pure functions, so they can be tested without a browser.

export interface KeyPress {
  code: string;     // physical key, e.g. "KeyF", "Digit1", "F5": same on every keyboard layout
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean; // the Windows key
}

// "KeyF" → "F", "Digit7" → "7", "F5" → "F5", "Space" → "Space"; other keys aren't allowed
function keyName(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (code === 'Space') return 'Space';
  return null;
}

// Returns null while the combination isn't usable yet (e.g. only Ctrl is held down)
export function toAccelerator(press: KeyPress): string | null {
  const key = keyName(press.code);
  if (!key) return null;

  const modifiers: string[] = [];
  if (press.ctrlKey) modifiers.push('CommandOrControl');
  if (press.altKey) modifiers.push('Alt');
  if (press.shiftKey) modifiers.push('Shift');
  if (press.metaKey) modifiers.push('Super');

  // A global shortcut without Ctrl/Alt/Win would take over a normal key in EVERY app:
  // "F" or "Shift+F" would stop you typing an F, and "F9" would break debugging in your editor.
  if (!press.ctrlKey && !press.altKey && !press.metaKey) return null;

  return [...modifiers, key].join('+');
}

// "CommandOrControl+Alt+F" → "Ctrl+Alt+F"
export function acceleratorLabel(accelerator: string): string {
  return accelerator.replace('CommandOrControl', 'Ctrl').replace('Super', 'Win');
}
