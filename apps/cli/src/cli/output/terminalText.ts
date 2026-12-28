import { stripVTControlCharacters } from 'node:util';

export const terminalText = (value: string) => stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ');
