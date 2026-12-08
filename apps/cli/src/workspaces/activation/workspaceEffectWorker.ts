import type { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { createBackgroundServiceProcessFrameDecoder, encodeBackgroundServiceProcessFrame, parseBackgroundServiceProcessMessage } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessProtocol';
import { createBackgroundServiceProcessServiceClient, type BackgroundServiceProcessBridgeValue } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessBridge';
import type { WorkspaceCheckoutEffect, WorkspaceCheckoutEffectContext } from './workspaceEffect';
import type { MaterializedProjectCheckout } from './materializeProjectCheckout';
import type { PrivateProjectNativeSyncProcessPort,
  PrivateProjectSyncEffectConfiguration, PrivateProjectSyncNetwork, WorkspaceNativeSyncEffect, WorkspaceNativeCopyBaselineEffect } from './privateProjectSyncEffect';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { MemberScmReadEffect, MemberScmRemovalService } from '@/scm/rpc/memberScmRead';
import type { MemberSessionImportEffect, MemberSessionImportRecord, ReadMemberSessionImportBundleChunk } from '@/session/handoff/agentBundle/memberImportEffect';
import type { MemberSessionExportEffect, MemberSessionExportRecord, WriteMemberSessionExportBundleChunk } from '@/session/handoff/agentBundle/memberExportEffect';
import type { MemberSessionDirectoryRemovalEffect, MemberSessionDirectoryRemovalService } from '@/session/creation/memberSessionDirectoryRemoval';

import type { MemberScmComparisonEffect, MemberScmComparisonServices } from '@/scm/rpc/memberScmComparison';
import type { MemberProjectReadEffect, MemberProjectReadService } from './memberProjectInspection';

async function checkoutRefusal() {
  const { privateProjectCheckoutRefusal } = await import('./privateProjectCheckout');
  return privateProjectCheckoutRefusal();
}

export type WorkspaceEffectServices = Partial<MemberScmComparisonServices> & Readonly<{
  connectedAccounts?: WorkspaceCheckoutEffectContext['connectedAccounts'];
  acquireGitHubAppCloneToken?: (selection: Parameters<NonNullable<WorkspaceCheckoutEffectContext['acquireGitHubAppCloneToken']>>[0]) => Promise<string>;
  onEffectsIssued(): Promise<void>;
  complete(result: MaterializedProjectCheckout): Promise<void>;
  fail(error: Error, effectsIssued: boolean): Promise<void>;
  readNativeSyncConfiguration?(): Promise<Readonly<{ configuration: PrivateProjectSyncEffectConfiguration; network: PrivateProjectSyncNetwork }>>;
  completeNativeSync?(result: PrivateProjectNativeSyncProcessPort): Promise<void>;
  completeNativeCopyBaseline?(result: WorkspaceManifest | null): Promise<void>;
  /** A local repository operation run as the member: its whole SCM response. */
  completeScmRead?(response: unknown): Promise<void>;
  /** Native observation facts from the member process, scoped to the parked watch. */
  reportScmWatchEvent?(event: 'ready' | 'changed'): Promise<void>;
  /** Existing Project removal owner; child supplies filesystem facts and the destructive effect. */
  removeScmWorktree?: MemberScmRemovalService;
  /** A member's handoff Session import: the Agent's native result or typed failure. */
  completeSessionImport?(record: MemberSessionImportRecord): Promise<void>;
  readSessionImportBundleChunk?: ReadMemberSessionImportBundleChunk;
  completeSessionExport?(record: MemberSessionExportRecord): Promise<void>;
  writeSessionExportBundleChunk?: WriteMemberSessionExportBundleChunk;
  removeSessionDirectory?: MemberSessionDirectoryRemovalService;
  completeSessionDirectoryRemoval?(): Promise<void>;
  readProject?: MemberProjectReadService;
}>;

/** Early same-binary entry, before CLI/Account bootstrap. Private inherited
 * pipe only; the native launch shim already checks the actual selected UID. */
export async function runWorkspaceEffectWorker(args: readonly string[], io: Readonly<{
  input: Readable; output: Writable; signal: AbortSignal;
  /** OS boundary override for stream-composition tests, never a request field. */
  currentDirectory?: () => string;
}>): Promise<void> {
  if (args.length) throw await checkoutRefusal();
  const decoder = createBackgroundServiceProcessFrameDecoder();
  let client: ReturnType<typeof createBackgroundServiceProcessServiceClient<WorkspaceEffectServices>> | undefined;
  const operation = new AbortController();
  const signal = AbortSignal.any([io.signal, operation.signal]);
  const send = (message: unknown) => { io.output.write(encodeBackgroundServiceProcessFrame(message)); };
  let running: Promise<void> | undefined;
  let runId: string | undefined;
  let nativeSync: PrivateProjectNativeSyncProcessPort | undefined;
  try {
    for await (const chunk of io.input) {
      for (const raw of decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))) {
        const message = parseBackgroundServiceProcessMessage(raw);
        if (message.kind === 'services' && client) { client.receive(message.message); continue; }
        if (message.kind === 'abort' && message.id === runId || message.kind === 'stop') { operation.abort(); continue; }
        if (message.kind !== 'run' || running) throw new Error('workspace_effect_protocol_invalid');
        // Admission/source descriptors are inherited solely from the parent
        // owner, exactly as in the existing background-process bootstrap.
        const dispatched = message.context as WorkspaceCheckoutEffect | WorkspaceNativeSyncEffect | WorkspaceNativeCopyBaselineEffect | MemberScmReadEffect | MemberScmComparisonEffect | MemberSessionImportEffect | MemberSessionExportEffect | MemberSessionDirectoryRemovalEffect | MemberProjectReadEffect;
        const effect = 'kind' in dispatched && dispatched.kind === 'native_sync' ? dispatched.checkout : dispatched;
        if (effect.workspaceRoot !== (io.currentDirectory ?? process.cwd)()) {
          throw await checkoutRefusal();
        }
        runId = message.id;
        client = createBackgroundServiceProcessServiceClient<WorkspaceEffectServices>({
          description: message.services as BackgroundServiceProcessBridgeValue,
          send: value => send({ kind: 'services', message: value }), signal,
        });
        const services = client.services;
        running = (async () => {
          let effectsIssued = false;
          try {
            if ('kind' in dispatched && dispatched.kind === 'project_read') {
              if (!services.readProject) throw await checkoutRefusal();
              const { executeMemberProjectRead } = await import('./memberProjectInspection');
              await executeMemberProjectRead(dispatched, signal, { readProject: services.readProject });
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'scm_comparison') {
              if (!services.completeScmRead || !services.comparisonShelf) throw await checkoutRefusal();
              const { executeMemberScmComparison } = await import('@/scm/rpc/memberScmComparison');
              await services.completeScmRead(await executeMemberScmComparison(dispatched, signal,
                { ...services, comparisonShelf: services.comparisonShelf }));
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'scm_read') {
              if (!services.completeScmRead) throw await checkoutRefusal();
              const { executeMemberScmRead } = await import('@/scm/rpc/memberScmRead');
              const read = () => executeMemberScmRead(dispatched, signal, services);
              // Another person's network or hosting work: the same requester scope as the daemon's, with only the
              // accounts the daemon brokered for them (none: every credential use settles authentication required).
              if (dispatched.requesterCredentials) {
                const { runWithAdmittedScmRequesterCredentials } = await import('@/scm/accountScope');
                await services.completeScmRead(await runWithAdmittedScmRequesterCredentials(services.connectedAccounts ?? null, read));
              } else {
                await services.completeScmRead(await read());
              }
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'session_import') {
              if (!services.completeSessionImport) throw await checkoutRefusal();
              const { executeMemberSessionImport } = await import('@/session/handoff/agentBundle/memberImportEffect');
              await services.completeSessionImport(await executeMemberSessionImport(dispatched, signal, services.readSessionImportBundleChunk));
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'session_export') {
              if (!services.completeSessionExport || !services.writeSessionExportBundleChunk) throw await checkoutRefusal();
              const { executeMemberSessionExport } = await import('@/session/handoff/agentBundle/memberExportEffect');
              await services.completeSessionExport(await executeMemberSessionExport(dispatched, signal, services.writeSessionExportBundleChunk));
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'session_directory_remove') {
              if (!services.removeSessionDirectory || !services.completeSessionDirectoryRemoval) throw await checkoutRefusal();
              const { executeMemberSessionDirectoryRemoval } = await import('@/session/creation/memberSessionDirectoryRemoval');
              await executeMemberSessionDirectoryRemoval(dispatched, signal, { removeSessionDirectory: services.removeSessionDirectory });
              await services.completeSessionDirectoryRemoval();
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'native_sync') {
              if (!services.readNativeSyncConfiguration || !services.completeNativeSync) throw await checkoutRefusal();
              // Send the first service request while the native Sync graph loads.
              const [configuration, { executePrivateProjectSyncEffect }] = await Promise.all([
                services.readNativeSyncConfiguration(),
                import('./privateProjectSyncEffect'),
              ]);
              nativeSync = await executePrivateProjectSyncEffect(dispatched, configuration.configuration, configuration.network, { signal,
                connectedAccounts: services.connectedAccounts,
                onEffectsIssued: () => { effectsIssued = true; void services.onEffectsIssued().catch(() => {}); } });
              await services.completeNativeSync(nativeSync);
              send({ kind: 'settled', id: runId });
              return;
            }
            if ('kind' in dispatched && dispatched.kind === 'native_copy_baseline') {
              if (!services.completeNativeCopyBaseline) throw await checkoutRefusal();
              const { readWorkspaceSyncNativeCopyOnceBaseline } = await import('@/workspaces/sync/workspaceSyncTargetBootstrap');
              await services.completeNativeCopyBaseline(await readWorkspaceSyncNativeCopyOnceBaseline({
                materializationDirectory: join(dispatched.memberHome, '.happier', 'workspace-sync', 'materialization'),
                owner: dispatched.owner, policyDigest: dispatched.policyDigest,
              }));
              send({ kind: 'settled', id: runId });
              return;
            }
            const { executeWorkspaceCheckoutEffect } = await import('./workspaceEffect');
            const result = await executeWorkspaceCheckoutEffect(effect as WorkspaceCheckoutEffect, { signal,
              connectedAccounts: services.connectedAccounts,
              acquireGitHubAppCloneToken: services.acquireGitHubAppCloneToken
                ? (selection) => services.acquireGitHubAppCloneToken!(selection) : undefined,
              onEffectsIssued: () => { effectsIssued = true; void services.onEffectsIssued().catch(() => {}); },
            });
            await services.complete(result);
            send({ kind: 'settled', id: runId });
          } catch (error) {
            // Cancellation can close the service bridge before the process receives its stop signal.
            if ('kind' in dispatched && (dispatched.kind === 'scm_read' || dispatched.kind === 'session_import' || dispatched.kind === 'session_export')
              && (signal.aborted || (await import('@happier-dev/protocol/rpcErrors')).readRpcErrorCode(error)
                === 'background_service_process_bridge_closed')) return;
            // The existing bridge ErrorValue preserves PluginError.data,
            // including reason/phase. Do not flatten it into failed.code/message.
            await services.fail('kind' in dispatched && dispatched.kind === 'native_sync'
              ? (await import('./privateSyncEffectError')).privateSyncEffectError(error)
              : error instanceof Error ? error : new Error('workspace_effect_failed'), effectsIssued);
            send({ kind: 'settled', id: runId });
          }
        })();
      }
    }
  } finally {
    operation.abort();
    try { await running; } finally {
      try { await nativeSync?.dispose(); } finally { await client?.dispose(); }
    }
  }
}
