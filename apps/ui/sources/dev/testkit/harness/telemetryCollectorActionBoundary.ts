import { installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import tweetnacl from 'tweetnacl';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionRequestV2, prepareExternalActionResponseV2,
  projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DatabaseCaptureCostsReadInputV1Schema, TelemetryMetricsReadInputV1Schema, type DatabaseCaptureCostsReadInputV1,
  type DatabaseCaptureCostsReadResultV1, type TelemetryMetricsReadResultV1 } from '@happier-dev/database-protocol';
import { TELEMETRY_COSTS_READ_ACTION_ID_V1, TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1,
  TELEMETRY_METRICS_READ_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, EnvironmentSavedHealthReadInputV1Schema,
  type EnvironmentSavedHealthReadInputV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import {
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
} from '../fixtures/machineFixtures';
import type { ServedHomeRequest } from './actionHomesHttpHarness';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';

/**
 * An Environment's telemetry collector Machine at its Home HTTP boundary, for `serveActionHomes` routes: the Machine
 * rows, the Home's execution authorization and the forwarded telemetry read. Account capture, requester
 * provenance, envelope digests and the Action front door stay real. With `readSavedHealth` the Machine is a saved
 * check's watcher instead, read by another member through the same signed codec.
 */
export function createTelemetryCollectorActionBoundary(
  params: Readonly<{
    machineId: string;
    accountId: string;
    custodianAccountId?: string;
    serverIdentityId: string;
  }> & (Readonly<{
    readCosts(
      input: DatabaseCaptureCostsReadInputV1,
    ): DatabaseCaptureCostsReadResultV1;
  }> | Readonly<{
    readMetrics(input: ReturnType<typeof TelemetryMetricsReadInputV1Schema.parse>): TelemetryMetricsReadResultV1;
  }> | Readonly<{
    readOccurrences(input: unknown): PluginJsonValueV2;
  }> | Readonly<{
    /** Answers what the watcher retains, or the code it refuses with. */
    readSavedHealth(input: EnvironmentSavedHealthReadInputV1): Readonly<{ items: readonly unknown[] }> | Readonly<{ errorCode: string }>;
  }>),
) {
  const installation = tweetnacl.sign.keyPair.fromSeed(
    new Uint8Array(32).fill(7),
  );
  const machine = {
    ...createPlainMachineRowFixture({
      id: params.machineId,
      accountId: params.custodianAccountId ?? params.accountId,
    }),
    active: true,
    installationId: `${params.machineId}-installation`,
    installationPublicKey: encodeBase64(installation.publicKey, "base64url"),
  };
  const actionId = 'readOccurrences' in params ? TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1
    : 'readMetrics' in params ? TELEMETRY_METRICS_READ_ACTION_ID_V1 : TELEMETRY_COSTS_READ_ACTION_ID_V1;
  const savedHealth = 'readSavedHealth' in params;
  const { pluginId, localId } = savedHealth ? ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1
    : { pluginId: 'happier.telemetry', localId: databaseActionLocalIdV1(actionId) };
  const reads: DatabaseCaptureCostsReadInputV1[] = [];
  // The collector's daemon projects the costs read as an ordinary daemon plugin Action (as the picker boundary does).
  const executionOrigin = { serverIdentityId: params.serverIdentityId, materializationRef: {
    pluginId, machineId: params.machineId, materializationId: 'collector-current' } };
  const projected = PluginProjectedActionV2Schema.parse({ id: localId, pluginId, title: 'Read selected Environment observations',
    scopes: ['global'], surfaces: ['ui', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe', readOnly: true,
    occurrenceId: `${pluginId}:${localId}`, available: true, executionOrigin });
  const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
    v: 2, generation: 1, installedPackagesById: {}, agentsById: {},
    actionsById: { [`${pluginId}/${localId}`]: projected }, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
  } });
  return {
    machine,
    /** Every costs read the collector answered, as it received it. */
    reads,
    /**
     * The Account's committed AppShell plugin projection names the collector's telemetry costs read, as the app shell
     * publishes it once the Machine's plugins are current. Returns the withdrawal.
     */
    publishCommittedProjection(serverId: string): () => void {
      const union = unionPluginUiProjections([{ machineId: params.machineId, serverId, serverIdentityId: params.serverIdentityId,
        selectableExecutionOrigins: [executionOrigin], phase: 'current', interactionEnabled: true,
        projection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: { [`${pluginId}/${localId}`]: projected } } }],
      new Map([[pluginId, executionOrigin]]));
      return publishCommittedAppShellPluginUiProjection(() => union.pluginUiProjection);
    },
    /** The collector daemon's own RPC answers (`machineRpcWithServerScope` boundary): its plugin projection and schemas. */
    async answerDaemonRpc(request: Readonly<{ method: string }>): Promise<unknown> {
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return projection;
      if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
      throw new Error(`Unanswered collector RPC: ${request.method}`);
    },
    handle(
      request: Pick<ServedHomeRequest, 'path' | 'body'>,
    ): Response | undefined {
      if (request.path === '/v1/machines') return Response.json([machine]);
      if (request.path === `/v1/machines/${params.machineId}`)
        return Response.json({ machine });
      if (request.path === '/v1/machines/read-batch')
        return createMachineReadBatchResponseFixture(request.body, (id) =>
          id === params.machineId ? machine : null,
        );
      const mint = request.path === '/v1/actions/action.invoke/execution-authorization';
      if (!mint && request.path !== '/v1/actions/action.invoke') return undefined;
      const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
      if (envelope.v !== 2 || !envelope.telemetryCollectorCodec) return undefined;
      const { target, deploymentReadAdmission: admission } = envelope;
      if (target?.kind !== 'machine' || target.machineId !== params.machineId || !admission || !('action' in admission)
        || !((savedHealth ? 'savedHealthWatcher' : 'telemetryCollector') in admission)) return undefined;
      if (mint) {
        return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
          v: 1,
          token: 'fixture-telemetry-authorization',
          installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId),
          binding: {
            serverIdentityId: params.serverIdentityId,
            accountId: params.accountId,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: 'action.invoke',
            contributedActionId: formatQualifiedPluginActionId(admission.action),
            requestId: envelope.requestId,
            target,
            machineId: params.machineId,
            installationId: machine.installationId,
            custodianAccountId: params.custodianAccountId ?? params.accountId,
            accountEncryptionMode: 'plain',
            machineRuntimeDemand: envelope.machineRuntimeDemand,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            telemetryCollectorCodec: true,
            deploymentReadAdmission: admission,
            ...('telemetryCollector' in admission ? {
              deploymentTelemetryRead: admission.telemetryCollector.environmentIds.map(environmentId => ({
                environmentId, revision: 1, capabilities: 'readOccurrences' in params ? { exceptions: true }
                  : 'readMetrics' in params ? { metrics: true } : { appLlmCost: true },
              })),
            } : {}),
          },
        }));
      }
      if (!executionAuthorization) throw new Error('Expected a collector execution authorization');
      const material = openManagedControllerActionCodecV1({ authorization: executionAuthorization,
        machineId: params.machineId, installationId: machine.installationId,
        serverIdentityId: params.serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) });
      if (!material) throw new Error('Could not open the collector execution codec');
      const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
      const opened = openExternalActionRequestV2({ binding, envelope, material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
      const invoked = ActionInvokeInputSchema.parse(opened?.input);
      if (invoked.action.pluginId !== pluginId || invoked.action.localId !== localId) return undefined;
      let result: unknown;
      if ('readSavedHealth' in params) {
        result = params.readSavedHealth(EnvironmentSavedHealthReadInputV1Schema.parse(invoked.input));
      } else if ('readOccurrences' in params) {
        result = params.readOccurrences(invoked.input);
      } else if ('readMetrics' in params) {
        result = params.readMetrics(TelemetryMetricsReadInputV1Schema.parse(invoked.input));
      } else {
        const input = DatabaseCaptureCostsReadInputV1Schema.parse(invoked.input);
        reads.push(input);
        result = params.readCosts(input);
      }
      return Response.json(prepareExternalActionResponseV2({ binding, request: envelope, material,
        executedMachineId: params.machineId, randomBytes: getRandomBytes,
        execution: result && typeof result === 'object' && 'errorCode' in result && typeof result.errorCode === 'string'
          ? { ok: false, errorCode: result.errorCode, error: result.errorCode } : { ok: true, result } }).response);
    },
  };
}
