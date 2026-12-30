import type { ScmBackendRegistry } from '@/scm/registry';
import { randomUUID } from 'node:crypto';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import type { SessionCreationTargetPreparationRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import type { PreparedRequesterNativeIdentity } from '@/daemon/agentIsolation/prepareNativeOperation';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { FilesystemEffectChannel } from './filesystemEffectChannel';
import { z } from 'zod/mini';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { SPAWN_SESSION_ERROR_CODES, SpawnSessionErrorCodeSchema, SpawnSessionErrorDetailSchema } from '@happier-dev/protocol/spawnSession';
import { ensureSessionDirectory } from '@/daemon/startup/ensureSessionDirectory';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import type { AdmittedScmEffect } from '@/workspaces/activation/workspaceEffect';
import { projectSpawnValidationFailure, projectWorkspaceSpawnFailure } from '@/session/shared/spawnSessionContract';
import { recordDirectoryPreflightRefusal, type DirectoryPreflightRefusal } from '@/session/creation/directoryPreflightDiagnostic';

/** Host-private pipe: the parent supplies its held runtime's admitted projection,
 * never raw plugin discovery or Account credentials. */
export const NativeSessionDirectoryCommandSchema = z.strictObject({
  kind: z.literal('session.directory.prepare'),
  request: SessionCreationTargetPreparationRequestV1Schema,
  approvedNewDirectoryCreation: z.boolean(),
  scm: z.optional(z.custom<AdmittedScmEffect>()),
});
export const NativeSessionDirectoryResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), directory: z.string(), directoryCreated: z.boolean(), checkoutCreated: z.boolean(),
    checkoutRoot: z.optional(z.string()) }),
  z.strictObject({ ok: z.literal(false), result: z.union([
    z.strictObject({ type: z.literal('requestToApproveDirectoryCreation'), directory: z.string() }),
    z.strictObject({ type: z.literal('error'), errorCode: SpawnSessionErrorCodeSchema, errorMessage: z.string(), errorDetail: z.optional(SpawnSessionErrorDetailSchema) }),
  ]), failureCause: z.optional(ActionFailureCauseV1Schema) }),
]);

export type NativeSessionDirectoryResult = z.infer<typeof NativeSessionDirectoryResultSchema>;

/** Runs the existing Session directory/SCM owners in the selected native process. */
export async function executeNativeSessionDirectoryPreparation(
  command: z.infer<typeof NativeSessionDirectoryCommandSchema>, signal?: AbortSignal,
  onDirectoryPreflightRefused?: (diagnostic: DirectoryPreflightRefusal) => void,
): Promise<NativeSessionDirectoryResult> {
  const checkout = command.request.checkoutCreationDraft;
  if (!checkout) return prepareSessionDirectory(command, signal, onDirectoryPreflightRefused);
  signal?.throwIfAborted();
  if (!command.scm) throw new Error('Admitted Session SCM projection is unavailable');
  const { createWorkspaceEffectScmRegistry } = await import('@/workspaces/activation/workspaceEffect');
  const scm = await createWorkspaceEffectScmRegistry(command.scm, {});
  try {
    return await prepareSessionDirectory(command, signal, onDirectoryPreflightRefused, scm.registry);
  } finally {
    const { closeFilesystemEffectAfterResult } = await import('./accessPolicy/filesystemEffectAdmission');
    await closeFilesystemEffectAfterResult(scm.dispose);
  }
}

