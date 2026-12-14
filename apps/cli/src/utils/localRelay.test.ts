import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

import { resolveLocalRelay } from './localRelay';

describe('resolveLocalRelay in an alpha CLI', () => {
  const env = createEnvKeyScope(['HAPPIER_PUBLIC_RELEASE_CHANNEL', 'HOME', 'USERPROFILE']);
  beforeEach(() => { env.patch({ HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha' }); });
  afterEach(() => { env.restore(); });

  it('keeps the Relay contract refusal instead of reporting a missing install', async () => {
    await expect(resolveLocalRelay()).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('still looks up an explicitly chosen channel', async () => {
    await withTempDir('local-relay-alpha-', async (home) => {
      env.patch({ HOME: home, USERPROFILE: home });
      await expect(resolveLocalRelay({ channel: 'stable' })).resolves.toBeNull();
    });
  });
});
