import { compareVersions } from '@happier-dev/plugin-sdk/agents/runtime';

import { ANTIGRAVITY_CONNECTED_MIN_VERSION } from './cliRuntime.js';

/** Whether this agy release keeps a connected account isolated (file-only token storage). */
export function supportsAntigravityConnectedAccountIsolation(version: string | null): boolean {
  const base = version?.trim().split(/[-+]/u, 1)[0];
  if (!base) return false;
  try { return compareVersions(base, ANTIGRAVITY_CONNECTED_MIN_VERSION) >= 0; }
  catch { return false; }
}
