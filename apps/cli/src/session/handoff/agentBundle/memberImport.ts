import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { requiresRequesterWorkspaceCapture } from '@/api/machine/machineRpcAuthorization';
import { readConnectedServiceMaterializationIdentityFromMetadata, resolveSessionMaterializationKey } from '@/daemon/connectedServices/materialization/identity';
import { privateProjectCheckoutRefusal } from '@/workspaces/activation/privateProjectCheckout';
import { logger } from '@/ui/logger';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import {
  memberHandoffUnavailable,
  prepareSessionHandoffMemberRuntime,
  type MemberSessionHandoffRuntimeDeps,
} from './memberRuntime';
import type {
  ImportedSessionHandoffBundle,
  SessionHandoffAgentBundle,
} from '../types';
import { readSessionHandoffAgentBundleFileChunk, rebaseSessionHandoffAgentBundleFilePaths } from './file';
import {
  projectImportedSessionHandoffState,
  SessionHandoffTypedImportError,
  readSessionHandoffTypedImportFailureCode,
} from './import';
import type {
  MemberSessionImportEffect,
  MemberSessionImportRecord,
  ReadMemberSessionImportBundleChunk,
} from './memberImportEffect';

export type MemberSessionHandoffImportDeps = MemberSessionHandoffRuntimeDeps & Readonly<{
  loadSessionMetadata?(sessionId: string): Promise<Record<string, unknown> | null>;
}>;

export type MemberSessionHandoffImport = Readonly<{
  /** The member's own folder, which the handoff directory must be inside. Absent with Manage: any folder, as for a Session started there. */
  workspaceRoot?: string;
  agentUid: number;
  import(
    input: Readonly<{
      bundle: SessionHandoffAgentBundle;
      sessionId?: string;
      /** Set by the target job from its own received or same-Machine artifact. */
      bundleFilePath?: string;
      targetPath: string;
      sessionStorageMode: 'direct' | 'persisted';
      workspace?: Readonly<{ rootPath: string; sessionRelativeCwd: string }>;
      signal: AbortSignal;
    }>,
  ): Promise<ImportedSessionHandoffBundle>;
}>;

/**
 * Session import and cwd creation on another person's separate-users Machine run as
 * the requester's member OS user with the member's HOME (owner ruling 2026-11-15).
 * A guest without Manage needs that member identity before the target can import
 * or create a directory. With Manage they have it where the Machine gives people
 * users of their own; elsewhere the Agent imports into their own home on the host.
 */
export async function prepareMemberSessionHandoffImport(
  context: RpcHandlerContext | undefined,
  deps: MemberSessionHandoffRuntimeDeps = {},
): Promise<MemberSessionHandoffImport | undefined> {
  const admission = context?.machineAdmission;
  if (!context || !admission || admission.actorAccountId === admission.custodianAccountId)
    return undefined;
  const anyFolder = !requiresRequesterWorkspaceCapture(admission);
  const member = await prepareSessionHandoffMemberRuntime(context, deps);
  if (!member) {
    if (anyFolder) return undefined;
    throw memberHandoffUnavailable();
  }
  const sessionId = context.requesterSessionBootstrap?.getBoundSessionId();
  const metadata = sessionId ? await deps.loadSessionMetadata?.(sessionId) : undefined;
  if (metadata === null) throw memberHandoffUnavailable();
  const materializationIdentity = readConnectedServiceMaterializationIdentityFromMetadata(metadata);
  const { workspaceRoot, agentUid } = member;
  return {
    ...(anyFolder ? {} : { workspaceRoot }),
    agentUid,
    import: async (input) => {
      const inside = (path: string) =>
        anyFolder || isCanonicalAbsolutePathInsideRoot(workspaceRoot, path);
      if (
        !inside(input.targetPath) ||
        (input.workspace && !inside(input.workspace.rootPath))
      ) {
        throw privateProjectCheckoutRefusal(
          'workspace_private_checkout_review_required',
        );
      }
      let bundleFile: FileHandle | undefined;
      try {
        let record: MemberSessionImportRecord | undefined;
        let failure: unknown;
        const targetSessionId = sessionId ?? input.sessionId;
        const outcome = await member.run(input.bundle.agentId, input.signal, async ({ runtimeHome, sessionRuntimeHome, plugins, generation }) => {
          const stagedPath = join(runtimeHome, 'received-agent-bundle.bin');
          const rebasedBundle = rebaseSessionHandoffAgentBundleFilePaths(input.bundle, input.bundleFilePath, stagedPath);
          let readBundleChunk: ReadMemberSessionImportBundleChunk | undefined;
          let stagedBundle: MemberSessionImportEffect['stagedBundle'];
          if (rebasedBundle) {
            const file = await open(rebasedBundle.sourcePath, 'r');
            bundleFile = file;
            const { size: sizeBytes } = await file.stat();
            stagedBundle = { filePath: stagedPath, sizeBytes };
            readBundleChunk = async offsetBytes => {
              input.signal.throwIfAborted();
              return readSessionHandoffAgentBundleFileChunk(file, sizeBytes, offsetBytes);
            };
          }
          const effect: MemberSessionImportEffect = {
            kind: 'session_import',
            workspaceRoot,
            ...(anyFolder ? { anyFolder } : {}),
            agentId: input.bundle.agentId,
            plugins,
            generation,
            bundle: rebasedBundle?.bundle ?? input.bundle,
            ...(stagedBundle ? { stagedBundle } : {}),
            ...(sessionRuntimeHome ? { sessionRuntimeHome } : {}),
            targetDirectory: input.targetPath,
            ...(input.workspace ? { workspace: input.workspace } : {}),
          };
          return {
            effect,
            services: {
              onEffectsIssued: async () => {},
              complete: async () => { throw memberHandoffUnavailable(); },
              fail: async (error: Error) => { failure = error; },
              completeSessionImport: async (value: MemberSessionImportRecord) => { record = value; },
              ...(readBundleChunk ? { readSessionImportBundleChunk: readBundleChunk } : {}),
            },
          };
        }, targetSessionId ? resolveSessionMaterializationKey(materializationIdentity, targetSessionId) : undefined);
        if (outcome.failure !== undefined) throw outcome.failure;
        if (failure) throw failure;
        input.signal.throwIfAborted();
        if (!outcome.settled || !record)
          throw Object.assign(new Error('The member import outcome is unknown'), {
            code: 'workspace_effect_outcome_unknown',
          });
        if (record.t === 'failed') {
          const typed = readSessionHandoffTypedImportFailureCode(record);
          throw typed
            ? new SessionHandoffTypedImportError({
                code: typed,
                message: record.message,
                failureCause: record.failureCause,
                diagnostics: record.diagnostics,
              })
            : Object.assign(new Error(record.message), { code: record.code, failureCause: record.failureCause });
        }
        return await projectImportedSessionHandoffState({
          value: record.value,
          agentId: input.bundle.agentId,
          targetPath: input.targetPath,
          sessionStorageMode: input.sessionStorageMode,
        });
      } finally {
        await bundleFile?.close().catch(() => logger.warnLocalFile('[Session handoff] Member import cleanup failed'));
      }
    },
  };
}
