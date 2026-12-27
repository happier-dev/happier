import { execFileWithDeadline, resolveExecutableCommand } from '@happier-dev/cli-common/process';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';

export const HERDR_ACTION_TIMEOUT_MS = 5_000;
export const HERDR_STARTUP_TIMEOUT_MS = 60_000;

const STABLE_SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isSupportedHerdrVersion(value: string): boolean {
  const version = value.trim().replace(/^herdr\s+/, '').trim();
  if (version.length > 256) return false;
  const match = STABLE_SEMVER_RE.exec(version);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return false;
  return major > 0 || minor > 9 || (minor === 9 && patch >= 2);
}

export async function resolveHerdrRuntimeBinary(params: Readonly<{
  actionTimeoutMs: number;
  processEnv?: NodeJS.ProcessEnv;
}>): Promise<string | null> {
  const processEnv = params.processEnv ?? sessionProcessEnvironment();
  const binary = resolveExecutableCommand(processEnv.HERDR_BIN_PATH?.trim() || 'herdr', { env: processEnv });
  if (!binary) return null;
  try {
    const { stdout } = await execFileWithDeadline(binary, ['--version'], {
      timeout: params.actionTimeoutMs,
      windowsHide: true,
      env: processEnv,
    });
    return isSupportedHerdrVersion(stdout.toString()) ? binary : null;
  } catch {
    return null;
  }
}
