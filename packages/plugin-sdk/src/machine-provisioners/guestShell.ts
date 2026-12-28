/** @moduleRealm any */
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { FIRST_PARTY_MANAGED_TOOLS_DIR_NAME } from '@happier-dev/cli-common/firstPartyRuntime/installLayoutContract';
import { projectMachineProvisionerGuestCommandFailure } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { PluginError } from '../errors.js';
import type { ExecService, PluginExecSpawnRequest, PluginProcessHandle, PluginProcessResult } from '../exec.js';
import type { ManagedGuestCliBuildInputV1, MachineProvisionerNativeCauseV1 } from '../machineProvisioners.js';

export { projectMachineProvisionerGuestCommandFailure };

/** Report process cleanup failure without replacing a settled result or refusal. */
export async function disposeMachineProvisionerProcess(handle: Pick<PluginProcessHandle, 'dispose'>): Promise<void> {
  try {
    await handle.dispose();
  } catch {
    // Process errors can carry invocation details. Keep this diagnostic free of them.
    process.stderr.write('[happier] Managed Machine process cleanup failed\n');
  }
}

export const quoteMachineProvisionerShellArgument = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
const quote = quoteMachineProvisionerShellArgument;

const POSIX_LIFETIME_BOOTSTRAP = 'script=$1; shift; if command -v bash >/dev/null 2>&1; then exec bash -c "$script" happier-exec "$@"; fi; eval "$script"';
const utf8Encoder = new TextEncoder();

type PosixGuestSignalOptions = Readonly<{
  allowSudoKillFallback?: boolean;
  /** The command can change UID after launch, so ordinary group signals can reach only some members. */
  mixedUserProcessGroup?: true;
}>;

function buildPosixEofLifetimeScript(options?: PosixGuestSignalOptions): string {
  const sudoFallback = options?.allowSudoKillFallback && !options.mixedUserProcessGroup
    ? `  elif sudo -n -- /bin/kill -TERM -- "-$command_group" 2>/dev/null; then
    sleep 0.2 2>/dev/null || sleep 1
    sudo -n -- /bin/kill -KILL -- "-$command_group" 2>/dev/null || true
`
    : '';
  const sudoTerm = options?.mixedUserProcessGroup
    ? ' ||\n     sudo -n -- /bin/kill -TERM -- "-$command_group" 2>/dev/null'
    : '';
  const sudoKill = options?.mixedUserProcessGroup
    ? '    sudo -n -- /bin/kill -KILL -- "-$command_group" 2>/dev/null ||\n'
    : '';
  return `
decode_b64() {
  if [ "$(uname -s 2>/dev/null)" = Darwin ]; then
    base64 -D
  else
    base64 -d
  fi
}
IFS= read -r payload || exit 1
if [ -n "\${BASH_VERSION:-}" ]; then
  set -m
  (printf '%s' "$payload" | decode_b64 | "$@") &
  command_group=$!
  set +m
elif command -v setsid >/dev/null 2>&1; then
  printf '%s' "$payload" | decode_b64 | setsid "$@" &
  command_group=$!
else
  printf '%s' "$payload" | decode_b64 | "$@" &
  command_group=$!
fi
stop_group() {
  if kill -TERM -- "-$command_group" 2>/dev/null ||
     kill -TERM "-$command_group" 2>/dev/null ||
     kill -TERM "$command_group" 2>/dev/null${sudoTerm}; then
    sleep 0.2 2>/dev/null || sleep 1
${sudoKill}    kill -KILL -- "-$command_group" 2>/dev/null ||
      kill -KILL "-$command_group" 2>/dev/null ||
      kill -KILL "$command_group" 2>/dev/null || true
${sudoFallback}  fi
}
supervisor=$$
trap 'trap "" INT TERM HUP; stop_group; [ -n "\${watcher:-}" ] && kill "$watcher" 2>/dev/null; exit 143' INT TERM HUP
exec 3<&0
(
  if ! IFS= read -r unused <&3; then
    kill -TERM "$supervisor" 2>/dev/null
  fi
) </dev/null >/dev/null 2>&1 &
watcher=$!
exec 3<&-
wait "$command_group" 2>/dev/null
status=$?
trap '' INT TERM HUP
kill "$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
exit "$status"
`;
}

/**
 * Wrap a POSIX guest command in an EOF-watched process-group supervisor so
 * closing a non-PTY remote carrier's stdin stops the command's entire process
 * group (0 orphans) across Linux (`bash`, `dash`, `/bin/sh`, BusyBox) and
 * macOS Darwin (`/bin/bash` `set -m` + BSD `base64 -D`).
 */