async function prepareSessionDirectory(
  command: Pick<z.infer<typeof NativeSessionDirectoryCommandSchema>, 'request' | 'approvedNewDirectoryCreation'>,
  signal?: AbortSignal,
  onDirectoryPreflightRefused?: (diagnostic: DirectoryPreflightRefusal) => void,
  scmRegistry?: ScmBackendRegistry,
): Promise<NativeSessionDirectoryResult> {
  signal?.throwIfAborted();
  if (command.request.directory.kind !== 'path') throw new Error('Native Session directory requires a path');
  const requestedDirectory = command.request.directory.path;
  const refused = (branch: DirectoryPreflightRefusal['branch'], directory?: string) => {
    const diagnostic: DirectoryPreflightRefusal = { branch, directoryKind: 'path',
      requestedDirectory, ...(directory ? { directory } : {}),
      ...(process.geteuid ? { effectiveUid: process.geteuid() } : {}) };
    try { (onDirectoryPreflightRefused ?? recordDirectoryPreflightRefusal)(diagnostic); }
    catch { /* Diagnostics cannot replace the native preparation result. */ }
  };
  let directory: string;
  let checkoutRoot: string | undefined;
  if (command.request.checkoutCreationDraft) {
    const { prepareSessionCreationTarget } = await import('@/session/creation/prepareSessionCreationTarget');
    try {
      const target = await prepareSessionCreationTarget({ request: command.request, scmRegistry, signal,
        onDirectoryPreflightRefused });
      if (!target.ok) return { ok: false, result: projectSpawnValidationFailure(target.launchError ?? target.code) };
      directory = target.directory;
      checkoutRoot = target.checkout?.finalDirectory;
    } catch (error) {
      const code = readRpcErrorCode(error);
      if (code !== 'checkout_failed' && code !== 'checkout_unavailable') throw error;
      const cause = ActionFailureCauseV1Schema.safeParse(error && typeof error === 'object' && 'failureCause' in error
        ? error.failureCause : undefined);
      return { ok: false, result: projectSpawnValidationFailure(code), ...(cause.success ? { failureCause: cause.data } : {}) };
    }
  } else {
    const canonical = resolveCanonicalAbsolutePath(command.request.directory.path);
    if (!canonical) {
      refused('canonical_path');
      return { ok: false, result: projectWorkspaceSpawnFailure(SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, 'workspace_path_invalid') };
    }
    directory = canonical.path;
  }
  const ensured = await ensureSessionDirectory({ directory,
    approvedNewDirectoryCreation: command.approvedNewDirectoryCreation });
  signal?.throwIfAborted();
  if (!ensured.ok && ensured.response.type === 'error') refused('directory_readiness', directory);
  return ensured.ok ? { ok: true, directory, directoryCreated: ensured.directoryCreated,
    checkoutCreated: checkoutRoot !== undefined, ...(checkoutRoot !== undefined ? { checkoutRoot } : {}) }
    : { ok: false, result: ensured.response };
}

export type OpenSessionDirectoryEffect = (input: Readonly<{
  preparedIdentity: PreparedRequesterNativeIdentity;
  operationKey: string;
  signal: AbortSignal;
}>) => Promise<FilesystemEffectChannel>;

/** Send Session directory preparation to its selected filesystem identity. */
export async function prepareSessionDirectoryEffect(input: Readonly<{
  request: SessionCreationTargetPreparationRequestV1;
  approvedNewDirectoryCreation: boolean;
  registry: ResolvedExecutablePluginRuntimeRegistry;
  signal: AbortSignal;
  requestId?: string;
  native?: Readonly<{ identity: PreparedRequesterNativeIdentity; open: OpenSessionDirectoryEffect }>;
}>): Promise<NativeSessionDirectoryResult> {
  if (!input.native) {
    const { resolveDefaultScmBackendRegistry } = await import('@/scm/scmBackendCatalog');
    const registry = input.request.checkoutCreationDraft
      ? await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: input.registry }) : undefined;
    return await prepareSessionDirectory(input, input.signal, undefined, registry);
  }
  const { prepareAdmittedScmEffect } = await import('@/workspaces/activation/workspaceEffect');
  const scm = input.request.checkoutCreationDraft ? await prepareAdmittedScmEffect({ registry: input.registry }) : undefined;
  const command = { kind: 'session.directory.prepare' as const, request: input.request,
    approvedNewDirectoryCreation: input.approvedNewDirectoryCreation, ...(scm ? { scm: scm.effect } : {}) };
  const channel = await input.native.open({ preparedIdentity: input.native.identity, operationKey: randomUUID(), signal: input.signal });
  try {
    scm?.assertCurrent();
    return NativeSessionDirectoryResultSchema.parse(await channel.request(command));
  } finally {
    const { closeFilesystemEffectAfterResult } = await import('./accessPolicy/filesystemEffectAdmission');
    await closeFilesystemEffectAfterResult(channel.dispose, input.requestId);
  }
}
