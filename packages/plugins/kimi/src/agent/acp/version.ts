import { compareVersions } from '@happier-dev/plugin-sdk/agents/runtime';

/** Official stable ACP builds report a three-component release version in initialize.agentInfo. */
export function isKimiAcpReleaseAtLeast(version: string | undefined, minimum: string): boolean {
  if (!version || !/^\d+\.\d+\.\d+$/u.test(version)) return false;
  try { return compareVersions(version, minimum) >= 0; }
  catch { return false; }
}