export function buildMachineProvisionerPosixLifetimeArgv(
  argv: readonly string[],
  options?: PosixGuestSignalOptions,
): readonly string[] {
  return [
    'sh',
    '-c',
    POSIX_LIFETIME_BOOTSTRAP,
    'happier-exec',
    buildPosixEofLifetimeScript(options),
    ...argv,
  ];
}

export type RunMachineProvisionerPosixCommandWithEofLifetimeInput = Readonly<{
  spawn: NonNullable<ExecService['spawn']>;
  requestForArgv: (argv: readonly string[]) => PluginExecSpawnRequest;
  argv: readonly string[];
  stdin?: Uint8Array;
  timeoutMs?: number | null;
  signal: AbortSignal;
  cancelledMessage?: string;
}> & PosixGuestSignalOptions;

function isClosedStdinWriteError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Execute a finite POSIX guest command over a non-PTY carrier (`ssh -T`,
 * `coder ssh`, etc.) using `exec.spawn` + stdin-EOF process-group supervision.
 * Maps caller abort to `PluginError({ code: 'cancelled' })` while preserving
 * `timeout` and transport exit codes (`requestedBy: { kind: 'none' }`).
 */
export async function runMachineProvisionerPosixCommandWithEofLifetime(
  input: RunMachineProvisionerPosixCommandWithEofLifetimeInput,
): Promise<PluginProcessResult> {
  input.signal.throwIfAborted();
  const timeoutController = input.timeoutMs === undefined || input.timeoutMs === null ? null : new AbortController();
  let timedOut = false;
  const timer = timeoutController
    ? setTimeout(() => { timedOut = true; timeoutController.abort(); }, input.timeoutMs!)
    : undefined;
  const spawnSignal = timeoutController ? AbortSignal.any([input.signal, timeoutController.signal]) : input.signal;
  const wrappedArgv = buildMachineProvisionerPosixLifetimeArgv(input.argv, input);
  const cancelledError = () => new PluginError({
    code: 'cancelled',
    ...(input.cancelledMessage ? { message: input.cancelledMessage } : {}),
  });
  let handle: Awaited<ReturnType<NonNullable<ExecService['spawn']>>> | undefined;
  try {
    handle = await input.spawn(input.requestForArgv(wrappedArgv), { signal: spawnSignal });
    const payloadLine = utf8Encoder.encode(`${encodeBase64(input.stdin ?? new Uint8Array())}\n`);
    try {
      await handle.write(payloadLine);
    } catch (error) {
      if (input.signal.aborted) {
        await handle.wait().catch(() => undefined);
        throw cancelledError();
      }
      if (timedOut) {
        const timedOutResult = await handle.wait().catch(() => undefined);
        if (timedOutResult) {
          return { ...timedOutResult, termination: { ...timedOutResult.termination, requestedBy: { kind: 'timeout' as const } } };
        }
        throw error;
      }
      if (!isClosedStdinWriteError(error)) {
        throw error;
      }
    }
    const result = await handle.wait();
    const { observed, requestedBy } = result.termination;
    if (input.signal.aborted && requestedBy.kind === 'abort' && (observed.kind === 'exit' || observed.kind === 'signal')) {
      throw cancelledError();
    }
    if (timedOut && !input.signal.aborted && requestedBy.kind === 'abort') {
      return { ...result, termination: { ...result.termination, requestedBy: { kind: 'timeout' as const } } };
    }
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (handle) await disposeMachineProvisionerProcess(handle);
  }
}

type NativeCommandFailure = Extract<MachineProvisionerNativeCauseV1, { localCause: 'native_command_failed' }>;

/** Run the supplier from the staged context and confirm its binary before setup. */
export function buildMachineProvisionerPreparationInstallScript(input: Readonly<{
  cli: Pick<ManagedGuestCliBuildInputV1, 'installScript' | 'binaryPath'>;
  stageDirectory?: string;
  readableRoot?: string;
  setupScript?: string;
}>): string {
  return [
    'set -e',
    ...(input.stageDirectory === undefined ? [] : ['cd -- ' + quote(input.stageDirectory)]),
    // The supplier selects the payload destination separately. Isolate CLI
    // startup state even when it would resolve the sudo invoker's home.
    '(',
    '  preparation_home=$(mktemp -d)',
    '  trap \'rm -rf -- "$preparation_home" || :\' EXIT',
    '  HAPPIER_HOME_DIR="$preparation_home" sh -ec ' + quote(input.cli.installScript),
    ')',
    'test -x ' + quote(input.cli.binaryPath),
    ...(input.readableRoot === undefined ? [] : [
      // Root owns the image, but the computer's own user installs plugins and Agents beside the CLI.
      // A dedicated daemon user takes this folder over at enrollment.
      'mkdir -p ' + quote(input.readableRoot + '/' + FIRST_PARTY_MANAGED_TOOLS_DIR_NAME),
      'chmod -R a+rX ' + quote(input.readableRoot),
      'chmod 1777 ' + quote(input.readableRoot + '/' + FIRST_PARTY_MANAGED_TOOLS_DIR_NAME),
    ]),
    ...(input.setupScript === undefined ? [] : ['sh -ec ' + quote(input.setupScript)]),
  ].join('\n') + '\n';
}

