import { realpath, writeFile } from 'node:fs/promises';
import type { ClaudeHandoffTargetImportDiagnosticV1 } from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionHandoffTypedImportFailureCode, SessionHandoffTypedImportError } from './import';
import type { HandoffImportResultV1 } from '@happier-dev/agents';
import { loadAdmittedPluginProcessRegistrations } from '@/plugins/runtime/lifecycle/activation/admittedProcessPlugins';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { prepareAgentLaunchNativeHome, resolveAgentLaunchNativeHomeDirectory } from '@/daemon/agentIsolation/agentLaunchNativeHome';
import { isCanonicalConnectedServiceMaterializedRoot } from '@/daemon/connectedServices/materialize/privateMaterializedRoot';
import { privateProjectCheckoutRefusal } from '@/workspaces/activation/privateProjectCheckout';
import { getPathRemainderWithinBase } from '../paths/sessionHandoffPathNormalization';
import { ensureSessionHandoffWorkspaceCwd } from '../paths/sessionHandoffWorkspaceCwd';
import type { SessionHandoffAgentBundle } from '../types';

/** A member's Session import, run whole by the member Workspace effect
 * child (`workspace-effect`) with the member folder as its working directory.
 * Plugin descriptors come from their sole admission owner on the daemon. */
export type MemberSessionImportEffect = Readonly<{
  kind: 'session_import';
  workspaceRoot: string;
  /** With Manage the Session may work outside the member folder; the host already prepared the folder. */
  anyFolder?: boolean;
  agentId: string;
  plugins: readonly AdmittedBackgroundServicePlugin[];
  generation: number;
  bundle: SessionHandoffAgentBundle;
  stagedBundle?: Readonly<{ filePath: string; sizeBytes: number }>;
  sessionRuntimeHome?: string;
  targetDirectory: string;
  workspace?: Readonly<{ rootPath: string; sessionRelativeCwd: string }>;
}>;

export type ReadMemberSessionImportBundleChunk = (offsetBytes: number) => Promise<Uint8Array>;

/** The Agent's native result, or its typed failure, for the host to project once. */
export type MemberSessionImportRecord =
  | Readonly<{ t: 'imported'; value: HandoffImportResultV1 }>
  | Readonly<{ t: 'failed'; code: string; message: string; failureCause?: ActionFailureCauseV1; diagnostics?: readonly ClaudeHandoffTargetImportDiagnosticV1[] }>;

function readCode(error: unknown): string {
  return error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'target_import_failed';
}

async function prepareMemberWorkspaceCwd(request: MemberSessionImportEffect): Promise<void> {
  const refusal = () => privateProjectCheckoutRefusal('workspace_private_checkout_review_required');
  const sessionRelativeCwd = request.workspace?.sessionRelativeCwd
    ?? getPathRemainderWithinBase(request.targetDirectory, request.workspaceRoot);
  if (sessionRelativeCwd === null) throw refusal();
  try {
    await ensureSessionHandoffWorkspaceCwd({
      workspaceRootPath: request.workspace?.rootPath ?? request.workspaceRoot,
      sessionRelativeCwd,
      targetPath: request.targetDirectory,
      confinementRootPath: request.workspaceRoot,
      ...(request.workspace ? {} : { createIfMissing: false }),
    });
  } catch (error) {
    if (readCode(error) === 'workspace_root_unsafe') throw refusal();
    throw error;
  }
}

/** Runs as the requester's member OS user, with the member's HOME: the cwd and the
 * Agent's own session import are the member's effects, never the host's. */
async function importAsMember(
  request: MemberSessionImportEffect,
  signal: AbortSignal,
  readBundleChunk: ReadMemberSessionImportBundleChunk | undefined,
): Promise<HandoffImportResultV1> {
  if (!request.anyFolder) await prepareMemberWorkspaceCwd(request);
  signal.throwIfAborted();
  if (request.sessionRuntimeHome) {
    const memberHome = process.env.HOME;
    if (!memberHome || !await isCanonicalConnectedServiceMaterializedRoot({ baseDir: await realpath(memberHome),
      rootDir: resolveAgentLaunchNativeHomeDirectory(request.sessionRuntimeHome), allowMissing: true })) {
      throw Object.assign(new Error('Member Agent home is unavailable'), { code: 'agent_isolation_unavailable' });
    }
    await prepareAgentLaunchNativeHome(request.sessionRuntimeHome);
  }
  if (request.stagedBundle) {
    const { filePath, sizeBytes } = request.stagedBundle;
    if (!readBundleChunk) throw new Error('Member handoff bundle transfer is unavailable');
    async function* readChunks(readChunk: ReadMemberSessionImportBundleChunk) {
      let offset = 0;
      while (offset < sizeBytes) {
        signal.throwIfAborted();
        const chunk = await readChunk(offset);
        offset += chunk.byteLength;
        yield chunk;
      }
    }
    // The native launch shim already created this member-owned operation home
    // and its retirement owns complete and partial copies.
    await writeFile(filePath, readChunks(readBundleChunk), { mode: 0o600, flag: 'wx', signal });
    signal.throwIfAborted();
  }
  // Host services stay with the daemon; the import runs with the member's own process authority.
  const registry = await loadAdmittedPluginProcessRegistrations(
    request.plugins,
    request.generation,
    async () => createUnavailablePluginServices(),
  );
  try {
    const lease = registry.agentRuntimesByAgentId.get(request.agentId);
    if (!lease)
      throw Object.assign(new Error('The admitted Agent is unavailable in the member process'), {
        code: 'agent_version_unsupported',
      });
    if (!lease.hasPrimaryRuntime)
      throw Object.assign(new Error('The Agent has no runtime to import a handoff'), {
        code: 'agent_version_unsupported',
      });
    const runtime = await lease.createRuntime({ signal });
    const handoff = runtime.surfaces?.handoff;
    if (!handoff)
      throw Object.assign(new Error('The Agent cannot import a handoff'), {
        code: 'agent_version_unsupported',
      });
    const context = await lease.createAgentRuntimeSurfaceInvocationContext({
      cwd: request.targetDirectory,
    });
    const imported = await handoff.importBundle(
      { bundle: request.bundle, targetDirectory: request.targetDirectory },
      context,
    );
    if (!imported.ok) {
      const typedCode = readSessionHandoffTypedImportFailureCode(imported);
      if (typedCode) throw new SessionHandoffTypedImportError({ code: typedCode,
        message: imported.message, diagnostics: imported.diagnostics });
    }
    if (!imported.ok)
      throw Object.assign(new Error(imported.message ?? imported.code), {
        code: imported.code,
      });
    return imported.value;
  } finally {
    await registry.dispose();
  }
}

/** Member child side: the cwd and the Agent's own Session import, as the member. */
export async function executeMemberSessionImport(
  effect: MemberSessionImportEffect,
  signal: AbortSignal,
  readBundleChunk?: ReadMemberSessionImportBundleChunk,
): Promise<MemberSessionImportRecord> {
  try {
    return { t: 'imported', value: await importAsMember(effect, signal, readBundleChunk) };
  } catch (error) {
    signal.throwIfAborted();
    return {
      t: 'failed',
      code: readCode(error),
      ...(error instanceof SessionHandoffTypedImportError ? { diagnostics: error.diagnostics } : {}),
      failureCause: projectActionFailureCauseV1(error, 'session_handoff.target_import', { allowUnknownErrorCode: true }),
      message:
        error instanceof Error && error.message ? error.message : readCode(error),
    };
  }
}
