import { installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
    computeExternalActionRequestEnvelopeDigestV1,
    createActionExecutor,
    openExternalActionResponseV2,
    sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { exceptionActions } from '../../../../../packages/plugins/telemetry/src/exceptions/actions.js';
import { startCollectorIssueProjection } from '../../../../../packages/plugins/telemetry/src/exceptions/collectorIssues.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from '../../../../../packages/plugins/telemetry/src/exceptions/issueRecord.js';
import { createCaptureRuntime } from '../../../../../packages/plugins/telemetry/src/runtime.js';
import { captureMigrations } from '../../../../../packages/plugins/telemetry/src/store/capture.js';
import { telemetryPartition } from '../../../../../packages/plugins/telemetry/src/telemetry/assignments.js';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite.js';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const credentials = vi.hoisted(() => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: 'collector-owner' })).toString('base64url')}.signature`, encryption: null }));
// Stored credentials are an OS boundary. The ingress, codec, registry, Action handler and issue writer are real.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => credentials }));
afterEach(() => resetActiveAccountSettingsSnapshotForTests());

it('serves a retained issue to an admitted Environment member from the owner\'s collector', async () => {
    const action = parseQualifiedPluginActionId(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1)!;
    const serverId = 'srv_issues';
    const machineId = 'collector-machine';
    const installationId = 'collector-installation';
    const [environmentId, otherEnvironmentId] = ['shared-environment', 'private-environment'];
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(31));
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(32) };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });

    // The collector owner's issue writer publishes one issue in each Environment.
    const sqlite = createCaptureSqliteFixture();
    onTestFinished(() => { sqlite.close(); });
    for (const migration of captureMigrations) await migration.up(sqlite.db);
    const runtime = await createCaptureRuntime({ database: sqlite.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
    const { collection } = createInMemoryAccountCollection({ definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, pluginId: action.pluginId });
    let published = 0;
    const projection = startCollectorIssueProjection({ account: { collection: () => collection } as never, runtime,
        publicationBatch: () => async () => { published += 1; } });
    onTestFinished(() => { projection.stop(); });
    for (const id of [environmentId, otherEnvironmentId]) {
        const partition = telemetryPartition(id);
        await runtime.store.write([{ kind: 'exception', id: `exception:${id}`, worktree: partition, at: 1000, fingerprint: 'fp-1',
            origin: 'span', serviceName: 'api', serviceVersion: 'build-1', type: 'TypeError', message: `checkout failed in ${id}`,
            topFrame: 'total (/srv/app/cart.js)', traceId: 'trace', spanId: 'span',
            detail: { exception: { timeUnixNano: '0', type: 'TypeError', stacktrace: 'TypeError: checkout failed' } } }]);
        projection.observe({ partition, environmentId: id }, ['fp-1']);
    }
    await vi.waitFor(() => expect(published).toBe(2));
    const { rows } = await collection.query({ index: 'by-environment', order: 'asc' });
    const issueIn = (id: string) => rows.find(row => row.value.environmentId === id)!.rowId;

    const plugin = definePlugin({ id: action.pluginId, version: '0.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: { [action.localId]: exceptionActions[action.localId as keyof typeof exceptionActions] } });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: plugin.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        async resolveContributes(happyHomeDir) { return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })); },
        runtimeOptions: { resolveCurrentMachineId: () => machineId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }) } });
    onTestFinished(() => fixture.dispose());
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        invokeContributedAction: createCommittedContributedActionInvoker({
            acquireRuntimeRegistryLease: async () => ({ registry: fixture.registry, source: 'ephemeral',
                durableRevision: -1, release: async () => {} }) }) });

    const ownerCredentials = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(22) } };
    const execute = async (accountId: string, selection: object, sealedInstead?: { action: typeof action; input: object }, proveAccount = false) => {
        const signedInput = { action, input: { serverId, environmentId, ...selection } };
        const input = sealedInstead ?? signedInput;
        const deploymentReadAdmission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, signedInput);
        const target = { kind: 'machine' as const, machineId };
        const binding = { serverIdentityId: serverId, accountId, authentication: { kind: 'terminal' as const, tokenEpoch: 0 },
            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: `${accountId}-${JSON.stringify(selection).length}`, target };
        const envelope = { ...sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            binding, input, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes }),
            deploymentReadAdmission, telemetryCollectorCodec: true as const };
        // Home signs only the member's Environment facts. It sends no requester credentials or Saved Secret custody.
        const authorization = sealManagedControllerActionCodecV1({ material, ...installationRecipientFixture(installation, installationId),
            randomBytes: nacl.randomBytes,
            ...(proveAccount ? { accountProofKeys: resolveAccountProofKeys(ownerCredentials) } : {}),
            invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'account_automation' },
            collectorKeyPins: [{ environmentId, collector: { machineId,
                installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installation.publicKey) } }],
            authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-signed-home-proof', binding: {
                ...binding, custodianAccountId: 'collector-owner', machineId, installationId, accountEncryptionMode: 'e2ee',
                telemetryCollectorCodec: true, contributedActionId: TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1,
                deploymentReadAdmission,
                deploymentTelemetryRead: [{ environmentId, revision: 7, capabilities: { exceptions: true } }],
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }) });
        const result = await executeExternalAction({ actionId: binding.actionId, envelope, executionAuthorization: authorization,
            principal: { accountId, authentication: binding.authentication, authority: 'account_automation' },
            currentMachineId: machineId, currentAccountId: 'collector-owner', currentInstallationId: installationId, currentServerId: serverId,
            readInstalledAccountKeys: async () => ownerCredentials,
            surface: 'cli', signal: new AbortController().signal, externalActionMachineRequestPrivateKey: installation.secretKey,
            verifyExecutionAuthorization: async () => true, resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
            prepareRequesterAccountContext: ({ authorization }) => prepareRequesterAccountActionContext({ authorization,
                purpose: { kind: 'external_action' }, machineId, installationId, installationPrivateKey: installation.secretKey,
                serverId, serverIdentityId: serverId, serverHttpBaseUrl: 'http://127.0.0.1:1', ownCredentials: credentials,
                isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
                createExecutor: () => executor }) });
        return { result, open: (response: Parameters<typeof openExternalActionResponseV2>[0]['envelope']) =>
            openExternalActionResponseV2({ envelope: response, binding, material, request: envelope }) };
    };
    const read = async (accountId: string, selection: object, proveAccount = false) => {
        const { result, open } = await execute(accountId, selection, undefined, proveAccount);
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response' });
        if (result.kind !== 'response') throw new Error('Expected the collector response');
        return open(result.response);
    };

    const selection = { selection: 'exact', issueId: issueIn(environmentId) };
    expect(await read('collector-owner', selection)).toMatchObject({
        ok: false, errorCode: 'account_key_proof_required', effectAttempted: false,
    });
    expect(await read('collector-owner', selection, true)).toMatchObject({
        ok: true, result: { kind: 'present', item: { id: issueIn(environmentId), environmentId } },
    });

    const exact = await read('environment-member', selection);
    expect(exact, JSON.stringify(exact)).toMatchObject({ ok: true,
        result: { kind: 'present', item: { id: issueIn(environmentId), environmentId } } });
    expect(await read('environment-member', { selection: 'page', limit: 10 })).toMatchObject({ ok: true,
        result: { kind: 'page', items: [{ id: issueIn(environmentId), environmentId }] } });
    // Admission to one Environment never reaches an issue the same collector retains for another.
    expect(await read('environment-member', { selection: 'exact', issueId: issueIn(otherEnvironmentId) }))
        .toMatchObject({ ok: true, result: { kind: 'absent' } });
    // The owner's share record isn't asked for this read, so the sealed input has to be the read Home signed.
    expect((await execute('environment-member', { selection: 'page', limit: 10 }, {
        action: parseQualifiedPluginActionId(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1)!,
        input: { source: { kind: 'environment', serverId, environmentId } },
    })).result).toMatchObject({ kind: 'invalid_request' });
});
