import { readSessionHandoffGuestRefusal } from '@/session/handoff/agentBundle/import';
import {
  type RuntimeDescriptorV1,
  type SessionHandoffResumePlan,
} from '@happier-dev/protocol';

import { createSessionHandoffSourceExportStore } from '../../../session/handoff/state/sessionHandoffSourceExportStore';
import {
  createSessionHandoffPrepareTargetJobStore,
} from '../../../session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import type { SessionHandoffAgentBundle } from '../../../session/handoff/types';

import type { SessionHandoffRuntimeConfig } from './runtimeConfig';
import {
  createSessionHandoffPrepareTargetWorkflow,
  type SessionHandoffPrepareTargetWorkflow,
} from './prepareTargetWorkflow';
import { hasUnsupportedWorkspaceAction, workspaceSyncUpdateRequired } from './workspaceSyncGuard';
import type { RunSessionHandoffPrepareTargetJobInput } from './prepareTargetRunJob';
import type { ResolvePrepareTargetBootstrapInput } from './prepareTargetBootstrap';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { SessionHandoffPrepareTargetRequestSchema, type SessionHandoffPrepareTargetRequest } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';

type SessionHandoffPrepareTargetJobStore = ReturnType<typeof createSessionHandoffPrepareTargetJobStore>;
type SessionHandoffSourceExportStore = ReturnType<typeof createSessionHandoffSourceExportStore>;

export type RegisterSessionHandoffPrepareTargetRpcHandlerInput = Readonly<{
  prepareJobStore: SessionHandoffPrepareTargetJobStore;
  sourceExportStore: SessionHandoffSourceExportStore;
  activePrepareJobs: Map<string, Promise<void>>;
  prepareTargetJobLeaseOwnerId: string;
  runtimeConfig: SessionHandoffRuntimeConfig;
  acquirePayloadTransport?: (request: SessionHandoffPrepareTargetRequest, context?: RpcHandlerContext,
    authorization?: RpcHandlerContext['callerInputAuthorization']) =>
    ReturnType<NonNullable<RunSessionHandoffPrepareTargetJobInput['acquirePayloadTransport']>>;
  existingStateSupported?: boolean;
  prepareManagedDirectoryPlacement?: (request: Parameters<NonNullable<ResolvePrepareTargetBootstrapInput['prepareManagedDirectoryPlacement']>>[0], context?: RpcHandlerContext) => ReturnType<NonNullable<ResolvePrepareTargetBootstrapInput['prepareManagedDirectoryPlacement']>>;
  resolveExistingSessionState?: (request: Parameters<NonNullable<RunSessionHandoffPrepareTargetJobInput['resolveExistingSessionState']>>[0], targetPath: string, context?: RpcHandlerContext) => ReturnType<NonNullable<RunSessionHandoffPrepareTargetJobInput['resolveExistingSessionState']>>;
  agentIsolation?: HostAgentIsolationLaunchContext;
  prepareMemberImport?: (context?: RpcHandlerContext) => Promise<RunSessionHandoffPrepareTargetJobInput['memberImport']>;
  importSessionBundle: (
    bundle: SessionHandoffAgentBundle,
    targetPath: string,
    sessionStorageMode: 'direct' | 'persisted',
    sessionId?: string,
    context?: RpcHandlerContext,
  ) => Promise<Readonly<{
    remoteSessionId: string;
    directSource: Record<string, unknown>;
    runtimeDescriptorV1?: RuntimeDescriptorV1;
    resume: SessionHandoffResumePlan;
  }>>;
}>;

export type RegisterSessionHandoffPrepareTargetRpcHandlerResult = Readonly<{
  handle: (raw: unknown, context?: RpcHandlerContext) => ReturnType<SessionHandoffPrepareTargetWorkflow['handlePrepareTargetRaw']>;
  resumePersistedPrepareTarget: (record: Parameters<SessionHandoffPrepareTargetWorkflow['resumePersistedPrepareTarget']>[0], context?: RpcHandlerContext) => Promise<void>;
}>;

export function createSessionHandoffPrepareTargetActionHandler(
  params: RegisterSessionHandoffPrepareTargetRpcHandlerInput,
): RegisterSessionHandoffPrepareTargetRpcHandlerResult {
  const createWorkflow = (context?: RpcHandlerContext, authorization?: RpcHandlerContext['callerInputAuthorization']) => createSessionHandoffPrepareTargetWorkflow({ ...params,
    ...(authorization ? { prepareTargetAuthorization: authorization } : {}),
    acquirePayloadTransport: params.acquirePayloadTransport
      ? request => {
        const resume = context?.callerInputAuthorization?.binding;
        if (resume && (!authorization
            || authorization.binding.accountId !== resume.accountId
            || authorization.binding.handoffContinuation?.rootRequestId !== resume.handoffContinuation?.rootRequestId
            || authorization.binding.handoffContinuation?.rootRequestEnvelopeDigest !== resume.handoffContinuation?.rootRequestEnvelopeDigest)) {
          throw Object.assign(new Error('Handoff recovery does not match the retained prepare authority'), { code: 'handoff_admission_mismatch' });
        }
        return params.acquirePayloadTransport!(request, context, authorization);
      } : undefined,
    ...(params.prepareManagedDirectoryPlacement ? { prepareManagedDirectoryPlacement: request => params.prepareManagedDirectoryPlacement!(request, context) } : {}),
    ...(params.resolveExistingSessionState ? { resolveExistingSessionState: (request, targetPath) => params.resolveExistingSessionState!(request, targetPath, context) } : {}),
    readImportRefusal: agentId => readSessionHandoffGuestRefusal(context, 'importBundle', agentId, params.agentIsolation),
    importSessionBundle: (bundle, targetPath, storageMode, sessionId) => params.importSessionBundle(bundle, targetPath, storageMode, sessionId, context),
    prepareMemberImport: params.prepareMemberImport
      ? () => params.prepareMemberImport!(context)
      : async () => (await import('@/session/handoff/agentBundle/memberImport')).prepareMemberSessionHandoffImport(context),
  });

  return {
    handle: async (raw: unknown, context?: RpcHandlerContext) => {
      if (hasUnsupportedWorkspaceAction(raw)) return workspaceSyncUpdateRequired();
      const parsed = SessionHandoffPrepareTargetRequestSchema.safeParse(raw);
      if (parsed.success && parsed.data.stateTransfer === 'existing') {
        if (params.existingStateSupported !== true) return { ok: false, errorCode: 'handoff_existing_state_update_required' } as const;
        return createWorkflow(context).handlePrepareTargetRaw(raw);
      }
      return await createWorkflow(context, context?.callerInputAuthorization).handlePrepareTargetRaw(raw);
    },
    resumePersistedPrepareTarget: async (record, context) => {
      await createWorkflow(context, record.prepareTargetAuthorization).resumePersistedPrepareTarget(record);
    },
  };
}