/** A completed guest prerequisite can fail without making its native response malformed. */
export function assertMachineProvisionerGuestCommandSucceeded(
  result: Readonly<{ exitCode: number; truncated?: boolean; stderr?: string | Uint8Array }>,
  failure: (details: Readonly<{ exitCode: number; truncated?: boolean;
    nativeCause: Extract<MachineProvisionerNativeCauseV1, { localCause: 'native_command_failed' }> }>) => Error,
): void {
  if (result.exitCode === 0 && !result.truncated) return;
  throw failure({ exitCode: result.exitCode,
    ...(result.truncated === undefined ? {} : { truncated: result.truncated }),
    nativeCause: projectMachineProvisionerGuestCommandFailure({ command: 'run', exitCode: result.exitCode,
      stderr: result.stderr, stderrTruncated: result.truncated }),
  });
}

/** Preserve binary stdout/stderr and exit status over a native text-only exec API.
 * Stdin never belongs in this text: guest process lists and vendor command logs show it. */
export function buildMachineProvisionerShellCommand(argv: readonly string[]): string {
  return 'umask 077; d=$(mktemp -d) || exit 1; trap \'rm -rf "$d"\' EXIT; '
      + argv.map(quote).join(' ') + ' >"$d/out" 2>"$d/err"; s=$?; '
      + 'encode() { encoded=$(base64) || return 1; printf "%s" "$encoded" | tr -d \'\\n\'; }; '
      + 'out=$(encode <"$d/out") || exit 1; err=$(encode <"$d/err") || exit 1; '
      + 'printf \'{"exitCode":%s,"stdoutBase64":"%s","stderrBase64":"%s"}\\n\' "$s" "$out" "$err"';
}

/** Give a command its stdin over a native API that has no stdin channel. The vendor's own file
 * upload fills a private file, which is unlinked once opened and before the command starts. */
export async function runMachineProvisionerCommandWithUploadedInput<
  Result extends Readonly<{ exitCode: number; stdoutBase64: string }>,
>(input: Readonly<{
  argv: readonly string[];
  stdin: Uint8Array;
  run: (argv: readonly string[]) => Promise<Result>;
  upload: (guestPath: string, bytes: Uint8Array) => Promise<unknown>;
  stagingFailure: () => Error;
}>): Promise<Result> {
  if (input.stdin.byteLength === 0) return await input.run(['sh', '-c', '"$@" </dev/null', 'happier-exec', ...input.argv]);
  const staged = await input.run(['sh', '-c', 'umask 077; d=$(mktemp -d) && : >"$d/in" && printf %s "$d"']);
  const directory = new TextDecoder().decode(decodeBase64(staged.stdoutBase64));
  if (staged.exitCode !== 0 || !directory.startsWith('/')) throw input.stagingFailure();
  try {
    await input.upload(directory + '/in', input.stdin);
    return await input.run(['sh', '-c', '{ rm -rf -- "${0%/*}" 2>/dev/null; "$@"; } <"$0"', directory + '/in', ...input.argv]);
  } catch (error) {
    try { await input.run(['rm', '-rf', '--', directory]); } catch { /* The primary failure stays the result. */ }
    throw error;
  }
}

/** Render the host-provided daemon recipe for native vendors that retain a startup file.
 * Native staging, modes, publication and startup registration remain with the leaf. */
export function buildMachineProvisionerDaemonStartScript(environment: Readonly<Record<string, string>>, detachedDaemonStartArgv: readonly string[]): string {
  return '#!/bin/sh\n' + Object.entries(environment).map(([key, value]) => 'export ' + key + '=' + quote(value)).join('\n')
        + '\nexec ' + detachedDaemonStartArgv.map(quote).join(' ') + '\n';
}
