import { describe, expect, it } from 'vitest';

import { assertSafeNpmHttpsUrl } from './networkPolicy';

describe('npm network policy', () => {
  it.each(['http://registry.example.test/x', 'https://user:secret@registry.example.test/x'])('rejects unsafe request URL %s', (url) => {
    expect(() => assertSafeNpmHttpsUrl(url)).toThrow(/https|credentials/i);
  });
});
