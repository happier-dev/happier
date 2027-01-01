import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { machineSecretGrantTestIssuer } from '@/deployments/secrets/machineSecretGrant.testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import axios from 'axios';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { EnvironmentSecretLaunchAdmissionInputV1Schema, EnvironmentSecretLaunchAdmissionResultV1Schema, computeEnvironmentSecretLaunchAdmissionDigestV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_STATS_ENABLE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { readDeploymentDatabaseSizesV1 } from '@happier-dev/deployments';
import { DatabaseStatsEnableInputV1Schema, type DatabaseWriteStatementInputV1 } from '@happier-dev/plugin-sdk/database';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as workbenchPlugin from '@happier-dev/plugins-database-workbench';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
} from '@happier-dev/protocol/actions';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createScmBackendRegistry } from '@/scm/registry';
import { sealMachineSecretGrant } from '../../secrets/machineSecretGrant';
import { createDeploymentDatabasesServiceForHost } from '../createDeploymentDatabasesServiceForHost';
import { createDeploymentDataSizeActionForHost } from '../../actions/dataSize';
import { DEPLOYMENT_DATA_SIZE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentSourceMaterializationPort } from './exactCommitRelease';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import * as postgresqlConnection from '@happier-dev/databases/connection/postgresql';
import * as mysqlConnection from '@happier-dev/databases/connection/mysql';
import { withDatabaseConnectionUrlOptions } from '@happier-dev/databases/connection';
import { createNativePostgresqlFixture, nativePostgresqlAvailable } from './nativePostgresql.testkit';
import { createNativeDatabaseContainerFixture, nativeMysqlImage, nativePostgresqlImage } from './nativeDatabaseContainer.testkit';

afterEach(() => vi.restoreAllMocks());

