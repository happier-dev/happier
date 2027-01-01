import { describe, expect, it } from 'vitest';

import { readActionSurfaceFindings, readBundledManifestFindings } from './actionSurfaceParity';

describe('bundled Action surface parity', () => {
  it('loads every generated plugin manifest', () => {
    expect(readBundledManifestFindings()).toEqual([]);
  });

  it('publishes UI Actions for agents unless explicitly person-only, and exposes UI and agent Actions to plugins', () => {
    expect(readActionSurfaceFindings()).toEqual([]);
  });
});
