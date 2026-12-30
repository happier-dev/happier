import { describe, expect, it } from 'vitest';

import { AGENTS_CORE } from '../../manifest.js';

describe('vendorHandoffPolicy', () => {
  it('exposes provider-general session storage support in the manifest', () => {
    expect(AGENTS_CORE.claude.sessionStorage).toEqual({ direct: true, persisted: true });
    expect(AGENTS_CORE.opencode.sessionStorage).toEqual({ direct: true, persisted: true });
    expect(AGENTS_CORE.codex.sessionStorage).toEqual({ direct: true, persisted: true });
    expect(AGENTS_CORE.pi.sessionStorage).toEqual({ direct: false, persisted: true });
  });
});
