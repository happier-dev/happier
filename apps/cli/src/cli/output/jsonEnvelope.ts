import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionOperationListV2Request } from '@happier-dev/protocol/actions/operations/v1';

export type CliOperationRequestIdentity = NonNullable<ActionOperationListV2Request['requestIdentity']>;

type SessionControlJsonPayload = (
  | Readonly<{
    ok: true;
    kind: string;
    data: unknown;
    operationRequestIdentity?: CliOperationRequestIdentity;
  }>
  | Readonly<{ ok: false; kind: string; error: unknown }>
) & Pick<ActionExecuteResult, 'automationNotices'>;

export type SessionControlJsonEnvelope = Readonly<{ v: 1 }> & SessionControlJsonPayload;

export type SessionControlExitCode = 0 | 1 | 2 | 3 | 4 | 5;

export function wantsJson(argv: readonly string[]): boolean {
  return argvBeforeOptionTerminator(argv).includes('--json');
}

export async function writeLineAndWaitForStdout(line: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      process.stdout.removeListener('error', onError);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const onError = (error: unknown): void => finish(error);

    process.stdout.once('error', onError);
    try {
      // The callback is the portable completion boundary for both buffered
      // pipes and regular files. In particular, Bun may return from console.log
      // while a large pipe write is still pending.
      process.stdout.write(`${line}\n`, (error) => finish(error));
    } catch (error) {
      finish(error);
    }
  });
}

export async function writeJsonStdout(
  value: unknown,
  opts?: Readonly<{ pretty?: boolean }>,
): Promise<void> {
  const serialized = JSON.stringify(value, null, opts?.pretty ? 2 : undefined);
  if (serialized === undefined) {
    throw new TypeError('Cannot serialize undefined as JSON output');
  }
  await writeLineAndWaitForStdout(serialized);
}

export async function printJsonEnvelope(
  payload: SessionControlJsonPayload,
  opts?: Readonly<{ exitCode?: SessionControlExitCode }>,
): Promise<void> {
  // Stable exit codes for automation:
  // - 0: success
  // - 1: expected failure
  // - 2: unexpected failure
  // Finite Action --wait only: 3 approval held, 4 Machine offline, 5 uncertain.
  const desired =
    typeof opts?.exitCode === 'number'
      ? opts.exitCode
      : payload.ok
        ? 0
        : 1;
  // Never downgrade an existing more-severe exit code.
  const current = typeof process.exitCode === 'number' ? process.exitCode : undefined;
  if (current === undefined || desired > current) {
    process.exitCode = desired;
  }

  // IMPORTANT: stdout must be JSON only in --json mode (no extra logs).
  await writeJsonStdout({ v: 1, ...payload });
}
import { argvBeforeOptionTerminator } from '@/cli/commands/shared/argvFlags';
