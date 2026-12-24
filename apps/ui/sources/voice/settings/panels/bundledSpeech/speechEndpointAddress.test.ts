import { describe, expect, it } from 'vitest';

import { normalizeSpeechEndpointAddress } from './speechEndpointAddress';

describe('speech endpoint address', () => {
  it.each([
    [' http://localhost:11434/v1 ', 'http://localhost:11434/v1'],
    ['HTTPS://speech.example:443/v1', 'https://speech.example/v1'],
    ['   ', ''],
    ['not an address', null],
    ['https://speech.example/v1?key=secret', null],
  ])('stores %s as %s', (value, stored) => {
    expect(normalizeSpeechEndpointAddress(value)).toBe(stored);
  });
});
