import { randomUUID } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { requiresRequesterWorkspaceCapture } from '@/api/machine/machineRpcAuthorization';
import { privateProjectCheckoutRefusal } from '@/workspaces/activation/privateProjectCheckout';
import {
  readHostAgentIsolationLaunchBinary,
  selectHostRequesterExecutionIdentity,
  resolveHostRequesterAgentExecutionIdentity,
  type HostAgentIsolationLaunchContext,
} from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { prepareAgentIsolationMemberForIntent } from '@/daemon/agentIsolation/prepareNativeOperation';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import {
  authorizeWorkspaceEffectLaunch,
  runWorkspaceEffectChild,
} from '@/workspaces/activation/workspaceEffectProcess';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { logger } from '@/ui/logger';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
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

export type MemberSessionHandoffImportDeps = Readonly<{
  agentIsolation?: HostAgentIsolationLaunchContext;
  nativeOperationRuntime?: Pick<ApiMachineClient, 'prepareNativeOperation'>;
  resolveHostHomeServerIdentityId?: () => Promise<string | null>;
  platform?: NodeJS.Platform;
}>;

export type MemberSessionHandoffImport = Readonly<{
  /** The member's own folder; the handoff directory must be inside it. */
  workspaceRoot: string;
  agentUid: number;
  import(
    input: Readonly<{
      bundle: SessionHandoffAgentBundle;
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
 * The workspace capture policy selects guest placement. A guest needs a
 * separate member identity before the target can import or create a directory.
 */
export async function prepareMemberSessionHandoffImport(
  context: RpcHandlerContext | undefined,
  deps: MemberSessionHandoffImportDeps = {},
): Promise<MemberSessionHandoffImport | undefined> {
  const admission = context?.machineAdmission;
  if (!context || !admission || !requiresRequesterWorkspaceCapture(admission))
    return undefined;
  const agentIsolation = deps.agentIsolation;
  const snapshot = agentIsolation?.read();
  const placement = resolveMachineAgentExecutionPlacementV1({
    policy: snapshot ?? { enabled: false },
    platform: deps.platform ?? process.platform,
  });
  const unavailable = () =>
    Object.assign(new Error('Member execution setup is unavailable'), {
      code: 'agent_isolation_unavailable',
    });
  const { nativeOperationRuntime } = deps;
  if (placement !== 'member' || !agentIsolation?.readMember) throw unavailable();
  const homeServerIdentityId =
    (await deps.resolveHostHomeServerIdentityId?.()) ??
    context.requesterSessionBootstrap?.homeServerIdentityId ??
    context.callerInputAuthorization?.binding.serverIdentityId;
  if (!homeServerIdentityId) throw unavailable();
  const selected = resolveHostRequesterAgentExecutionIdentity(
    selectHostRequesterExecutionIdentity({
      rpcContext: context,
      hostHomeServerIdentityId: homeServerIdentityId,
      sessionRequester: context.requesterSessionBootstrap?.attribution,
      sessionRequesterHomeServerIdentityId:
        context.requesterSessionBootstrap?.homeServerIdentityId,
    }),
  );
  if (selected.kind !== 'isolated') throw unavailable();
  const requesterIdentity = { ...selected, homeServerIdentityId };
  const observed = await prepareAgentIsolationMemberForIntent(agentIsolation, {
    requesterIdentity,
    rpcContext: context,
    signal: context.signal,
  });
  const workspaceRoot = observed.identity.workspaceRoot;
  return {
    workspaceRoot,
    agentUid: observed.identity.agentUid,
    import: async (input) => {
      const inside = (path: string) =>
        isCanonicalAbsolutePathInsideRoot(workspaceRoot, path);
      if (
        !inside(input.targetPath) ||
        (input.workspace && !inside(input.workspace.rootPath))
      ) {
        throw privateProjectCheckoutRefusal(
          'workspace_private_checkout_review_required',
        );
      }
      if (!nativeOperationRuntime) throw unavailable();
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      let native: Awaited<ReturnType<ApiMachineClient['prepareNativeOperation']>> | undefined;
      let bundleFile: FileHandle | undefined;
      try {
        const registry = lease.registry;
        const pluginId = registry.contributes.agents.find(
          (agent) => agent.id === input.bundle.agentId,
        )?.identity?.pluginId;
        const plugins = pluginId
          ? registry.readAdmittedBackgroundServicePlugins?.([pluginId])
          : undefined;
        if (!plugins?.length)
          throw new Error(
            `Unsupported handoff provider: ${input.bundle.agentId}`,
          );
        const id = randomUUID();
        const environment = buildMemberAgentInstallEnvironment(observed.identity.home);
        const material = { materializationKey: id, environment, selectedMaterials: [] };
        native = await nativeOperationRuntime.prepareNativeOperation({
          requesterIdentity: selected,
          preparedIdentity: { ...observed, kind: 'member', requesterIdentity, snapshot },
          allowMemberPreparation: false,
          signal: input.signal,
          readMaterial: () => material,
        });
        const executable = readHostAgentIsolationLaunchBinary(native.agentIsolation);
        if (!executable) throw unavailable();
        const stagedPath = join(native.materialTarget.runtimeHome, 'received-agent-bundle.bin');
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
          agentId: input.bundle.agentId,
          plugins,
          generation: registry.generation,
          bundle: rebasedBundle?.bundle ?? input.bundle,
          ...(stagedBundle ? { stagedBundle } : {}),
          targetDirectory: input.targetPath,
          ...(input.workspace ? { workspace: input.workspace } : {}),
        };
        // The member Workspace effect child, with the member's HOME for the Agent's own state.
        const launch = await authorizeWorkspaceEffectLaunch({
          agentIsolation: native.agentIsolation,
          requesterIdentity: selected,
          signal: input.signal,
          assertCurrent: () => input.signal.throwIfAborted(),
          managedHappierBinaryPath: executable,
          workspaceRoot,
          env: environment,
        });
        let record: MemberSessionImportRecord | undefined;
        let failure: unknown;
        const outcome = await runWorkspaceEffectChild({
          launch,
          signal: input.signal,
          id,
          effect,
          refusal: (code) => Object.assign(unavailable(), { code }),
          services: {
            onEffectsIssued: async () => {},
            complete: async () => {
              throw unavailable();
            },
            fail: async (error: Error) => {
              failure = error;
            },
            completeSessionImport: async (value: MemberSessionImportRecord) => {
              record = value;
            },
            ...(readBundleChunk ? { readSessionImportBundleChunk: readBundleChunk } : {}),
          },
        });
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
            : Object.assign(new Error(record.message), { code: record.code });
        }
        return await projectImportedSessionHandoffState({
          value: record.value,
          agentId: input.bundle.agentId,
          targetPath: input.targetPath,
          sessionStorageMode: input.sessionStorageMode,
        });
      } finally {
        const cleanup = await Promise.allSettled([bundleFile?.close(), native?.dispose(), lease.release()]);
        if (cleanup.some(result => result.status === 'rejected')) {
          logger.warnLocalFile('[Session handoff] Member import cleanup failed');
        }
      }
    },
  };
}
