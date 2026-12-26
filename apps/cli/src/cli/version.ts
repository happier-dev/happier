import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import packageJson from '../../package.json' with { type: 'json' };
import { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } from '../utils/writeConsoleBestEffort';

export function isTopLevelVersionRequest(args: readonly string[]): boolean {
  return args.length === 1 && (args[0] === '--version' || args[0] === '-v');
}

/**
 * Whether `self update` may have put a newer CLI beside this one. Every command then runs that one, so it
 * answers for its own version. Only a hint that keeps `--version` on its small graph: bootstrap decides.
 */
export function mayHaveUpdatedCli(env: NodeJS.ProcessEnv = process.env): boolean {
  const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
  const override = env.HAPPIER_HOME_DIR?.trim();
  if (override ? !isAbsolute(override) : env.SUDO_USER || env.SUDO_UID) return true;
  const homes = override ? [override]
    : list(homedir()).filter((name) => name.startsWith('.happier')).map((name) => join(homedir(), name));
  return homes.some((home) => list(home).some((name) =>
    (name === 'runtime' || name.startsWith('runtime.')) && existsSync(join(home, name, 'node_modules'))));
}

export function printCliVersion(): void {
  if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) {
    installConsoleWriteErrorGuards();
  }
  console.log(packageJson.version);
}
