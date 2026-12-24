import { describe, expect, it } from 'vitest';

import { assertNpmRegistryUrl } from './networkPolicy';

describe('npm network policy', () => {
  it.each(['file:///registry/x', 'https://user:secret@registry.example.test/x'])('rejects unsafe request URL %s', (url) => {
    expect(() => assertNpmRegistryUrl(url)).toThrow(/HTTP|credentials/i);
  });
});