for (const shape of ['acquisition-refusals', 'held-read', 'postgresql', 'postgresql-private', 'mysql', 'postgresql-login', 'mysql-login', 'stats-preloaded', 'stats-unloaded'] as const) {
const engine = shape.startsWith('mysql') ? 'mysql' : 'postgresql';
const parseLogin = shape.endsWith('-login');
const acquisitionRefusals = shape === 'acquisition-refusals';
const heldRead = shape === 'held-read';
const statsSetup = shape === 'stats-preloaded' || shape === 'stats-unloaded';
const localPostgres = shape === 'postgresql' || statsSetup || heldRead;
it.skipIf(localPostgres ? !nativePostgresqlAvailable : shape === 'mysql' ? !nativeMysqlImage : shape === 'postgresql-private' && !nativePostgresqlImage)(
    acquisitionRefusals ? 'recovers the selected cold database service before enforcing native container custody'
        : statsSetup ? `admits only fixed PostgreSQL statistics setup with Machine Manage (${shape})`
        : parseLogin ? `preserves opaque credentials in ${engine} connection parsing`
        : heldRead ? 'commits a bounded writer while an idle Statements reader stays open'
        : `opens the exact native ${shape} deployment through installed custody and excludes competing effects during operations`, async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-native-database-', env: {
        HAPPIER_SERVER_URL: 'https://home.test', HAPPIER_WEBAPP_URL: 'https://home.test',
    } }, async ({ homeDir }) => {
        await writeDaemonSettingsFixture(homeDir, { activeServerId: 'home', servers: { home: {
            id: 'home', name: 'Home', serverUrl: 'https://home.test', webappUrl: 'https://home.test',
            createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_native_database', revision: 1,
                canonicalServerUrl: 'https://home.test', endpoints: [{ kind: 'https', url: 'https://home.test' }] },
        } } });
        const pg = localPostgres ? await createNativePostgresqlFixture(join(homeDir, 'postgres'), statsSetup ? shape === 'stats-preloaded' : undefined) : null;
        const container = localPostgres || acquisitionRefusals || parseLogin ? null : await createNativeDatabaseContainerFixture(engine,
            engine === 'mysql' ? nativeMysqlImage! : nativePostgresqlImage!);
        const database = pg ? 'postgres' : 'native_fixture';
        try {
            // The signed stats request and mounted deployment use a fixture identity without a daemon identity record.
            const installation = await readOrCreateInstallationIdentity(statsSetup ? join(homeDir, 'stats-fixture-identity.json') : undefined);
            const accountId = 'custody-account';
            const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
            const detail = createDeploymentEnvironmentDetailV1();
            detail.environment.id = `native-${shape}`;
            detail.environment.serverId = 'home';
            for (const row of detail.targetLinks) row.targetLink.environmentId = detail.environment.id;
            detail.environment.controllerMachineId = 'other-controller';
            const link = detail.targetLinks[0]!.targetLink;
            detail.environment.runtimeTargetLinkId = link.id;
            link.members = [{ machineId: 'machine-a', installationId: installation.installationId, state: 'active' }];
            const use = { purpose: 'dataRole' as const, service: 'database', role: 'readOnlyPassword' as const,
                source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('native-role'), resourceRevision: 1 } };
            const variable = { purpose: 'variable' as const, phase: 'runtime' as const, name: 'DB_NAME', source: { kind: 'value' as const, value: database } };
            detail.content.bindings = [variable, use];
            detail.content.template = { templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version', version: '1' } },
                definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, services: ['database'],
                data: [{ engine: engine === 'postgresql' ? 'postgres' : 'mysql', service: 'database', version: engine === 'mysql' ? '8.4' : '17', variables: { database: 'DB_NAME' }, port: statsSetup && pg ? pg.port : engine === 'mysql' ? 3306 : 5432 }] };
            const target = { kind: 'deployment_service' as const, environment: { serverId: 'home', projectSourceId: detail.environment.projectSourceId,
                environmentId: detail.environment.id }, targetLinkId: link.id, deploymentId: `deployment-${shape}`, serviceId: 'database', database };
            link.activeDeploymentId = target.deploymentId;
            if (pg) await pg.execute("CREATE ROLE happier_ro LOGIN PASSWORD 'private-native-password'; GRANT pg_read_all_data TO happier_ro; CREATE TABLE native_items(id bigint PRIMARY KEY, note text); INSERT INTO native_items VALUES(1,NULL)");
            if (container) await container.execute(engine === 'postgresql'
                ? "CREATE ROLE happier_ro LOGIN PASSWORD 'private-native-password'; GRANT pg_read_all_data TO happier_ro; CREATE TABLE native_items(id bigint PRIMARY KEY, note text); INSERT INTO native_items VALUES(1,NULL)"
                : "CREATE USER 'happier_ro'@'127.0.0.1' IDENTIFIED BY 'private-native-password'; GRANT SELECT, SHOW VIEW ON native_fixture.* TO 'happier_ro'@'127.0.0.1'; CREATE TABLE native_fixture.native_items(id BIGINT PRIMARY KEY,note TEXT); INSERT INTO native_fixture.native_items VALUES(1,NULL)");
            const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
            const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
            try {
                const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                    serverId: 'home', environmentId: detail.environment.id });
                const document = `services: {database: {image: "${engine === 'postgresql' ? 'postgres:17' : 'mysql:8.4'}"}}`;
                const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
                    return { environmentId: detail.environment.id, environmentInstanceId: identity.environmentInstanceId,
                        deploymentId: target.deploymentId, machineId: 'machine-a', installationId: installation.installationId,
                        deploymentRoot: join(homeDir, 'deployments'), artifactDirectory: join(homeDir, 'artifacts'),
                        definition: { kind: 'stored' as const, contentRevision: 1, document,
                            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['database'] },
                        async assertCurrent() {} };
                } });
                const release = await materializer.materialize({ environmentId: detail.environment.id, deploymentId: target.deploymentId });
                await release.commit();
                const keys = [{ kind: 'composeProject' as const, dockerEndpoint: 'fixture-pg-engine', projectName: 'native-database' }];
                let observedComposeProject = 'native-database';
                const mountService = () => fixture.registry.projectManagedServices.superviseProject({ kind: 'environment', serverId: identity.homeServerIdentityId,
                    machineId: 'machine-a', environmentId: detail.environment.id, environmentInstanceId: identity.environmentInstanceId,
                    deploymentId: target.deploymentId, release, composeService: 'database', serviceId: `${identity.environmentInstanceId}/database`,
                    specIdentity: 'native-database', isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys },
                    processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                        async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                        async stop() { return { status: 'stopped' }; },
                        nativeContainers: () => [{ id: container?.name ?? 'native-pg', service: 'database', composeProject: observedComposeProject }],
                        runtimeFacts: () => ({ freshness: 'current', observedAt: 1, configuration: { name: 'database', replicas: 1,
                            resources: { cpus: null, memory: null }, restartPolicy: null, healthcheck: 'absent', mounts: [],
                            ports: pg ? [{ target: 5432, published: pg.port, bindAddress: '127.0.0.1', protocol: 'tcp' }] : [] } }),
                        async nativeDocker() { return { engineId: 'fixture-pg-engine', async run(args, _signal, stdin) {
                            if (statsSetup && pg && args[0] === 'exec' && stdin) {
                                expect(args).toEqual(['exec', '-i', 'native-pg', 'sh', '-s']);
                                return pg.runContainerShell(stdin);
                            }
                            expect(args).toEqual(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}']);
                            return { exitCode: 0, stdout: JSON.stringify('unix:///var/run/docker.sock') };
                        }, ...(container ? { openStream: container.openStream } : parseLogin ? { async openStream(): Promise<never> {
                            throw new Error('Unexpected dial in login parsing test');
                        } } : {}) }; },
                    } } } });
                if (!acquisitionRefusals) await mountService();
                const receipt = createDeploymentReceiptDetailV1();
                receipt.deployment.id = target.deploymentId;
                receipt.deployment.environmentId = detail.environment.id;
                receipt.content.ownServer = { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
                    environmentId: detail.environment.id, environmentRevision: 1, targetLinkId: link.id, targetLinkRevision: 1,
                    sourceIntent: receipt.content.sourceIntent, manifestFingerprint: release.manifestFingerprint, configInputDigests: [],
                    physicalProjectName: 'native-database', toolVersion: '2.40.1', services: ['database'], profiles: [], bindings: [variable], images: [],
                    members: [{ machineId: 'machine-a', installationId: installation.installationId }] }) };
                const publicKey = Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url');
                // Production opens with the installed identity's own X-Wing seed; seal to that recipient.
                const installationXWingPublicKey = Buffer.from(await readInstallationXWingPublicKey(installation,
                    statsSetup ? join(homeDir, 'stats-fixture-identity.json') : undefined), 'base64url');
                const issueReadGrant = (value: string) => sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'secret', environmentId: detail.environment.id,
                    machineId: 'machine-a', installationId: installation.installationId, resourceId: 'native-role', resourceRevision: 1 },
                    installationXWingPublicKey, content: { kind: 'secret', value } });
                let grant = await issueReadGrant('private-native-password');
                const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
                if (!action) throw new Error('Expected the canonical database Action identity');
                const statement = {
                    sql: engine === 'postgresql' ? "SELECT note AS duplicate, ''::text AS duplicate, 9223372036854775807::bigint AS exact FROM native_items WHERE id=$1"
                        : "SELECT note AS duplicate, '' AS duplicate, CAST(9223372036854775807 AS SIGNED) AS exact FROM native_items WHERE id=?",
                    parameters: [{ type: 'integer' as const, value: '1' }],
                };
                const actionInput = { action, input: { operation: 'statement.run', target, mode: 'read', statement } };
                const machineTarget = { kind: 'machine' as const, machineId: 'machine-a' };
                const envelope = { v: 1 as const, requestId: 'native-real-pg', target: machineTarget, input: actionInput };
                const requesterBinding = {
                    accountId, authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home',
                    actionId: ACTION_INVOKE_ACTION_ID_V1, target: machineTarget, machineId: 'machine-a',
                    installationId: installation.installationId, custodianAccountId: accountId, accountEncryptionMode: 'plain',
                };
                const databaseAccess = { agentLevel: 'read', policyEnvironmentId: detail.environment.id, policyRevision: detail.environment.revision };
                const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'native-query-root', binding: {
                    ...requesterBinding,
                    requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, actionInput),
                    deploymentDatabaseAccess: { ...databaseAccess, summary: { canRead: true, canWrite: false, reason: 'database_editing_off' } },
                } });
                const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
                    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test', target: machineTarget,
                    installationId: installation.installationId, privateKey: Buffer.from(installation.privateKey, 'base64url'), rootAdmitted: true });
                if (!authorization) throw new Error('Expected signed native database HTTP custody');
                const sizeInput = { serverId: 'home', environmentId: detail.environment.id,
                    expectedRevision: detail.environment.revision, targetLinkId: link.id, deploymentId: target.deploymentId,
                    machineId: 'machine-a', installationId: installation.installationId, service: 'database' };
                const sizeEnvelope = { ...envelope, requestId: 'native-size', input: sizeInput };
                const sizeRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, token: 'native-size-root',
                    binding: { ...requesterBinding, actionId: DEPLOYMENT_DATA_SIZE_ACTION_ID_V1, requestId: sizeEnvelope.requestId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(sizeEnvelope),
                        deploymentReadAdmission: projectDeploymentReadAdmissionV1(DEPLOYMENT_DATA_SIZE_ACTION_ID_V1, sizeInput) } });
                const sizeAuthorization = await projectExternalActionRequesterHttpAuthorization({ authorization: sizeRoot,
                    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test', target: machineTarget,
                    installationId: installation.installationId, privateKey: Buffer.from(installation.privateKey, 'base64url'), rootAdmitted: true });
                if (!sizeAuthorization) throw new Error('Expected signed deployment size custody');
                let activeRoot = sizeRoot;
                let secretReads = 0;
                const nativeReservationsDuringHomeReads: number[] = [];
                vi.spyOn(axios, 'request').mockImplementation(async request => {
                    expect(new URL(request.url!).pathname).toBe(`/v1/deployments/environments/${detail.environment.id}/secret-launch-admission`);
                    const { proof, ...body } = EnvironmentSecretLaunchAdmissionInputV1Schema.parse(request.data);
                    expect(body.materialization).toEqual({ kind: 'dataRole', expectedRevision: 1, deploymentId: target.deploymentId, service: 'database' });
                    expect(request.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(activeRoot.binding.actionId);
                    expect(verifyExternalActionMachineRequestV1({ authorizationToken: activeRoot.token,
                        effectActionId: activeRoot.binding.actionId, target: machineTarget, installationId: installation.installationId,
                        requestId: activeRoot.binding.requestId, method: 'POST', path: new URL(request.url!).pathname, body: request.data,
                        signature: String(request.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? ''), publicKey })).toBe(true);
                    expect(verifyMachineInstallationProof({ proof, publicKey, payload: { version: 1, machineId: 'machine-a',
                        installationId: installation.installationId, accountId,
                        deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) } } })).toBe(true);
                    secretReads++;
                    if (heldRead) nativeReservationsDuringHomeReads.push(machineNativeEffectAdmission.readObservedDockerEngineIds().length);
                    return { status: 200, data: EnvironmentSecretLaunchAdmissionResultV1Schema.parse({ ok: true, grants: [grant] }) };
                });
                const actionCancellation = new AbortController();
                const signal = actionCancellation.signal;
                // D26: finite deployment reads use the shared engine without loading
                // the optional workbench. The admitted runtime above has no plugins.
                if (!acquisitionRefusals && !statsSetup && !parseLogin) {
                    const internalSize = await createDeploymentDataSizeActionForHost({ serverId: 'home', machineId: 'machine-a',
                        credentials, serverHttpBaseUrl: 'https://home.test', async assertCurrent() {},
                        async readEnvironment() { return detail; }, async readReceipt() { return receipt; } })(sizeInput,
                        { authority: 'present_user', runtimeAccountId: accountId, signal, actionRequestId: sizeEnvelope.requestId,
                            externalActionExecutionAuthorization: sizeAuthorization, externalActionTarget: machineTarget,
                            originalActionEnvelope: sizeEnvelope });
                    expect(internalSize).toMatchObject({ ok: true, size: { service: 'database', size: {
                        status: 'available', measurement: engine === 'postgresql' ? 'database_bytes' : 'table_bytes_estimate' },
                        growth: { status: 'unavailable', reason: 'previous_sample_required' },
                    } });
                    expect(await machineNativeEffectAdmission.run({ operation: { operationId: 'after-internal-size', kind: 'deploy' }, keys }, async () => true)).toBe(true);
                }
                activeRoot = root;
                secretReads = 0;
                const recoveryRequests: unknown[] = [];
                const recovery = {
                    async ensureEnvironmentServices(scope: unknown) {
                        recoveryRequests.push(scope);
                        await mountService();
                    },
                };
                let deploymentAuthorityChecks = 0;
                const createService = (signal: AbortSignal, recover = false, correlationId = 'native-real-pg', invocation = { action, id: DATABASE_STATEMENT_RUN_ACTION_ID_V1 as string, authorization, envelope }) => createDeploymentDatabasesServiceForHost({
                    ...(recover ? recovery : {}), seed: { plugin: { id: invocation.action.pluginId, version: '0.0.0' },
                    contribution: { id: invocation.action.localId, qualifiedId: invocation.id }, occurrenceId: 'native',
                    correlationId, surface: 'cli', signal, approvalContext: { authority: 'present_user', signal,
                        externalActionExecutionAuthorization: invocation.authorization, externalActionTarget: machineTarget,
                        originalActionEnvelope: invocation.envelope }, isOccurrenceCurrent: () => true },
                    contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [], createServices: owners.createServices,
                    resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy, readHost: async () => ({ serverId: 'home', machineId: 'machine-a',
                        installationId: installation.installationId, credentialOwnerAccountId: accountId, credentials, serverHttpBaseUrl: 'https://home.test',
                        async assertCurrent() { deploymentAuthorityChecks++; },
                        async readEnvironment() { deploymentAuthorityChecks++; return detail; },
                        async readReceipt() { return receipt; } }) });
                const createWriter = async (requestId: string, signal: AbortSignal, write: DatabaseWriteStatementInputV1) => {
                    const writeEnvelope = { ...envelope, requestId, input: { action, input: write } };
                    const writeRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, token: 'native-write-root',
                        binding: { ...root.binding, requestId,
                            deploymentDatabaseAccess: { ...databaseAccess, summary: { canRead: true, canWrite: true } },
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(writeEnvelope),
                            deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, writeEnvelope.input) } });
                    const writeAuthorization = await projectExternalActionRequesterHttpAuthorization({ authorization: writeRoot,
                        serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test', target: machineTarget,
                        installationId: installation.installationId, privateKey: Buffer.from(installation.privateKey, 'base64url'), rootAdmitted: true });
                    if (!writeAuthorization) throw new Error('Expected signed native database writer custody');
                    return { writeRoot, service: createService(signal, false, requestId, {
                        action, id: DATABASE_STATEMENT_RUN_ACTION_ID_V1, authorization: writeAuthorization, envelope: writeEnvelope,
                    }) };
                };
                if (statsSetup && pg) {
                    const setupAction = parseQualifiedPluginActionId(DATABASE_STATS_ENABLE_ACTION_ID_V1)!;
                    const setup = { operation: 'stats.enable' as const, target };
                    const setupEnvelope = { ...envelope, requestId: 'native-statistics-enable', input: { action: setupAction, input: setup } };
                    const forRole = async (role: 'use' | 'manage') => {
                        const summary = role === 'manage' ? { canRead: true, canWrite: true }
                            : { canRead: true, canWrite: false, reason: 'database_statistics_manage_required' };
                        const setupRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: {
                            ...root.binding, accountId: role === 'use' ? 'machine-grantee' : accountId, admittedMachineRole: role,
                            deploymentDatabaseAccess: { ...databaseAccess, nativeStatisticsSetup: true, summary }, requestId: setupEnvelope.requestId,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(setupEnvelope),
                            deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, setupEnvelope.input),
                        } });
                        const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: setupRoot,
                            serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test', target: machineTarget,
                            installationId: installation.installationId, privateKey: Buffer.from(installation.privateKey, 'base64url'), rootAdmitted: true });
                        if (!projected) throw new Error('Expected signed PostgreSQL setup custody');
                        return createService(signal, false, setupEnvelope.requestId, { action: setupAction, id: DATABASE_STATS_ENABLE_ACTION_ID_V1,
                            authorization: projected, envelope: setupEnvelope });
                    };
                    const executeSetup = async (owner: ReturnType<typeof createService>) => {
                        const opened = await owner.resolve(setup, 'write');
                        try { return await opened.connection.execute(setup); }
                        finally { await opened.connection.close(); }
                    };
                    const grantee = await forRole('use');
                    await expect.soft(executeSetup(grantee)).rejects.toMatchObject({ code: 'database_statistics_manage_required' });
                    const enableEffects = async () => (await pg.execute('SELECT count(*) FROM native_setup_effects')).stdout.trim();
                    await pg.execute(`CREATE TABLE native_setup_effects(tag text);
                        CREATE FUNCTION count_statistics_setup() RETURNS event_trigger LANGUAGE plpgsql AS $$
                        BEGIN INSERT INTO public.native_setup_effects VALUES (tg_tag); END $$;
                        CREATE EVENT TRIGGER count_statistics_setup ON ddl_command_end WHEN TAG IN ('CREATE EXTENSION')
                        EXECUTE FUNCTION count_statistics_setup();`);
                    const manager = await forRole('manage');
                    const expectExtension = async (count: number) => {
                        const actual = await pg.execute("SELECT count(*) FROM pg_extension WHERE extname = 'pg_stat_statements'");
                        expect.soft(actual.stdout).toMatch(new RegExp(`^ +${count}$`, 'mu'));
                        expect.soft(await enableEffects()).toMatch(new RegExp(`^ +${count}$`, 'mu'));
                    };
                    const statsAction = await createPluginTestkit({
                        manifest: workbenchPlugin.manifest, module: workbenchPlugin,
                        services: { deploymentDatabases: manager, logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} } },
                    });
                    try {
                        await expectExtension(0);
                        const wanted = { ok: true, operation: 'stats.enable', status: shape === 'stats-preloaded' ? 'enabled' : 'restart_required' };
                        const count = shape === 'stats-preloaded' ? 1 : 0;
                        const authorityChecksBefore = deploymentAuthorityChecks;
                        await expect.soft(statsAction.invokeAction(setupAction.localId, setup)).resolves.toEqual(wanted);
                        expect.soft(deploymentAuthorityChecks - authorityChecksBefore).toBe(1);
                        await expectExtension(count);
                        await expect.soft(statsAction.invokeAction(setupAction.localId, setup)).resolves.toEqual(wanted);
                        await expectExtension(count);
                    } finally { await statsAction.dispose(); }
                    if (shape === 'stats-preloaded') {
                        await pg.execute('SET ROLE happier_ro; SELECT count(*) FROM information_schema.pg_stat_statements');
                    }

                    const ddl = 'DROP TABLE native_items';
                    expect(DatabaseStatsEnableInputV1Schema.safeParse({ ...setup, sql: ddl }).success).toBe(false);
                    const setupConnection = await manager.resolve(setup, 'write').catch(() => null);
                    expect.soft(setupConnection).not.toBeNull();
                    if (setupConnection) {
                        try {
                            expect(await setupConnection.connection.execute({ operation: 'statement.run', target,
                                mode: 'write', executionMode: 'transaction', statements: [{ sql: ddl, parameters: [] }] }))
                                .toMatchObject({ ok: false, code: 'database_statistics_setup_operand_mismatch' });
                            expect(await setupConnection.connection.execute({ ...setup, sql: ddl } as typeof setup))
                                .toMatchObject({ ok: false, code: 'database_statistics_setup_operand_mismatch' });
                        } finally { await setupConnection.connection.close(); }
                    }
                    expect((await pg.execute("SELECT to_regclass('native_items') IS NOT NULL")).stdout).toMatch(/^ +t$/mu);
                    expect(secretReads).toBe(0);
                    return;
                }
                const service = createService(signal);
                if (parseLogin) {
                    const loadDriver = createRequire(new URL('../../../../../../packages/databases/package.json', import.meta.url));
                    const reachedDriver = new Error('Checked driver connection parsing');
                    let loginMatches = false;
                    let expectedLogin = '';
                    const checkLogin = (readLogin: () => unknown): never => {
                        try { loginMatches = readLogin() === expectedLogin; }
                        catch { loginMatches = false; }
                        throw reachedDriver;
                    };
                    if (engine === 'postgresql') {
                        const { Client } = loadDriver('pg') as { Client: new (options: { connectionString: string }) => { password: unknown } };
                        vi.spyOn(postgresqlConnection, 'openPostgresqlConnection').mockImplementation(async url =>
                            checkLogin(() => new Client({ connectionString: withDatabaseConnectionUrlOptions(url, {}) }).password));
                    } else {
                        const { ConnectionConfig } = loadDriver('mysql2') as { ConnectionConfig: new (options: object) => { password: unknown } };
                        vi.spyOn(mysqlConnection, 'openMysqlConnection').mockImplementation(async url =>
                            checkLogin(() => new ConnectionConfig(mysqlConnection.mysqlConnectionOptions(url)).password));
                    }
                    const percent = String.fromCharCode(37);
                    for (const [form, login] of [['bare percent', `synthetic${percent}`], ['literal escape', `synthetic${percent}2F`]]) {
                        expectedLogin = login!;
                        loginMatches = false;
                        grant = await issueReadGrant(expectedLogin);
                        const reached = await service.resolve({ operation: 'describe', target }, 'read')
                            .then(async opened => { await opened.connection.close(); return false; }, error => error === reachedDriver);
                        expect.soft({ reached, loginMatches }, form).toEqual({ reached: true, loginMatches: true });
                    }
                    return;
                }
                const executeAdmin = pg ? (sql: string) => pg.execute(sql) : (sql: string) => container!.execute(sql);
                if (engine === 'postgresql') {
                    const member = link.members[0]!;
                    link.members = [{ ...member, installationId: 'neighbor-installation' }];
                    await expect(service.resolve({ operation: 'describe', target }, 'read'))
                        .rejects.toMatchObject({ code: 'target_mismatch' });
                    link.members = [member];
                    receipt.deployment.id = 'neighbor-deployment';
                    await expect(service.resolve({ operation: 'describe', target }, 'read'))
                        .rejects.toMatchObject({ code: 'target_mismatch' });
                    receipt.deployment.id = target.deploymentId;
                    const basis = receipt.content.ownServer!.approvedInputBasis!;
                    const fingerprint = basis.manifestFingerprint;
                    basis.manifestFingerprint = 'neighbor-runtime-release';
                    await expect(service.resolve({ operation: 'describe', target }, 'read'))
                        .rejects.toMatchObject({ code: 'service_unavailable', data: {
                            details: { reason: 'mounted_service_unconfirmed', remedy: expect.any(String) },
                            failureCause: { phase: 'deployment.data.service', errorCode: 'service_unavailable', httpStatus: null },
                        } });
                    basis.manifestFingerprint = fingerprint;
                    expect(secretReads).toBe(0);
                }
                if (acquisitionRefusals) {
                    await expect(service.resolve({ operation: 'describe', target }, 'read'))
                        .rejects.toMatchObject({ code: 'service_unavailable', data: {
                            details: { reason: 'mounted_service_unconfirmed' },
                            failureCause: { phase: 'deployment.data.service', errorCode: 'service_unavailable' },
                        } });
                    observedComposeProject = 'neighbor-runtime-project';
                    await expect(createService(signal, true).resolve({ operation: 'describe', target }, 'read'))
                        .rejects.toMatchObject({ code: 'service_unavailable', data: {
                            details: { reason: 'native_container_unconfirmed', remedy: expect.any(String) },
                            failureCause: { phase: 'deployment.data.container', errorCode: 'service_unavailable', httpStatus: null },
                        } });
                    expect(recoveryRequests).toEqual([{ environmentId: target.environment.environmentId, composeService: target.serviceId }]);
                    expect(secretReads).toBe(0);
                    return;
                }
                if (engine === 'postgresql') {
                    await executeAdmin('ALTER ROLE happier_ro SUPERUSER');
                    await expect(service.resolve({ operation: 'describe', target }, 'read'))
                        .rejects.toMatchObject({ code: 'read_role_unavailable' });
                    await executeAdmin('ALTER ROLE happier_ro NOSUPERUSER');
                }
                const opened = await service.resolve({ operation: 'describe', target }, 'read');
                try {
                    if (heldRead) {
                        expect([...new Set(nativeReservationsDuringHomeReads)]).toEqual([0]);
                    }
                    expect(await opened.connection.execute({ operation: 'statement.run', target, mode: 'read', statement }))
                        .toMatchObject({ ok: true, results: [{ columns: [{ name: 'duplicate' }, { name: 'duplicate' }, { name: 'exact' }],
                        rows: [{ cells: [{ type: 'null' }, { type: 'text', value: '' }, { type: 'integer', value: '9223372036854775807' }] }] }] });
                    const binaryExpression = engine === 'postgresql' ? "decode('00ff', 'hex')" : "CAST(X'00FF' AS BINARY(2))";
                    const binaryColumn = { name: 'payload', semanticType: 'binary' };
                    const readBinary = (predicate: string) => opened.connection.execute({ operation: 'statement.run', target, mode: 'read',
                        statement: { sql: `SELECT ${binaryExpression} AS payload${predicate}`, parameters: [] } });
                    expect(await readBinary('')).toMatchObject({ ok: true, results: [{ columns: [binaryColumn],
                        rows: [{ cells: [{ type: 'binary', encoding: 'base64', value: 'AP8=' }] }] }] });
                    expect(await readBinary(' WHERE 1 = 0')).toMatchObject({ ok: true,
                        results: [{ columns: [binaryColumn], rows: [] }] });
                    if (pg) {
                        const sizes = await readDeploymentDatabaseSizesV1({
                            environment: { ...detail.environment, serverId: target.environment.serverId, runtimeTargetLinkId: link.id },
                            content: { ...detail.content, template: { ...detail.content.template!,
                                data: [{ service: 'database', engine: 'postgres' }] } },
                            readTargets: async () => ({ targets: [opened.descriptor], completeness: { complete: true } }),
                            run: request => opened.connection.execute(request),
                        });
                        const actualBytes = Number((await pg.execute('SELECT pg_database_size(current_database())')).stdout.match(/^\s*(\d+)\s*$/mu)?.[1]);
                        expect(sizes[0]?.size).toMatchObject({ status: 'available', bytes: actualBytes });
                        const executeRead = (sql: string) => opened.connection.execute({ operation: 'statement.run', target,
                            mode: 'read', statement: { sql, parameters: [] } });
                        const payload = "hello'; DELETE FROM native_items; --\n\\! echo unsafe";
                        expect(await opened.connection.execute({ operation: 'statement.run', target, mode: 'read',
                            statement: { sql: 'SELECT $1::text AS value', parameters: [{ type: 'text', value: payload }] } }))
                            .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: payload }] }] }] });
                        for (const sql of ["INSERT INTO native_items VALUES(2,'changed')", 'CREATE TABLE public.unwanted(value int)', 'SET ROLE fixture']) {
                            expect(await executeRead(sql)).toMatchObject({ ok: false, code: 'database_engine_error' });
                        }
                        await pg.execute("CREATE FUNCTION public.native_writer() RETURNS int LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN INSERT INTO native_items VALUES(2,'wrong'); RETURN 1; END$$");
                        expect(await executeRead('SELECT public.native_writer()')).toMatchObject({ ok: false, code: 'database_engine_error' });
                        expect((await pg.execute('SELECT count(*) FROM native_items')).stdout).toMatch(/^\s*1\s*$/mu);
                        await pg.execute('DROP FUNCTION public.native_writer()');
                    }
                    await expect(machineNativeEffectAdmission.run({ operation: { operationId: 'idle-reader-deployment', kind: 'deploy' }, keys }, async () => true))
                        .resolves.toBe(true);
                    expect(secretReads).toBe(engine === 'postgresql' ? 2 : 1);
                    if (heldRead && pg) {
                        const statistics = { operation: 'stats.read', target, request: {
                            kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' },
                        } } as const;
                        const unavailable = { ok: true, observation: { reason: 'extension_missing' } };
                        expect(await opened.connection.execute(statistics)).toMatchObject(unavailable);
                        const bindings = detail.content.bindings;
                        detail.content.bindings = [...bindings, { ...use, role: 'write' }];
                        await pg.execute("CREATE ROLE happier_rw LOGIN NOINHERIT PASSWORD 'private-native-password'");
                        await pg.execute('CREATE ROLE "App Writer"; ALTER DATABASE postgres OWNER TO "App Writer";'
                            + ' ALTER TABLE native_items OWNER TO "App Writer"; GRANT "App Writer" TO happier_rw');
                        const write = { operation: 'statement.run' as const, target, mode: 'write' as const, executionMode: 'transaction' as const,
                            statements: [{ sql: "UPDATE native_items SET note = 'held-reader' WHERE id = 1 RETURNING current_user", parameters: [] }] };
                        const writer = await createWriter('native-statistics-writer', signal, write);
                        try {
                            activeRoot = writer.writeRoot;
                            const { connection: writable } = await writer.service.resolve(write, 'write');
                            try {
                                expect(await writable.execute(write)).toMatchObject({ ok: true,
                                    results: [{ rows: [{ cells: [{ type: 'text', value: 'App Writer' }] }] }] });
                                expect(await writable.execute({ operation: 'statement.run', target, mode: 'read',
                                    statement: { sql: 'SELECT current_user', parameters: [] } })).toMatchObject({ ok: true,
                                    results: [{ rows: [{ cells: [{ type: 'text', value: 'happier_rw' }] }] }] });
                                const stopWrite = new AbortController();
                                const writing = writable.execute({ ...write,
                                    statements: [{ sql: 'SELECT pg_sleep(60)', parameters: [] }] }, stopWrite.signal);
                                try {
                                    await vi.waitFor(async () => {
                                        expect((await pg.execute("SELECT count(*) FROM pg_stat_activity WHERE usename='happier_rw' AND state='active' AND query LIKE '%pg_sleep(60)%'")).stdout)
                                            .toMatch(/^\s*1\s*$/mu);
                                    }, { timeout: 60_000 });
                                    const competitor = await createWriter('native-competing-writer', signal, write);
                                    activeRoot = competitor.writeRoot;
                                    await expect(competitor.service.resolve(write, 'write')).rejects.toMatchObject({
                                        code: 'effect_in_progress', actionOperationId: writer.writeRoot.binding.requestId,
                                    });
                                } finally {
                                    stopWrite.abort();
                                    expect(await writing).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
                                }
                            } finally { await writable.close(); }
                            expect(await Promise.all([opened.connection.execute(statistics), opened.connection.execute(statistics)]))
                                .toMatchObject([unavailable, unavailable]);
                            expect((await pg.execute('SELECT note FROM native_items WHERE id = 1')).stdout).toContain('held-reader');
                            detail.content.bindings = bindings;
                            const readsBeforeMissingRole = secretReads;
                            await expect(service.resolve(write, 'write')).rejects.toMatchObject({ code: 'target_mismatch' });
                            const withoutRole = await createWriter('native-writer-role-removed', signal, write);
                            activeRoot = withoutRole.writeRoot;
                            await expect(withoutRole.service.resolve(write, 'write'))
                                .rejects.toMatchObject({ code: 'write_role_setup_required' });
                            expect(secretReads).toBe(readsBeforeMissingRole);
                        } finally {
                            activeRoot = root;
                            detail.content.bindings = bindings;
                        }
                        return;
                    }
                    const bindings = detail.content.bindings;
                    const readsBeforeMissingRole = secretReads;
                    for (const neighboringRole of [false, true]) {
                        detail.content.bindings = bindings.filter(binding => binding.purpose !== 'dataRole');
                        if (neighboringRole) detail.content.bindings.push({ ...use, service: 'neighboring-database' });
                        await expect(service.resolve({ operation: 'describe', target }, 'read'))
                            .rejects.toMatchObject({ code: 'read_role_setup_required' });
                        expect(secretReads).toBe(readsBeforeMissingRole);
                    }
                    detail.content.bindings = bindings;
                    const active = engine === 'mysql'
                        ? "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER='happier_ro' AND INFO LIKE '%SLEEP(60)%'"
                        : "SELECT COUNT(*) FROM pg_stat_activity WHERE usename='happier_ro' AND state='active' AND query LIKE '%pg_sleep(60)%'";
                    const sleeping = opened.connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                        sql: engine === 'mysql' ? 'SELECT SLEEP(60)' : 'SELECT pg_sleep(60)', parameters: [],
                    } }, signal);
                    try {
                        await vi.waitFor(async () => { expect((await executeAdmin(active)).stdout).toMatch(/^\s*1\s*$/mu); }, { timeout: 60_000 });
                        await expect(machineNativeEffectAdmission.run({ operation: { operationId: 'competing-deployment', kind: 'deploy' }, keys }, async () => true))
                            .rejects.toMatchObject({ code: 'effect_in_progress', actionOperationId: 'native-real-pg' });
                    } finally { actionCancellation.abort(); }
                    expect(await sleeping).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
                    expect((await executeAdmin(active)).stdout).toMatch(/^\s*0\s*$/mu);
                } finally { await opened.connection.close(); }
                expect(await machineNativeEffectAdmission.run({ operation: { operationId: 'after-query', kind: 'deploy' }, keys }, async () => true)).toBe(true);
                if (engine === 'mysql') {
                    detail.environment.dataEditorMode = 'managers';
                    detail.environment.capabilities.editData = true;
                    detail.content.bindings = [...detail.content.bindings, { ...use, role: 'write' }];
                    await executeAdmin("CREATE USER 'happier_rw'@'127.0.0.1' IDENTIFIED BY 'private-native-password';"
                        + " GRANT SELECT, INSERT, UPDATE, DELETE, SHOW VIEW ON native_fixture.* TO 'happier_rw'@'127.0.0.1'");
                    const mysqlWrite: DatabaseWriteStatementInputV1 = { operation: 'statement.run', target, mode: 'write',
                        executionMode: 'transaction', statements: [
                            { sql: "UPDATE native_items SET note = 'written' WHERE id = 1", parameters: [] },
                            { sql: 'SELECT CURRENT_USER() AS writer', parameters: [] },
                        ] };
                    const writer = await createWriter('native-mysql-writer', new AbortController().signal, mysqlWrite);
                    activeRoot = writer.writeRoot;
                    const readsBeforeWrite = secretReads;
                    const writable = await writer.service.resolve(mysqlWrite, 'write');
                    try {
                        expect(await writable.connection.execute(mysqlWrite)).toMatchObject({ ok: true, results: [
                            { affectedRows: '1' },
                            { rows: [{ cells: [{ type: 'text', value: 'happier_rw@127.0.0.1' }] }] },
                        ] });
                    } finally { await writable.connection.close(); }
                    expect((await executeAdmin('SELECT note FROM native_fixture.native_items WHERE id = 1')).stdout.trim()).toBe('written');
                    expect(secretReads - readsBeforeWrite).toBe(1);
                }
            } finally {
                await owners.dispose(); await fixture.dispose();
            }
        } finally {
            await pg?.close(); await container?.close();
        }
    });
}, 120_000);
}
