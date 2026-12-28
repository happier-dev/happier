import { stripVTControlCharacters } from 'node:util';

export function terminalText(value: string, options?: { preserveLineBreaks: boolean }): string {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Bidi_Control}]/gu,
    character => options?.preserveLineBreaks && character === '\n' ? '\n' : ' ');
}
