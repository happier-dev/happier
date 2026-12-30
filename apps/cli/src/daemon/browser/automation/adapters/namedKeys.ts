const CDP_NAMED_KEY_CODES: Readonly<Record<string, number>> = { Backspace: 8, Tab: 9, Enter: 13, Shift: 16,
  Control: 17, Alt: 18, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46, Meta: 91 };

/** The key code of a key that has a name instead of a character. */
export function readBrowserNamedKeyCode(key: string): number | undefined {
  return /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key) ? 111 + Number(key.slice(1))
    : Object.hasOwn(CDP_NAMED_KEY_CODES, key) ? CDP_NAMED_KEY_CODES[key] : undefined;
}
