// Reads the title of the window the user is looking at, e.g.
// "main.ts - SearcheR - Visual Studio Code". Windows only for now;
// on other systems it returns null and SearcheR uses its other signals.

// koffi (a native library for calling Windows functions) is loaded only when first needed,
// and inside try/catch: if it can't load on some computer (blocked by antivirus, an unusual
// CPU, a missing system file…), SearcheR still starts and simply skips this signal.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

type TitleReader = () => string;

let readTitle: TitleReader | null | undefined; // undefined = not set up yet, null = not available

function setup(): TitleReader | null {
  if (process.platform !== 'win32') return null;
  try {
    const koffi = require('koffi') as typeof import('koffi');
    const user32 = koffi.load('user32.dll');
    const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
    const GetWindowTextW = user32.func(
      'int __stdcall GetWindowTextW(void* hWnd, _Out_ uint16_t* lpString, int nMaxCount)',
    );
    const buffer = Buffer.alloc(1024); // room for 512 UTF-16 characters

    return () => {
      const length = GetWindowTextW(GetForegroundWindow(), buffer, 512) as number;
      return buffer.toString('utf16le', 0, length * 2);
    };
  } catch {
    return null;
  }
}

export function getFocusedWindowTitle(): string | null {
  if (readTitle === undefined) readTitle = setup();
  if (!readTitle) return null;
  try {
    return readTitle() || null;
  } catch {
    return null;
  }
}
