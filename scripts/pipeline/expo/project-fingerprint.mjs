// @ts-check
import path from 'node:path';
import { createCanonicalFingerprintFromExpoFingerprint } from './canonical-fingerprint.mjs';
import { resolveEasBuildProfileEnv } from './resolve-eas-build-profile-env.mjs';
import { parseEasJsonCommandOutput } from './parse-eas-json-command-output.mjs';

/**
 * Native builds and OTA preparation use the installed Expo fingerprint implementation,
 * without EAS server environment acquisition. Profile inputs win in both paths.
 * @param {{ uiDir: string; platform: string; profile: string; env: Record<string, string>; capture: (cmd: string, args: string[], extra: { cwd: string; env: Record<string, string> }) => string | Promise<string> }} input
 */
export async function generateProjectFingerprintHash({ uiDir, platform, profile, env, capture }) {
  /** @type {Record<string, string>} */
  const fingerprintEnv = {
    ...env,
    ...resolveEasBuildProfileEnv({ easJsonPath: path.join(uiDir, 'eas.json'), profileId: profile }),
    EXPO_TOKEN: '',
    EXPO_NO_DOTENV: '1',
  };
  delete fingerprintEnv.HAPPIER_EXPO_RUNTIME_VERSION;
  delete fingerprintEnv.EXPO_UPDATES_FINGERPRINT_OVERRIDE;
  const raw = await capture('yarn', ['--silent', 'fingerprint', 'fingerprint:generate', '--platform', platform], { cwd: uiDir, env: fingerprintEnv });
  if (!raw.trim()) return '';
  return createCanonicalFingerprintFromExpoFingerprint(parseEasJsonCommandOutput(raw, `Expo fingerprint (${platform})`)).hash;
}
