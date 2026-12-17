import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';

import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';
import type { DisposableCodexAppServerClient } from '../../../runtime/appServer/client.js';
import { readRecord } from '../../../runtime/appServer/wire/fields.js';

const DETECT_METHOD = 'externalAgentConfig/detect';
const IMPORT_METHOD = 'externalAgentConfig/import';
const COMPLETED_METHOD = 'externalAgentConfig/import/completed';
const SESSION_ITEM_TYPE = 'SESSIONS';

export type CodexNativeSessionMigrationSource = 'claude-code' | 'cursor';

export type CodexNativeSessionImportOutcome =
  | Readonly<{ kind: 'imported'; remoteSessionId: string; linkData: Readonly<{ codexBackendMode: 'appServer' }> }>
  | Readonly<{ kind: 'refused'; code:
    | 'native_import_source_not_detected'
    | 'native_import_checkout_mismatch'
    | 'native_import_client_exited' }>
  | Readonly<{ kind: 'refused'; code: 'native_import_no_identity'; writeEffect?: 'none' }>
  | Readonly<{ kind: 'refused'; code: 'native_import_invalid_response'; phase: 'detect' | 'acceptance' | 'completion' }>
  | Readonly<{
    kind: 'refused'; code: 'native_import_failed';
    nativeFailure: Readonly<{ errorType?: string; subErrorType?: string; failureStage?: string }>;
  }>;

function exactPath(value: unknown, admittedPath: string): boolean {
  return typeof value === 'string' && canonicalAbsolutePathsEqual(value, admittedPath);
}

function readFailureIdentity(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9._-]+$/u.test(value) ? value : undefined;
}

function resolveCompletion(
  completion: Readonly<Record<string, unknown>>,
  sourcePath: string,
): CodexNativeSessionImportOutcome {
  const invalid = { kind: 'refused', code: 'native_import_invalid_response', phase: 'completion' } as const;
  if (!Array.isArray(completion.itemTypeResults)) return invalid;
  const sessions = completion.itemTypeResults.map(readRecord).filter(item => item?.itemType === SESSION_ITEM_TYPE);
  if (sessions.length === 0) return { kind: 'refused', code: 'native_import_no_identity' };
  const result = sessions[0];
  if (!result || sessions.length !== 1 || !Array.isArray(result.successes) || !Array.isArray(result.failures)) return invalid;
  const failures = result.failures.map(readRecord);
  const failure = failures.find(entry => entry?.source === null || exactPath(entry?.source, sourcePath));
  if (failure) {
    const errorType = readFailureIdentity(failure.errorType);
    const subErrorType = readFailureIdentity(failure.subErrorType);
    const failureStage = readFailureIdentity(failure.failureStage);
    return { kind: 'refused', code: 'native_import_failed', nativeFailure: {
      ...(errorType && { errorType }),
      ...(subErrorType && { subErrorType }),
      ...(failureStage && { failureStage }),
    } };
  }
  if (failures.length > 0) return invalid;
  // The exact empty SESSIONS completion is how this vendor acknowledges an
  // already-imported source. An unusable ID in a success record is ambiguous.
  if (result.successes.length === 0) {
    return { kind: 'refused', code: 'native_import_no_identity', writeEffect: 'none' };
  }
  const success = readRecord(result.successes[0]);
  if (result.successes.length !== 1 || success?.itemType !== SESSION_ITEM_TYPE || !exactPath(success.source, sourcePath)) return invalid;
  const remoteSessionId = readExactCodexProviderSessionId(success.target);
  if (!remoteSessionId) return { kind: 'refused', code: 'native_import_no_identity' };
  return { kind: 'imported', remoteSessionId, linkData: { codexBackendMode: 'appServer' } };
}

/**
 * Import the source owner's canonical file into the admitted destination's
 * existing App Server client. The caller owns the client lifetime and link.
 */
export async function importCodexNativeSession(params: Readonly<{
  client: Pick<DisposableCodexAppServerClient, 'request' | 'onNativeEvent' | 'onExit'>;
  migrationSource: CodexNativeSessionMigrationSource;
  sourcePath: string;
  checkout: string;
  signal: AbortSignal;
  beforeWrite(): Promise<void>;
}>): Promise<CodexNativeSessionImportOutcome> {
  const { client, migrationSource, sourcePath, checkout, signal } = params;
  signal.throwIfAborted();
  const detection = readRecord(await client.request(DETECT_METHOD, {
    includeHome: true, cwds: [checkout], migrationSource,
  }, { signal }));
  const invalidDetection = { kind: 'refused', code: 'native_import_invalid_response', phase: 'detect' } as const;
  if (!detection || !Array.isArray(detection.items)) return invalidDetection;
  const selected: Array<Readonly<Record<string, unknown>>> = [];
  for (const rawItem of detection.items) {
    const item = readRecord(rawItem);
    if (item?.itemType !== SESSION_ITEM_TYPE) continue;
    const details = readRecord(item.details);
    if (!details || !Array.isArray(details.sessions)) return invalidDetection;
    for (const rawSession of details.sessions) {
      const session = readRecord(rawSession);
      if (!session || !exactPath(session.path, sourcePath)) continue;
      if (!exactPath(session.cwd, checkout)) return { kind: 'refused', code: 'native_import_checkout_mismatch' };
      selected.push({ ...item, details: { ...details, sessions: [session] } });
    }
  }
  if (selected.length === 0) return { kind: 'refused', code: 'native_import_source_not_detected' };
  if (selected.length !== 1) return invalidDetection;

  signal.throwIfAborted();
  type NativeImportTerminal = Readonly<Record<string, unknown>> | 'aborted' | 'exited';
  let settleTerminal!: (outcome: NativeImportTerminal) => void;
  const terminal = new Promise<NativeImportTerminal>(resolve => { settleTerminal = resolve; });
  const earlyCompletions = new Map<string, Readonly<Record<string, unknown>>>();
  let importId: string | null = null;
  const removeNotification = client.onNativeEvent((method, value) => {
    if (method !== COMPLETED_METHOD) return;
    const receipt = readRecord(value);
    if (!receipt || typeof receipt.importId !== 'string') return;
    // Both frames may reach the transport before the request continuation runs.
    if (importId === null) earlyCompletions.set(receipt.importId, receipt);
    else if (receipt.importId === importId) settleTerminal(receipt);
  });
  const removeExit = client.onExit(() => settleTerminal('exited'));
  const abort = () => settleTerminal('aborted');
  signal.addEventListener('abort', abort, { once: true });
  try {
    await params.beforeWrite();
    const accepted = readRecord(await client.request(IMPORT_METHOD, {
      migrationSource, migrationItems: selected,
    }, { signal, timeoutMs: null }));
    if (typeof accepted?.importId !== 'string' || accepted.importId.length === 0) {
      return { kind: 'refused', code: 'native_import_invalid_response', phase: 'acceptance' };
    }
    importId = accepted.importId;
    const early = earlyCompletions.get(importId);
    earlyCompletions.clear();
    const completion = early ?? await terminal;
    if (completion === 'aborted') throw signal.reason;
    if (completion === 'exited') return { kind: 'refused', code: 'native_import_client_exited' };
    return resolveCompletion(completion, sourcePath);
  } finally {
    signal.removeEventListener('abort', abort);
    removeExit();
    removeNotification();
  }
}
