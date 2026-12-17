import { EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { isAbsolute } from 'node:path';

import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { HomeDomainConfirmedRollbackErrorCodeV1Schema } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { findExternalSessionNativeImportDestination, materializeExternalSessionSourceInstances } from '@happier-dev/protocol/plugins/backendExternalSessionSourceInstances';
import type {
  ExternalSessionMaterializeStartInputV1,
  ExternalSessionNativeImportResponseV1,
  ExternalSessionOperationActionErrorCodeV1,
} from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';

import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { readHomeRefusalCode } from '@/api/client/httpStatusError';
import { ensureExternalSessionLink } from '@/api/session/external/linking/ensureExternalSessionLink';
import { resolveCurrentExternalSessionAgentRoutingId } from '@/api/session/external/linking/qualifiedLinkIdentityRegistry';
import { authenticateOwnedExternalSessionRecord, readPersistedLinkedExternalSessionFromRaw } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';
import { isExternalSessionProviderFailureError } from '@/session/external/providerOps';

import { runExternalSessionNativeImportAttempt, type ExternalSessionOperationAccountAdmission } from './operationRecordStore';
import { resolveExternalSessionSourceSurface } from './providerOpsResolution';
import { logExternalSessionsInternalError, mapExternalSessionCorridorFailureToExternalSessionsError } from './responseErrors';

type NativeImportRequest = ExternalSessionMaterializeStartInputV1['request'] & Required<Pick<
  ExternalSessionMaterializeStartInputV1['request'], 'targetAgent'
>>;

export type NativeImportExecutionContext = Readonly<{
  accountAdmission?: ExternalSessionOperationAccountAdmission;
  approvalContext?: ActionExecutorContext & Pick<RpcActionExecutorContext, 'requesterSessionBootstrap' | 'callerInputAuthorization'>;
  signal?: AbortSignal;
  deadlineAtMs?: number;
}>;

function failure(code: ExternalSessionOperationActionErrorCodeV1, message: string) {
  return { ok: false as const, error: { code, message } };
}

export async function executeExternalSessionNativeImport(
  request: NativeImportRequest,
  machineId: string | undefined,
  context?: NativeImportExecutionContext,
): Promise<ExternalSessionNativeImportResponseV1> {
  const account = context?.accountAdmission;
  const accountScope = account?.accountScope;
  if (!machineId || !account || !accountScope) return failure('not_allowed', 'Native Import requires the source Machine and requester Account.');
  const { credentials } = account;
  const { activeServerDir } = accountScope;
  const { sessionId, idempotencyKey, targetAgent } = request;
  const invocation = { signal: context?.signal ?? new AbortController().signal, deadlineAtMs: context?.deadlineAtMs };

  const owned = await authenticateOwnedExternalSessionRecord({ credentials, sessionId, ...invocation });
  if (!owned.ok) return failure('source_unavailable', 'The source Session is unavailable to this Account.');
  const readSource = () => readPersistedLinkedExternalSessionFromRaw({ ...owned, credentials, machineId });

  const accountSettingsSource = account.nativeImportSettings;
  if (!accountSettingsSource) return failure('not_allowed', 'Native Import requires the requester Account’s Agent settings.');
  const sourceScope = { activeServerDir, accountSettingsSource, recordedNativeSource: true as const };

  try {
    return await runExternalSessionNativeImportAttempt({
      accountScope, idempotencyKey, sourceSessionId: sessionId, targetAgent,
      async importSession(beforeVendorWrite) {
        const linked = readSource();
        if (!linked.ok) return failure('source_unavailable', 'The source Link is unavailable on this Machine.');
        const checkout = linked.session.metadata.path;
        if (typeof checkout !== 'string' || !isAbsolute(checkout)) {
          return failure('source_unavailable', 'The source Session has no local checkout.');
        }
        const source = await resolveExternalSessionSourceSurface(linked.session.agentId, linked.session.source, sourceScope);
        if (!source.ok || !source.providerOps.resolveNativeImportSource) {
          return failure('source_unavailable', 'The source Agent cannot supply this saved Session.');
        }
        const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
        try {
          const registry = lease.registry;
          const targetAgentId = await resolveCurrentExternalSessionAgentRoutingId(targetAgent, registry.contributes);
          if (!targetAgentId) return failure('not_allowed', 'The target Agent is unavailable on the source Machine.');
          const agent = registry.contributes.agentDefinitionsById.get(targetAgentId);
          const destination = findExternalSessionNativeImportDestination(
            agent?.richDefinition?.definition.surfaces?.externalSession?.sources ?? [],
            { agent: source.currentAgent.identity, sourceKind: source.source.kind,
              declaration: source.declaration, linkData: linked.session.linkData ?? {} },
          );
          if (!agent || !destination) return failure('not_allowed', 'The target Agent cannot import this Session format.');
          const settings = await readConfiguredExternalSessionSettings({
            agents: [agent], registry, signal: invocation.signal, source: accountSettingsSource,
          });
          const target = materializeExternalSessionSourceInstances({
            declaration: destination, agentSettings: settings.get(targetAgentId), activeServerId: context?.approvalContext?.serverId,
          }).instances.find(instance => instance.origin.kind === 'default' || instance.origin.kind === 'agentSetting');
          if (!target) return failure('not_allowed', 'The target native store is unavailable on the source Machine.');
          await activateAgentRuntimeContributionOnDemand(registry, targetAgentId);
          const importer = registry.agentRuntimesByAgentId.get(targetAgentId)?.importNativeExternalSession;
          if (!importer) return failure('not_allowed', 'The target Agent has no active native importer.');
          const nativeSource = await source.providerOps.resolveNativeImportSource({
            source: source.source, remoteSessionId: linked.session.remoteSessionId, linkData: linked.session.linkData, ...invocation,
          });
          const result = await importer({
            sourceAgent: source.currentAgent.identity, nativeSource, targetSource: { ...target.source, kind: target.sourceKind },
            checkout, beforeWrite: beforeVendorWrite, ...invocation,
          }, context?.approvalContext);
          if (result.ok) return { ok: true, value: { ...result.value, checkout } };
          const vendorCode = result.code;
          if (vendorCode === 'native_import_no_identity') {
            return {
              ...failure(vendorCode, 'The target Agent did not return an ID for the imported Session.'),
              vendorCode,
              ...(result.writeEffect ? { writeEffect: result.writeEffect } : {}),
            };
          }
          if (vendorCode === 'native_import_source_not_detected') {
            return { ...failure(vendorCode, 'The target Agent did not detect the selected source Session.'), vendorCode };
          }
          if (vendorCode === 'unavailable') {
            return { ...failure('not_allowed', 'The target Agent is unavailable on the source Machine.'), vendorCode };
          }
          return { ...failure('read_failed', 'The target Agent could not import the saved Session.'), vendorCode };
        } finally {
          await lease.release().catch(error => logExternalSessionsInternalError('native_import_cleanup', error));
        }
      },
      async ensureLink(imported) {
        try {
          const targetAgentId = await resolveCurrentExternalSessionAgentRoutingId(targetAgent);
          if (!targetAgentId) throw new Error('native_import_link_unavailable');
          const destination = await resolveExternalSessionSourceSurface(targetAgentId, imported.source, sourceScope);
          if (!destination.ok) throw new Error('native_import_link_unavailable');
          const link = await ensureExternalSessionLink({
            credentials, machineId, agentId: targetAgentId, remoteSessionId: imported.remoteSessionId,
            source: destination.source, linkData: imported.linkData, directoryHint: imported.checkout,
            ...invocation,
            newSessionFork: {
              v: 1, parentSessionId: sessionId, parentCutoffSeqInclusive: 0,
              createdAtMs: Date.now(), strategy: EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY,
            },
          }, {
            resolveCurrentAgent: async () => destination.currentAgent,
            resolveExternalSessionProviderOps: async () => destination.providerOps,
            resolveSourceKeyOwner: async () => destination.sourceKeyOwner,
          });
          return { sessionId: link.sessionId, alreadyImported: !link.created };
        } catch (error) {
          const refusal = HomeDomainConfirmedRollbackErrorCodeV1Schema.safeParse(readHomeRefusalCode(error));
          if (refusal.success) {
            throw createActionExecuteFailureError({ ok: false, errorCode: refusal.data, error: refusal.data });
          }
          const corridorFailure = mapExternalSessionCorridorFailureToExternalSessionsError(error);
          if (corridorFailure) throw createActionExecuteFailureError(corridorFailure);
          throw error;
        }
      },
    });
  } catch (error) {
    if (isExternalSessionProviderFailureError(error)) {
      return failure('source_unavailable', 'The saved source Session could not be opened.');
    }
    throw error;
  }
}
