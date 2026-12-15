import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import type { AuthReport, SourceProfile } from './monitoringTypes';

const MAX_OUTPUT_BYTES = 16 * 1024;
const TIMEOUT_MS = 8000;
export interface AuthRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  truncated?: boolean;
  spawnError?: boolean;
}
export interface AuthRunRequest {
  binary: string;
  args: readonly string[];
  cwd: string;
  shell: false;
  timeoutMs: number;
  maxOutputBytes: number;
}
/** Injection boundary for tests; callers cannot supply commands or arguments. */
export type AuthRunner = (request: AuthRunRequest) => Promise<AuthRunResult>;
type AuthOutcome = Pick<AuthReport, 'state' | 'code'>;
const unrecognized = (): AuthOutcome => ({ state: 'error', code: 'unrecognized-output' });

/** Parse status only. Neither account fields nor diagnostic text leave this boundary. */
export function parseAuthentication(adapter: string, result: AuthRunResult): AuthOutcome {
  if (result.timedOut) return { state: 'error', code: 'timeout' };
  if (result.spawnError) return { state: 'error', code: 'spawn-error' };
  if (result.truncated || Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > MAX_OUTPUT_BYTES) return unrecognized();
  if (adapter === 'codex') {
    const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n');
    // Codex writes status on stderr. Any extra lines (warnings/errors/contradictions)
    // make the outcome uncertain rather than turning a generic failure into logout.
    if (result.exitCode === 0 && /^Logged in using (?:ChatGPT|an API key(?: - [^\r\n]+)?)$/.test(output)) return { state: 'credentials-present' };
    if (result.exitCode === 1 && output === 'Not logged in') return { state: 'unauthenticated' };
    return unrecognized();
  }
  if (adapter === 'claude-code') {
    if (result.stderr.trim()) return unrecognized();
    try {
      const value: unknown = JSON.parse(result.stdout);
      if (!value || typeof value !== 'object' || Array.isArray(value) || !('loggedIn' in value)) return unrecognized();
      if (value.loggedIn === true && result.exitCode === 0) return { state: 'credentials-present' };
      if (value.loggedIn === false && result.exitCode === 1) return { state: 'unauthenticated' };
    } catch { /* Never return parser messages, which may contain account data. */ }
    return unrecognized();
  }
  return { state: 'unsupported' };
}

/** Authentication belongs to one adapter, entrypoint and executable selection. */
export function authForProfile(adapter: string, profile: SourceProfile, previous?: AuthReport): AuthReport {
  const base: AuthReport = { adapter, entrypoint: profile.entrypoint, ...(profile.cliPath === undefined ? {} : { cliPath: profile.cliPath }), state: profile.entrypoint === 'desktop' || !['codex', 'claude-code'].includes(adapter) ? 'unsupported' : 'unchecked' };
  if (previous?.adapter !== adapter || previous.entrypoint !== profile.entrypoint || previous.cliPath !== profile.cliPath) return base;
  // Reconstruct the allowlist rather than forwarding any unexpected payload fields.
  return { ...base, state: previous.state, ...(previous.checkedAt === undefined ? {} : { checkedAt: previous.checkedAt }), ...(previous.code === undefined ? {} : { code: previous.code }) };
}

let abortGeneration = 0;
const pendingChecks = new Set<() => void>();
/** Stop only status processes created by this module, never external source sessions. */
export function abortAuthenticationChecks(): void {
  abortGeneration++;
  for (const abort of [...pendingChecks]) abort();
}

const runStatus: AuthRunner = request => new Promise(resolve => {
  let stdout = '', stderr = '', bytes = 0, finished = false;
  const child = spawn(request.binary, [...request.args], {
    cwd: request.cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const finish = (extra: Partial<AuthRunResult>, stop = false) => {
    if (finished) return;
    finished = true;
    pendingChecks.delete(abort);
    clearTimeout(timer);
    if (stop) {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
    }
    resolve({ exitCode: null, stdout, stderr, ...extra });
  };
  const abort = () => finish({ spawnError: true }, true);
  const timer = setTimeout(() => finish({ timedOut: true }, true), request.timeoutMs);
  pendingChecks.add(abort);
  const capture = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
    if (finished) return;
    const remaining = request.maxOutputBytes - bytes;
    const bounded = chunk.subarray(0, Math.max(remaining, 0));
    if (stream === 'stdout') stdout += bounded.toString('utf8');
    else stderr += bounded.toString('utf8');
    bytes += chunk.length;
    if (bytes > request.maxOutputBytes) finish({ truncated: true }, true);
  };
  child.stdout.on('data', (chunk: Buffer) => capture('stdout', chunk));
  child.stderr.on('data', (chunk: Buffer) => capture('stderr', chunk));
  child.on('error', () => finish({ spawnError: true }));
  child.on('close', exitCode => finish({ exitCode }));
});

/** Read-only CLI status; credentials-present does not assert online token validity. */
export async function inspectAuthentication(
  adapter: string,
  profile: SourceProfile,
  options: { runner?: AuthRunner; timeoutMs?: number } = {},
): Promise<AuthReport> {
  const base = { ...authForProfile(adapter, profile), checkedAt: Date.now() / 1000 };
  if (profile.entrypoint === 'desktop' || !['codex', 'claude-code'].includes(adapter)) return { ...base, state: 'unsupported' };
  if (!profile.cliPath) return { ...base, state: 'error', code: 'missing-binary' };
  const expected = adapter === 'codex' ? /^codex(?:\.exe)?$/i : /^claude(?:\.exe)?$/i;
  if (!isAbsolute(profile.cliPath) || /[\x00-\x1f\x7f]/.test(profile.cliPath) || !expected.test(basename(profile.cliPath))) return { ...base, state: 'error', code: 'invalid-binary' };
  const generation = abortGeneration;
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), 'sourcepet-auth-'));
    if (!options.runner && generation !== abortGeneration) return { ...base, state: 'error', code: 'spawn-error' };
    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1, Math.min(TIMEOUT_MS, options.timeoutMs!)) : TIMEOUT_MS;
    const result = await (options.runner ?? runStatus)({
      binary: profile.cliPath,
      // Claude's documented default is JSON; --text opts out. No --json needed.
      args: adapter === 'codex' ? ['login', 'status'] : ['auth', 'status'],
      cwd, shell: false, timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES,
    });
    return { ...base, ...parseAuthentication(adapter, result) };
  } catch {
    return { ...base, state: 'error', code: 'spawn-error' };
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
