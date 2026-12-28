import { describe, expect, it } from 'vitest';

import { readBundledManifestFindings } from './actionSurfaceParity';

describe('bundled Action surface parity', () => {
  it('publishes UI Actions for agents unless explicitly person-only, and exposes UI and agent Actions to plugins', () => {
    expect(readBundledManifestFindings()).toEqual([]);
  });
});
