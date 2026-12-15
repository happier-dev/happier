import { isWindowsSystemEnvKey } from './environmentKeys';

const NEUTRAL_HOST_ENVIRONMENT_KEYS: ReadonlySet<string> = new Set([
  'COLORTERM',
  'FORCE_COLOR',
  'LANG',
  'NO_COLOR',
  'NUMBER_OF_PROCESSORS',
  'PATH',
  'PROCESSOR_ARCHITECTURE',
  'SHELL',
  'TERM',
  'TZ',
]);

/** Host facts that say nothing about who signed in here: path, language, terminal, Windows system folders. */
export function isNeutralHostEnvKey(key: string, platform: NodeJS.Platform = process.platform): boolean {
  const identity = key.toUpperCase();
  return isWindowsSystemEnvKey(key, platform) || NEUTRAL_HOST_ENVIRONMENT_KEYS.has(identity) || identity.startsWith('LC_');
}
