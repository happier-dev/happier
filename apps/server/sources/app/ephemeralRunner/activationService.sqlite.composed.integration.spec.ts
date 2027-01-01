import { runnerActivationKeyFixture } from '../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit';
import { signRunnerEndpointFactsV1, signRunnerConsentV1, signRunnerReadinessV1, signRunnerBrokerReadinessRequestV1, signRunnerEndpointProjectionProofV1, signRunnerActivationProgressUpdateV1, signRunnerClaimV1, signRunnerMachineContentKeyBindingV1 } from '@happier-dev/protocol/ephemeralRunner/runnerStatements';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { randomUUID } from 'node:crypto';
import { io as connectSocket } from 'socket.io-client';

import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { startSocket } from '@/app/api/socket';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { openXWingBoxV1WithPortableKem, sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { addSessionInitialAccessShareStatement, materializeSessionInitialAccessCreateFields } from '@happier-dev/protocol/sessions/access/sessionInitialAccessCreateV1';
import { sealSessionDataKeyEnvelopeItemV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';
import { SessionDataKeyEnvelopePageV1Schema } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { registerSessionAccessGrantRoutes } from '@/app/api/routes/session/registerSessionAccessGrantRoutes';
import { registerSessionDataKeyEnvelopeRoutes } from '@/app/api/routes/session/registerSessionDataKeyEnvelopeRoutes';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setHomeSettings } from '@/app/home/settings/homeSettings';
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import tweetnacl from 'tweetnacl';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runnerActivationProjectionBindingV1 } from '@happier-dev/protocol/ephemeralRunner/projection';
import { AutomationDefinitionCreateRequestSchema, projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1Sync } from '@happier-dev/protocol';
import { createRunnerEndpointFactsBoxContextV1, RunnerEndpointFactsV1Schema } from '@happier-dev/protocol/ephemeralRunner/endpoint';
import { RunnerCredentialSelectionResolutionResponseV1Schema } from '@happier-dev/protocol/teams/credentials/runnerSelectionV1';
import type { RunnerActivationProgressPhaseV1 } from '@happier-dev/protocol/ephemeralRunner/progress';
import { claimEphemeralRunnerActivation } from './activationClaim';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { computeRunnerMachineContentKeyFingerprintV1 } from '@happier-dev/protocol/ephemeralRunner/machineContentKeyBinding';
import { readSessionDraft as readSessionDraftWithAuthentication } from '@/app/account/sessionDrafts/sessionDraftService';
import { db, initDbPostgres } from '@/storage/db';
import { snapshotEnv, restoreEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readDraftEphemeralRunnerActivation, readEphemeralRunnerActivation } from './activationService';
import { registerEphemeralRunnerRoutes } from './routes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import type { ForwardRpcForUser } from '@/app/api/socket/serverRpcForwarder';
import { auth } from '@/app/auth/auth';
import { initEncrypt } from '@/modules/encrypt';
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createAutomation } from '@/app/automations/automationCrudService';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { readRunnerCreatorRecipient, readRunnerCreatorCurrentnessInTx } from './activationCurrentness';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { RunnerEndpointFactsRecipientV1Schema } from '@happier-dev/protocol/ephemeralRunner/activation';
import type { VerifiedRunnerArtifactV1 } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import { storeRunnerActivationConsent, storeRunnerActivationPhase, storeRunnerActivationReadiness, storeRunnerActivationReview } from './activationProgress';
import { materializeEphemeralRunner } from './materializeEphemeralRunner';
import { readVerifiedRunnerBrokerReadinessInTx } from './runnerBrokerReadinessVerification';
import { authorizeRunnerBrokerReadiness } from '@/app/teams/credentials/runnerBrokerReadinessAuthorization';
import { createSessionPublisherPresence, expireSessionPublisherCandidates } from '@/app/presence/sessionPublisherPresence';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { resolveRunnerCredentialSelection } from './credentialSelection';
import { readEphemeralRunnerEndpointProjection } from './endpointProjection';
import { declineEphemeralRunnerActivationByEndpoint } from './endpointDecline';
import { storeRunnerEndpointFacts } from './activationFacts';
import { runnerArtifactPublicationSnapshots } from './runnerArtifactAvailability';
import { revokeMaterializedEphemeralRunnerBindingInTx } from './materializedTeardown';
import {
    runnerOpenAiProviderProjection,
    presentUserAuthentication,
    createEphemeralRunnerActivation,
    mutateSessionDraft,
    activationFixture,
    runnerClaimPayload,
    materializationCredentialFixture,
    RUNNER_MACHINE_CONTENT_KEY,
    materializationFixture,
    sealEndpointFactsFixture,
    materializationRequest,
    protectedMaterializationRequest,
} from './runnerMaterialization.testkit';

type RunnerControlClientFixtureModule = Readonly<{
    createEphemeralRunnerHttpControlConnection: (input: Readonly<{
        activationId: string;
        pollIntervalMs: number;
        createProjectionProof: () => unknown;
        request: (path: string, init: Readonly<RequestInit>, signal: AbortSignal) => Promise<unknown>;
    }>) => Readonly<{
        submitReadiness: (args: Readonly<{ readiness: ReturnType<typeof signRunnerReadinessV1>; signal: AbortSignal }>) => Promise<unknown>;
        waitForMaterialization: (args: Readonly<{ launchManifestCommitment: string; signal: AbortSignal }>) => Promise<unknown>;
        decline: (args: Readonly<{ claim: ReturnType<typeof signRunnerClaimV1>; signal: AbortSignal }>) => Promise<unknown>;
        close: () => Promise<void>;
    }>;
    EphemeralRunnerControlHttpError: new (status: number) => Error;
}>;

type ReadSessionDraftParams = Parameters<typeof readSessionDraftWithAuthentication>[0];
function readSessionDraft(params: Omit<ReadSessionDraftParams, 'authentication'>) {
    return readSessionDraftWithAuthentication({ ...params, authentication: presentUserAuthentication });
}

async function activationRouteApp(env: NodeJS.ProcessEnv = process.env, forwardRpcForUser?: ForwardRpcForUser) {
    const app = Fastify({ logger: false });
    if (forwardRpcForUser) app.decorate('forwardRpcForUser', forwardRpcForUser);
    app.register(rateLimit, { global: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>();
    enableAuthentication(typed);
    enableErrorHandlers(typed);
    registerEphemeralRunnerRoutes(typed, env);
    await app.ready();
    return app;
}

describe('Runner activation and draft lifecycle', () => {
    let harness: LightSqliteHarness | undefined;
    const initialEnv = snapshotEnv();
    beforeAll(async () => {
        const env = {
            ...({ HAPPIER_SERVER_IDENTITY_ID: 'srv_activation_service' }),
            HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: '1',
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        };
        if (process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            if (process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Use only the disposable PostgreSQL DB-contract harness');
            }
            Object.assign(process.env, env);
            process.env.HAPPIER_DB_TX_MAX_RETRIES = '0';
            process.env.HANDY_MASTER_SECRET ??= randomUUID();
            initDbPostgres();
            await db.$connect();
            await auth.init();
            await initEncrypt();
        } else {
            harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-activation-service-', initAuth: true, initEncrypt: true, env });
        }
    }, 120_000);
    afterAll(async () => {
        try { if (harness) await harness.close(); else await db.$disconnect(); }
        finally { restoreEnv(initialEnv); }
    });

    it('materializes a fresh Runner through its existing content admission', async () => {
        const fixture = await materializationFixture();
        const base = materializationRequest(fixture);
        const sessionId = fixture.created.activation.sessionId;
        const sharedMetadata = { v: 1 as const, summary: { text: 'Runner shared display', updatedAt: 1 } };
        const ownerMetadata = { v: 1 as const, workspace: { name: 'Runner owner display', path: '/private/runner' } };
        const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        const shared = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', display: display.shared });
        const owner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: display.owner! });
        if (!shared.ok || !owner.ok) throw new Error('Canonical plain display producer failed');
        const displayProjectionV1 = { v: 1 as const, sourceMetadataVersion: 0, metadataLayoutVersion: 1 as const,
            shared: shared.envelope, owner: owner.envelope };
        const request = { ...base, session: { ...base.session,
            metadata: JSON.stringify(sharedMetadata), ownerMetadata: { t: 'plain' as const, v: ownerMetadata }, displayProjectionV1 } };
        const result = await materializeEphemeralRunner({ creatorAccountId: fixture.account.id, request,
            authentication: presentUserAuthentication, env: process.env });
        expect(result).toMatchObject({ status: 'materialized', result: {
            sessionId: fixture.created.activation.sessionId, machineId: fixture.created.activation.machineId,
        } });
        expect(await db.machine.findUniqueOrThrow({ where: { id: fixture.created.activation.machineId } }))
            .toMatchObject({ kind: 'ephemeral_session_runner', installationId: fixture.claim.payload.installation.installationId });
        const stored = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        expect(stored.metadataVersion).toBe(0);
        expect(JSON.parse(stored.displayProjectionV1 ?? 'null')).toEqual(displayProjectionV1);
        expect(await materializeEphemeralRunner({ creatorAccountId: fixture.account.id, request,
            authentication: presentUserAuthentication, env: process.env })).toEqual(result);
    });

    // The PostgreSQL entry point consumes the materialization admission contract
    // above; the remaining cases retain their SQLite-specific lifecycle harness.
    if (process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) return;

    it('preflights only the Session birth Automation recipe when an ephemeral Runner materializes', async () => {
        const fixture = await materializationFixture();
        const accountId = fixture.account.id;
        const { sessionId } = fixture.created.activation;
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' }, select: { id: true } });
        const listen = async (event: 'sessionStarted' | 'sessionArchived') => {
            const automationId = randomUUID();
            await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
                automationId, name: event, enabled: true,
                assignments: [{ machineId: machine.id, enabled: true, priority: 0 }],
                executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                    workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
                        inlineDefinition: { version: 1, inputs: [],
                            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                            blocks: [{ kind: 'step', id: 'check', document: { text: 'Check', references: [], attachments: [] },
                                input: [], result: { kind: 'text' } }],
                        } } } },
                triggers: [{ triggerId: randomUUID(), trigger: { kind: 'sessionLifecycle', enabled: true,
                    events: [event], policy: { kind: 'everyMatch' } } }],
            }) });
            return automationId;
        };
        const eligible = await listen('sessionStarted');
        await listen('sessionArchived');
        const readRecipes: string[] = [];
        const stop = observeSqliteRequests({ after: ({ model, action, transactionId }, rows) => {
            if (model !== 'Automation' || action !== 'findMany' || transactionId !== undefined || !Array.isArray(rows)) return;
            for (const row of rows) {
                if (row && typeof row === 'object' && 'templateCiphertext' in row && typeof row.id === 'string') readRecipes.push(row.id);
            }
        } });
        const materialize = () => materializeEphemeralRunner({ creatorAccountId: accountId, request: materializationRequest(fixture),
            authentication: presentUserAuthentication, env: process.env,
            poolTransport: { readMachinePresence: async () => ({ state: 'known', machineIds: new Set<string>() }) } });
        const result = await materialize().finally(stop);
        expect(result).toMatchObject({ status: 'materialized', result: { sessionId } });
        expect.soft(readRecipes).toEqual([eligible]);
        expect(await materialize()).toEqual(result);
        await expect(db.automationRun.findMany({ where: { causeSourceSessionId: sessionId },
            select: { automationId: true, causeSessionLifecycleEvent: true } })).resolves.toEqual([
            { automationId: eligible, causeSessionLifecycleEvent: 'sessionStarted' },
        ]);
    });

    it.each([
        { mark: 'alpha', setting: undefined, channel: 'alpha', version: '0.3.101' },
        { mark: 'alpha', setting: 'stable', channel: 'stable', version: '0.3.102' },
        { mark: undefined, setting: undefined, channel: 'stable', version: '0.3.103' },
        { mark: 'publicdev', setting: undefined, channel: 'stable', version: '0.3.104' },
        { mark: undefined, setting: 'dev', channel: 'publicdev', version: '0.3.105' },
    ] as const)('uses $channel for listing and activation with build $mark and setting $setting', async ({ mark, setting, channel, version }) => {
        const fixture = await activationFixture();
        const request = { ...fixture.request, artifact: { ...fixture.request.artifact, version } };
        const releaseUrl = `https://github.com/happier-dev/happier/releases/download/runner-v${version}`;
        const artifact = {
            identity: request.artifact,
            channel,
            url: `${releaseUrl}/happier-runner-v${version}-linux-x64.zip`,
            checksumsUrl: `${releaseUrl}/checksums-happier-runner-v${version}.txt`,
            checksumsSignatureUrl: `${releaseUrl}/checksums-happier-runner-v${version}.txt.minisig2`,
            sizeBytes: 123,
            entries: [{ path: 'happier-runner', kind: 'file' as const, sizeBytes: 100, mode: 0o755 }],
        } satisfies VerifiedRunnerArtifactV1;
        runnerArtifactPublicationSnapshots.write(`happier-dev/happier\u0000${channel}\u0000${version}`, [artifact]);
        const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', mark);
        vi.stubEnv('HAPPIER_GITHUB_REPO', 'happier-dev/happier');
        vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
        let app: Awaited<ReturnType<typeof activationRouteApp>> | undefined;
        try {
            app = await activationRouteApp({
                ...process.env,
                HAPPIER_SERVER_IDENTITY_ID: fixture.options.homeServerIdentityId,
                HAPPIER_PUBLIC_RELEASE_CHANNEL: setting,
            });
            const headers = { authorization: `Bearer ${token}` };
            const available = await app.inject({
                method: 'GET',
                url: `/v1/ephemeral-runners/artifacts?version=${version}`,
                headers,
            });
            expect(available.statusCode).toBe(200);
            expect.soft(available.json()).toEqual({ status: 'available', artifacts: [artifact] });

            const created = await app.inject({
                method: 'POST',
                url: '/v1/ephemeral-runners/activations',
                headers,
                payload: request,
            });
            expect(created.statusCode).toBe(200);
            expect(created.json()).toMatchObject({
                status: 'created',
                activation: { activationId: request.activationId, artifact: request.artifact },
            });
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            await app?.close();
        }
    });

    it('stores authentication evidence only for an explicit present-user unattended-Team authorization', async () => {
        const omitted = await activationFixture();
        expect(await createEphemeralRunnerActivation({
            creatorAccountId: omitted.account.id,
            request: omitted.request,
            authentication: {
                ...presentUserAuthentication,
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
        }, omitted.options)).toMatchObject({ status: 'created' });
        const omittedRow = await db.ephemeralRunnerActivation.findUniqueOrThrow({ where: { id: omitted.request.activationId } });
        expect((omittedRow as typeof omittedRow & { authenticationEvidence?: unknown }).authenticationEvidence).toBeNull();

        const authorized = await activationFixture('e2ee');
        const authorizedResult = await createEphemeralRunnerActivation({
            creatorAccountId: authorized.account.id,
            request: { ...authorized.request, authorizeUnattendedTeamAccess: true },
            authentication: {
                ...presentUserAuthentication,
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
        }, authorized.options);
        expect(authorizedResult).toMatchObject({ status: 'created' });
        if (authorizedResult.status !== 'created') throw new Error('Expected authorized activation');
        expect(authorizedResult.activation).not.toHaveProperty('authenticationEvidence');
        const authorizedRow = await db.ephemeralRunnerActivation.findUniqueOrThrow({ where: { id: authorized.request.activationId } });
        expect((authorizedRow as typeof authorizedRow & { authenticationEvidence?: unknown }).authenticationEvidence).toEqual({
            v: 1,
            evidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
        });

        const siblingDraftId = randomUUID();
        const siblingDraftMutationId = randomUUID();
        await mutateSessionDraft({
            accountId: authorized.account.id,
            address: { kind: 'newSession', draftId: siblingDraftId },
            expectedRevision: 'absent',
            content: authorized.enrolledCreator!.sealDraft(siblingDraftMutationId),
        });
        const siblingRequest = {
            ...authorized.request,
            activationId: randomUUID(),
            draftId: siblingDraftId,
            authoringCommitment: encodeBase64(tweetnacl.randomBytes(32), 'base64url'),
        };
        expect(await createEphemeralRunnerActivation({
            creatorAccountId: authorized.account.id,
            request: siblingRequest,
            authentication: {
                ...presentUserAuthentication,
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
        }, authorized.options)).toMatchObject({ status: 'created' });
        await expect(db.ephemeralRunnerActivation.findUniqueOrThrow({
            where: { id: siblingRequest.activationId },
            select: { authenticationEvidence: true },
        })).resolves.toEqual({ authenticationEvidence: null });

        const unavailable = await activationFixture();
        expect(await createEphemeralRunnerActivation({
            creatorAccountId: unavailable.account.id,
            request: { ...unavailable.request, authorizeUnattendedTeamAccess: true },
            authentication: presentUserAuthentication,
        }, unavailable.options)).toEqual({ status: 'authentication_evidence_unavailable' });

        const automation = await activationFixture();
        expect(await createEphemeralRunnerActivation({
            creatorAccountId: automation.account.id,
            request: { ...automation.request, authorizeUnattendedTeamAccess: true },
            authentication: {
                env: process.env,
                authority: 'account_automation',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
        }, automation.options)).toEqual({ status: 'authentication_evidence_unavailable' });
    });

    it('resolves the Team Vercel Gateway catalog model through Runner prelaunch', async () => {
        const [
            { mutateQualifiedConnectedServiceCredential },
            { DaemonProviderModelProjectionRequestV1Schema },
            { RPC_METHODS },
            { createAdmittedPluginRuntimeFixture },
            { createRuntimeProviderModelManagementServices },
            { createConnectedAccountPurposeBindingOwner },
            { createAgentProviderCatalogObservationService },
            { createProviderProbeHttpClient },
            { createProviderProbeScheduler },
            { createProviderRedactionLease },
        ] = await Promise.all([
            import('@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository'),
            import('@happier-dev/protocol/rpc/providers'),
            import('@happier-dev/protocol/rpc'),
            import('../../../../cli/src/plugins/testkit/admittedRuntime'),
            import('../../../../cli/src/providers/modelManagement/runtimeServices'),
            import('../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner'),
            import('../../../../cli/src/providers/probe/agentCatalogObservation'),
            import('../../../../cli/src/providers/probe/client'),
            import('../../../../cli/src/providers/probe/scheduler'),
            import('../../../../cli/src/providers/spawn/redaction'),
        ]);
        const fixture = await activationFixture();
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { team, resource, brokerMachine } = await materializationCredentialFixture(custodian.id, fixture.request.activationId);
        await db.teamMembership.create({ data: { teamId: team.id, accountId: fixture.account.id, role: 'member' } });
        const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'gateway-team' };
        const token = 'synthetic-vercel-access-token';
        expect(await mutateQualifiedConnectedServiceCredential({
            accountId: custodian.id, ref: account, authenticationModeId: 'oauth', expectedCredentialRevision: null,
            content: { t: 'plain', v: { accessToken: token } }, metadata: { kind: 'oauth', scopes: [] },
        })).toMatchObject({ status: 'written' });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: custodian.id } });
        const connectedAccountTarget = { kind: 'account' as const, account };
        const implementationIdentity = { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' };
        const connectedAccountSourcePurpose = { consumer: implementationIdentity, purpose: 'model-inference' };
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { sourceBindingJson: JSON.stringify({
            v: 1, kind: 'connected_account', target: connectedAccountTarget, credentialIncarnation: credential.id,
            providerPurpose: connectedAccountSourcePurpose,
        }) } });
        const application = { agentTargetKey: 'agent:happier.agent.codex/codex', implementationIdentity,
            endpointTemplateId: 'vercel-responses', protocol: 'openai-responses' as const };
        const created = await createEphemeralRunnerActivation({ creatorAccountId: fixture.account.id, request: fixture.request }, fixture.options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const installationKey = installationKeyPairFixture();
        const claim = signRunnerClaimV1({
            payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation), installationKey),
            activationSecretKey: fixture.activationKey.secretKey,
        });
        expect(await claimEphemeralRunnerActivation({ activationId: fixture.request.activationId, claim }, fixture.options))
            .toMatchObject({ status: 'claimed' });
        expect(await storeRunnerEndpointFacts({ activationId: fixture.request.activationId, endpointFacts: signRunnerEndpointFactsV1({
            payload: { v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-facts', claim: claim.payload,
                content: { t: 'plain', v: { v: 1, directory: '/work/vercel', machine: {
                    host: 'runner.example.test', platform: 'linux', happyCliVersion: '0.3.0',
                    happyHomeDir: '/runner/home', homeDir: '/runner/home',
                } } } },
            installationSecretKey: installationKey.secretKey,
        }) }, fixture.options)).toMatchObject({ status: 'stored' });

        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [implementationIdentity.pluginId] } });
        const outsideCatalog = async (): Promise<never> => { throw new Error('Unexpected catalog fixture operation'); };
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const purposes = createConnectedAccountPurposeBindingOwner({
            store: { read: async () => ({ v: 1, bindings: [] }), update: outsideCatalog, subscribe: () => ({ dispose() {} }) },
            selectTarget: outsideCatalog, materializeAccount: outsideCatalog, projectTargetAccounts: outsideCatalog,
            assertTargetAccountMaterializable: outsideCatalog, resolveCredentialRevision: async () => credentialRevision,
            resolveTarget: async target => target.kind === 'account' && target.account.accountId === account.accountId
                ? { account, displayName: 'Vercel Team', credentialKind: 'oauth' } : null,
        });
        const modelId = 'openai/gpt-5';
        const observation = createAgentProviderCatalogObservationService({
            readBindingObservation: purposes.readBindingObservation, activatePurposeBindings: purposes.activatePurposeBindings,
            requestAuth: {
                lookupRequestAuth: async () => ({ headers: { authorization: `Bearer ${token}` }, facts: {}, credentialContext: {
                    account, credentialRevision, failingAccessTokenFingerprint: `sha256:${'a'.repeat(64)}`,
                } }), refreshAfterAuthFailure: outsideCatalog,
            },
            createRedactionLease: () => createProviderRedactionLease({ values: [] }),
            scheduler: createProviderProbeScheduler(),
            client: createProviderProbeHttpClient({
                resolveAddresses: async () => ['93.184.216.34'],
                transport: async () => ({ status: 200, headers: { 'content-type': 'application/json' },
                    body: Buffer.from(JSON.stringify({ data: [{ id: modelId, type: 'language', name: 'GPT-5', tags: ['tool-use'] }] })),
                }),
            }),
        });
        const models = createRuntimeProviderModelManagementServices({
            machineId: brokerMachine.id, happyHomeDir: runtime.happyHomeDir, featureGate: { isEnabled: () => true },
            acquireRuntimeLease: () => runtime.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => runtime.registry }),
            getAccountSettingsSnapshot: () => null, modelSettingsMutation: outsideCatalog,
            resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
            observeConnectedAccountSourceModels: observation.observe,
        });
        const catalogRequest = { machineId: brokerMachine.id, agentTargetKey: application.agentTargetKey, application,
            connectedAccountTarget, sourceCatalog: true as const };
        const brokerCatalogs: Awaited<ReturnType<typeof models.projectModels>>[] = [];
        const app = await activationRouteApp(process.env, async ({ userId, method, params }) => {
            expect(userId).toBe(custodian.id);
            expect(method).toBe(`${brokerMachine.id}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`);
            const result = await models.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(params));
            brokerCatalogs.push(result);
            return { ok: true, result };
        });
        try {
            const catalog = await models.projectModels({ ...catalogRequest, connectedAccountSourcePurpose });
            expect(catalog).toMatchObject({ status: 'success', groups: [{ rows: [{ descriptor: { id: modelId } }] }] });
            if (catalog.status !== 'success') throw new Error('Expected the qualified broker catalog');
            const sourceRevision = catalog.groups[0]?.sourceRevision;
            expect(sourceRevision).toEqual(expect.any(String));
            const unqualified = await models.projectModels(catalogRequest);
            expect(unqualified).toMatchObject({ status: 'error', error: { code: 'provider_incompatible_with_agent' } });

            const response = await app.inject({
                method: 'POST', url: `/v1/ephemeral-runners/activations/${fixture.request.activationId}/credential-selection`,
                headers: { authorization: `Bearer ${await auth.createToken(fixture.account.id, undefined,
                    { signIn: { none: 'vercel-prelaunch' }, kind: 'account', authority: 'present_user' })}` },
                payload: {
                    v: 1, selection: { kind: 'team_credential_provider_model', resourceId: resource.id, teamId: team.id,
                        expectedResourceRevision: resource.revision, agentTargetKey: application.agentTargetKey, modelId, deliveryMode: 'brokered' },
                    application, sourceRevision, plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
                },
            });
            expect(response.statusCode).toBe(200);
            expect(brokerCatalogs).toEqual([catalog]);
            expect(RunnerCredentialSelectionResolutionResponseV1Schema.parse(response.json())).toMatchObject({
                status: 'resolved', credentialSelectionBinding: { resourceId: resource.id, application, sourceRevision },
            });
        } finally {
            try { await app.close(); } finally { await runtime.dispose(); }
        }
    });

    it('resolves an exact reviewed Provider model into the content-free resource binding and rechecks currentness after projection', async () => {
        const fixture = await activationFixture();
        const created = await createEphemeralRunnerActivation({
            creatorAccountId: fixture.account.id,
            request: fixture.request,
        }, fixture.options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const installationKey = installationKeyPairFixture();
        const claim = signRunnerClaimV1({
            payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation), installationKey),
            activationSecretKey: fixture.activationKey.secretKey,
        });
        expect(await claimEphemeralRunnerActivation({
            activationId: fixture.request.activationId,
            claim,
        }, fixture.options)).toMatchObject({ status: 'claimed' });
        const endpointFacts = signRunnerEndpointFactsV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.endpoint-facts',
                claim: claim.payload,
                content: { t: 'plain', v: { v: 1, directory: '/work/pool-selection', machine: {
                    host: 'runner.example.test', platform: 'linux', happyCliVersion: '0.3.0',
                    happyHomeDir: '/runner/home', homeDir: '/runner/home',
                } } },
            },
            installationSecretKey: installationKey.secretKey,
        });
        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.request.activationId },
            data: { endpointFacts },
        });
        const credential = await materializationCredentialFixture(fixture.account.id, `selection-${fixture.request.activationId}`);
        const application = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
            endpointTemplateId: 'responses',
            protocol: 'openai-responses' as const,
        };
        const request = {
            v: 1 as const,
            selection: {
                kind: 'team_credential_provider_model' as const,
                resourceId: credential.resource.id,
                teamId: credential.team.id,
                expectedResourceRevision: credential.resource.revision,
                agentTargetKey: application.agentTargetKey,
                modelId: 'gpt-5',
                deliveryMode: 'brokered' as const,
            },
            application,
            sourceRevision: 'source-revision-1',
            plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
        };
        const providerProjection = {
            status: 'success' as const,
            agentTargetKey: application.agentTargetKey,
            groups: [{
                connectionId: 'runner-materialization-provider',
                providerName: 'OpenAI', connectionName: 'Runner', connectionRole: 'named' as const,
                connectionDisplayNameMode: 'custom' as const, connectionRevision: 1,
                sourceAuthority: {
                    provider: { identity: application.implementationIdentity, definitionRevision: 1 as const },
                    connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`,
                },
                sourceRevision: request.sourceRevision,
                modelLoadAction: 'available' as const, modelLoadPreflightPolicy: null,
                authorization: { authorized: true }, manualModelPolicy: 'allowed' as const,
                supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
                rows: [{
                    ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: 'runner-materialization-provider', modelId: 'gpt-5' },
                    descriptor: { id: 'gpt-5', name: 'GPT-5' }, application,
                    sources: { manual: false, static: true, probe: false }, confidence: 'verified_static' as const,
                    compatibility: {
                        result: { status: 'verified' as const, selectedProtocol: application.protocol,
                            evidence: { sourceUrls: ['https://docs.example.test/openai'], verifiedAt: '2026-09-10' } },
                        compatibilityFingerprint: 'compatibility:v1:runner-selection', confirmed: false,
                    },
                    endpointHealth: 'not_checked' as const, catalog: { stale: false }, loadState: 'unknown' as const,
                    visibility: 'visible' as const,
                }],
            }],
        };
        const resolve = (
            selectionRequest: typeof request,
            readProviderProjection: () => Promise<unknown>,
        ) =>
            resolveRunnerCredentialSelection({
                creatorAccountId: fixture.account.id,
                activationId: fixture.request.activationId,
                request: selectionRequest,
                authentication: presentUserAuthentication,
                signal: new AbortController().signal,
                readCurrentPresence: async () => ({ state: 'known', machineIds: new Set<string>() }),
                readPoolSourceEligibility: async () => { throw new Error('An exact broker placement selects no Pool member'); },
                readProviderProjection,
            });

        await expect(resolve(request, async () => providerProjection)).resolves.toMatchObject({
            v: 1,
            status: 'resolved',
            credentialSelectionBinding: {
                v: 1,
                resourceId: credential.resource.id,
                brokerMachineId: credential.brokerMachine.id,
                revision: credential.resource.revision,
                application,
                sourceRevision: request.sourceRevision,
            },
            displayFacts: {
                requesterName: 'Alice Example',
                credentialScope: { kind: 'team', teamId: credential.team.id, teamName: credential.team.name },
            },
        });
        await expect(resolve({
            ...request,
            selection: { ...request.selection, modelId: 'substituted-model' },
        }, async () => providerProjection)).resolves.toEqual({
            v: 1, status: 'unavailable', reason: 'activation_conflict',
        });
        // Once the server-owned selection is frozen, retries deliberately skip
        // provider projection and revalidate the persisted binding directly.
        // Mutate the resource before retry so this assertion continues to
        // exercise that currentness boundary rather than relying on a callback
        // that a correct frozen-selection retry must never invoke.
        await db.teamCredentialResource.update({
            where: { id: credential.resource.id },
            data: { revision: { increment: 1 } },
        });
        await expect(resolve(request, async () => {
            throw new Error('frozen selection must not reproject');
        })).resolves.toEqual({ v: 1, status: 'unavailable', reason: 'resource_changed' });
        expect(await db.session.count({ where: { accountId: fixture.account.id } })).toBe(0);
    });

    // A Pool placement is a real broker location for a Runner: the server
    // selects one present, source-eligible member before review and freezes it.
    it('selects and freezes one present, source-eligible Pool member for a Runner selection', async () => {
        const fixture = await activationFixture();
        const created = await createEphemeralRunnerActivation({
            creatorAccountId: fixture.account.id,
            request: fixture.request,
        }, fixture.options);
        expect(created).toMatchObject({ status: 'created' });
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const installationKey = installationKeyPairFixture();
        const claim = signRunnerClaimV1({
            payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation), installationKey),
            activationSecretKey: fixture.activationKey.secretKey,
        });
        expect(await claimEphemeralRunnerActivation({
            activationId: fixture.request.activationId,
            claim,
        }, fixture.options)).toMatchObject({ status: 'claimed' });
        const endpointFacts = signRunnerEndpointFactsV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.endpoint-facts',
                claim: claim.payload,
                content: { t: 'plain', v: { v: 1, directory: '/work/pool-selection', machine: {
                    host: 'runner.example.test', platform: 'linux', happyCliVersion: '0.3.0',
                    happyHomeDir: '/runner/home', homeDir: '/runner/home',
                } } },
            },
            installationSecretKey: installationKey.secretKey,
        });
        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.request.activationId },
            data: { endpointFacts },
        });
        const credential = await materializationCredentialFixture(fixture.account.id, `pool-selection-${fixture.request.activationId}`);
        const fallback = await db.machine.create({ data: {
            id: `pool-fallback-${fixture.request.activationId}`,
            accountId: fixture.account.id,
            metadata: '{}',
            kind: 'persistent',
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: 'c'.repeat(64) },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const pool = await db.machinePool.create({ data: {
            id: randomUUID(),
            accountId: fixture.account.id,
            name: 'Runner brokers',
            members: { create: [
                { machineId: credential.brokerMachine.id, priorityTier: 0, enabled: true },
                { machineId: fallback.id, priorityTier: 1, enabled: true },
            ] },
        } });
        await db.teamCredentialResource.update({
            where: { id: credential.resource.id },
            data: { brokerMachineId: null, brokerPoolId: pool.id },
        });
        const application = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
            endpointTemplateId: 'responses',
            protocol: 'openai-responses' as const,
        };
        const request = {
            v: 1 as const,
            selection: {
                kind: 'team_credential_provider_model' as const,
                resourceId: credential.resource.id,
                teamId: credential.team.id,
                expectedResourceRevision: credential.resource.revision,
                agentTargetKey: application.agentTargetKey,
                modelId: 'gpt-5',
                deliveryMode: 'brokered' as const,
            },
            application,
            sourceRevision: 'source-revision-1',
            plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
        };
        // Only the tier-1 member is online and able to run this source, so the
        // tier-0 member must not be selected merely for ranking ahead of it.
        const projectedFor: string[] = [];
        const resolved = await resolveRunnerCredentialSelection({
            creatorAccountId: fixture.account.id,
            activationId: fixture.request.activationId,
            request,
            authentication: presentUserAuthentication,
            signal: new AbortController().signal,
            readCurrentPresence: async () => ({ state: 'known', machineIds: new Set([fallback.id]) }),
            readPoolSourceEligibility: async eligibility => ({
                eligibleMachineIds: new Set(eligibility.machineIds.filter(id => id === fallback.id)),
                reasons: new Map(),
            }),
            readProviderProjection: async projection => {
                projectedFor.push(projection.brokerMachineId);
                return runnerOpenAiProviderProjection(application, 'source-revision-1');
            },
        });
        expect(resolved).toMatchObject({
            v: 1,
            status: 'resolved',
            credentialSelectionBinding: {
                v: 1,
                resourceId: credential.resource.id,
                brokerMachineId: fallback.id,
                revision: credential.resource.revision,
            },
        });
        expect(projectedFor).toEqual([fallback.id]);

        // The frozen member stays this activation's broker: a later membership
        // edit is revalidated, never reranked onto the other member.
        await db.machinePoolMember.updateMany({
            where: { poolId: pool.id, machineId: fallback.id },
            data: { priorityTier: 2 },
        });
        const rereadEstablished = async () => await resolveRunnerCredentialSelection({
            creatorAccountId: fixture.account.id,
            activationId: fixture.request.activationId,
            request,
            authentication: presentUserAuthentication,
            signal: new AbortController().signal,
            readCurrentPresence: async () => ({ state: 'known', machineIds: new Set([fallback.id]) }),
            readPoolSourceEligibility: async () => { throw new Error('A frozen Runner selection must not re-rank its Pool'); },
            readProviderProjection: async () => { throw new Error('A frozen Runner selection must not re-project'); },
        });
        expect(await rereadEstablished()).toMatchObject({
            v: 1,
            status: 'resolved',
            credentialSelectionBinding: { brokerMachineId: fallback.id },
        });

        // Pool membership governs future selection only. Disabling the frozen
        // member must not revoke an activation whose broker was already
        // selected and reviewed.
        await db.machinePoolMember.updateMany({
            where: { poolId: pool.id, machineId: fallback.id },
            data: { enabled: false },
        });
        expect(await rereadEstablished()).toMatchObject({
            v: 1,
            status: 'resolved',
            credentialSelectionBinding: { brokerMachineId: fallback.id },
        });

        // Current Machine, resource, source and endpoint authority stay with the
        // readiness owner, which revalidates them before any effect.
    });

    // Reading a foreign custodian's Machine presence and asking their daemon
    // whether it can run a source are real effects on someone else's computer.
    // An unentitled caller must reach neither, and must not be able to tell a
    // resource that does not exist from one they simply cannot use.
    it('authorizes the named resource before it discovers a broker, and refuses missing and unauthorized alike', async () => {
        const fixture = await activationFixture();
        const created = await createEphemeralRunnerActivation({
            creatorAccountId: fixture.account.id,
            request: fixture.request,
        }, fixture.options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const installationKey = installationKeyPairFixture();
        const claim = signRunnerClaimV1({
            payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation), installationKey),
            activationSecretKey: fixture.activationKey.secretKey,
        });
        expect(await claimEphemeralRunnerActivation({
            activationId: fixture.request.activationId,
            claim,
        }, fixture.options)).toMatchObject({ status: 'claimed' });
        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.request.activationId },
            data: {
                endpointFacts: signRunnerEndpointFactsV1({
                    payload: {
                        v: 1,
                        purpose: 'happier.ephemeral-session-runner.endpoint-facts',
                        claim: claim.payload,
                        content: { t: 'plain', v: { v: 1, directory: '/work/foreign-resource', machine: {
                            host: 'runner.example.test', platform: 'linux', happyCliVersion: '0.3.0',
                            happyHomeDir: '/runner/home', homeDir: '/runner/home',
                        } } },
                    },
                    installationSecretKey: installationKey.secretKey,
                }),
            },
        });

        // A Pool-backed resource of a Team the activation creator has no
        // standing in: it exists, its revision matches, and it would rank.
        const stranger = await db.account.create({ data: { encryptionMode: 'plain', username: `stranger-${randomUUID()}` } });
        const foreign = await materializationCredentialFixture(stranger.id, `foreign-${fixture.request.activationId}`);
        const foreignPool = await db.machinePool.create({ data: {
            id: randomUUID(),
            accountId: stranger.id,
            name: 'Foreign brokers',
            members: { create: [{ machineId: foreign.brokerMachine.id, priorityTier: 0, enabled: true }] },
        } });
        await db.teamCredentialResource.update({
            where: { id: foreign.resource.id },
            data: { brokerMachineId: null, brokerPoolId: foreignPool.id },
        });

        const application = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
            endpointTemplateId: 'responses',
            protocol: 'openai-responses' as const,
        };
        const presenceReads: string[] = [];
        const eligibilityReads: string[] = [];
        const resolveFor = (selection: Readonly<{ resourceId: string; teamId: string; expectedResourceRevision: number }>) =>
            resolveRunnerCredentialSelection({
                creatorAccountId: fixture.account.id,
                activationId: fixture.request.activationId,
                request: {
                    v: 1 as const,
                    selection: {
                        kind: 'team_credential_provider_model' as const,
                        ...selection,
                        agentTargetKey: application.agentTargetKey,
                        modelId: 'gpt-5',
                        deliveryMode: 'brokered' as const,
                    },
                    application,
                    sourceRevision: 'source-revision-1',
                    plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
                },
                authentication: presentUserAuthentication,
                signal: new AbortController().signal,
                readCurrentPresence: async (custodianAccountId) => {
                    presenceReads.push(custodianAccountId);
                    return { state: 'known', machineIds: new Set([foreign.brokerMachine.id]) };
                },
                readPoolSourceEligibility: async (eligibility) => {
                    eligibilityReads.push(eligibility.resourceId);
                    return { eligibleMachineIds: new Set(eligibility.machineIds), reasons: new Map() };
                },
                readProviderProjection: async () => { throw new Error('An unauthorized selection must not project a Provider'); },
            });

        const unauthorized = await resolveFor({
            resourceId: foreign.resource.id,
            teamId: foreign.team.id,
            expectedResourceRevision: foreign.resource.revision,
        });
        const missing = await resolveFor({
            resourceId: randomUUID(),
            teamId: foreign.team.id,
            expectedResourceRevision: foreign.resource.revision,
        });
        expect(unauthorized).toEqual({ v: 1, status: 'unavailable', reason: 'access_removed' });
        expect(missing).toEqual(unauthorized);
        expect(presenceReads).toEqual([]);
        expect(eligibilityReads).toEqual([]);
        await expect(db.ephemeralRunnerActivation.findUniqueOrThrow({
            where: { id: fixture.request.activationId },
            select: { credentialSelection: true },
        })).resolves.toEqual({ credentialSelection: null });
    });

    it('authorizes current broker readiness in one read snapshot and refuses revoked activation authority', async () => {
        const fixture = await materializationFixture();
        const authorize = (custodianAccountId = fixture.resource.custodianAccountId) => authorizeRunnerBrokerReadiness({
            custodianAccountId,
            resourceId: fixture.resource.id,
            request: fixture.readiness.payload.brokerReadinessRequest,
            authentication: presentUserAuthentication,
        });
        const observed = await captureSqliteTransactionModes('EphemeralRunnerActivation', () => authorize());
        expect(observed.result).toMatchObject({ ok: true, readiness: { kind: 'available' } });
        expect({ readSnapshots: observed.readSnapshots, writeTransactions: observed.writeTransactions })
            .toEqual({ readSnapshots: 1, writeTransactions: 0 });
        await expect(authorize('another-custodian')).resolves.toBeNull();

        await db.account.update({ where: { id: fixture.account.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(authorize()).resolves.toBeNull();
        await expect(db.ephemeralRunnerActivation.findUnique({
            where: { id: fixture.activationRequest.activationId },
            select: { state: true },
        })).resolves.toEqual({ state: 'consented' });
    });

    it('rejects signed broker readiness facts that differ from the creator-reviewed application or model', async () => {
        const fixture = await materializationFixture();
        const facts = {
                v: 1,
                kind: 'provider_broker_readiness' as const,
                homeServerIdentityId: fixture.activationRequest.homeServerIdentityId,
                activationId: fixture.activationRequest.activationId,
                launchManifestCommitment: fixture.review.launchManifestCommitment,
                resourceId: fixture.review.credentialSelectionBinding.resourceId,
                agentTargetKey: 'agent:happier.agent.opencode/opencode',
                modelId: 'gpt-5',
                protocol: 'openai-responses' as const,
                initiator: {
                    installationId: fixture.claim.payload.installation.installationId,
                    endpointId: 'a'.repeat(64),
                },
                target: {
                    machineId: fixture.review.credentialSelectionBinding.brokerMachineId,
                    endpointId: 'b'.repeat(64),
                },
            } as const;
        const request = signRunnerBrokerReadinessRequestV1({
            facts,
            claim: fixture.claim,
            installationSecretKey: fixture.installationKey.secretKey,
        });

        await expect(inReadSnapshot(tx => readVerifiedRunnerBrokerReadinessInTx(tx, request))).resolves.toBeNull();

        const wrongProtocol = signRunnerBrokerReadinessRequestV1({
            facts: {
                ...facts,
                agentTargetKey: fixture.review.credentialSelectionBinding.application.agentTargetKey,
                protocol: 'openai-chat',
            },
            claim: fixture.claim,
            installationSecretKey: fixture.installationKey.secretKey,
        });
        await expect(inReadSnapshot(tx => readVerifiedRunnerBrokerReadinessInTx(tx, wrongProtocol))).resolves.toBeNull();

        const wrongModel = signRunnerBrokerReadinessRequestV1({
            facts: {
                ...facts,
                agentTargetKey: fixture.review.credentialSelectionBinding.application.agentTargetKey,
                modelId: 'substituted-model',
            },
            claim: fixture.claim,
            installationSecretKey: fixture.installationKey.secretKey,
        });
        await expect(inReadSnapshot(tx => readVerifiedRunnerBrokerReadinessInTx(tx, wrongModel))).resolves.toBeNull();
    });

    it('rejects an absent Plain Runner Machine marker before writing materialized rows', async () => {
        const fixture = await materializationFixture();
        const validRequest = materializationRequest(fixture);

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: {
                ...validRequest,
                machine: { ...validRequest.machine, dataEncryptionKey: null },
            },
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'invalid_request' });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
    });

    it('materializes the reserved plain Session atomically and returns the exact result on retry', async () => {
        const fixture = await materializationFixture();
        const request = materializationRequest(fixture);
        await db.$executeRawUnsafe(`CREATE TRIGGER fail_runner_access_key BEFORE INSERT ON "AccessKey"
            BEGIN SELECT RAISE(ABORT, 'injected Runner AccessKey failure'); END`);
        try {
            await expect(materializeEphemeralRunner({ creatorAccountId: fixture.account.id, request, authentication: presentUserAuthentication, env: process.env }))
                .rejects.toThrow();
            await expect(db.session.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
            await expect(db.machine.count({ where: { id: fixture.created.activation.machineId,
                accountId: fixture.account.id, kind: 'ephemeral_session_runner' } })).resolves.toBe(0);
            await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
            await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } }))
                .resolves.toMatchObject({ state: 'consented', sealedBootstrap: null });
        } finally {
            await db.$executeRawUnsafe('DROP TRIGGER fail_runner_access_key');
        }
        const first = await materializeEphemeralRunner({ creatorAccountId: fixture.account.id, request, authentication: presentUserAuthentication, env: process.env });
        expect(first).toEqual({ status: 'materialized', result: {
            v: 1, activationId: request.activationId,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        } });
        await expect(materializeEphemeralRunner({ creatorAccountId: fixture.account.id, request, authentication: presentUserAuthentication, env: process.env }))
            .resolves.toEqual(first);
        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: {
                ...request,
                session: {
                    ...request.session,
                    metadata: JSON.stringify({ v: 1, substitutedAfterMaterialization: true }),
                },
            },
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'conflict', reason: 'binding_mismatch' });
        await expect(db.session.count({ where: { accountId: fixture.account.id } })).resolves.toBe(1);
        await expect(db.machine.count({ where: { accountId: fixture.account.id, kind: 'ephemeral_session_runner' } })).resolves.toBe(1);
        const machine = await db.machine.findFirst({
            where: { accountId: fixture.account.id, kind: 'ephemeral_session_runner' },
        });
        if (!machine) throw new Error('Expected the materialized Runner Machine');
        expect(machine.dataEncryptionKey === null
            ? null
            : Buffer.from(machine.dataEncryptionKey).toString('base64'))
            .toBe(MACHINE_PLAIN_DATA_KEY_MARKER);
        expect(machine.runnerContentKeyBinding).toBeNull();
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(1);

        // Continue through the ordinary runtime/presence owner instead of
        // treating committed rows as completion. A Runner Session must publish
        // normally, then explicit Stop atomically makes the Session inactive
        // and revokes only its ephemeral Machine credential. The ordinary
        // Session row remains readable after the endpoint is gone.
        const presence = createSessionPublisherPresence();
        const publisherSocket = {};
        const binding = {
            accountId: fixture.account.id,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        };
        const registered = await presence.registerPublisher({
            socket: publisherSocket,
            binding,
            completeActivitySnapshot: { state: 'active', activeCount: 1 },
        });
        expect(registered.status).toBe('registered');
        const captured = await presence.captureExplicitMachineStop({ binding });
        expect(captured.status).toBe('captured');
        if (captured.status !== 'captured') throw new Error('Expected Runner publisher Stop capture');
        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toMatchObject({ status: 'closed' });
        await expect(presence.finalizeExplicitMachineStop({ target: captured.target }))
            .resolves.toEqual({ status: 'already_inactive' });
        await expect(db.session.findUnique({ where: { id: binding.sessionId } }))
            .resolves.toMatchObject({ id: binding.sessionId, active: false, archivedAt: null });
        await expect(db.machine.findUnique({ where: { id: binding.machineId } }))
            .resolves.toMatchObject({ id: binding.machineId, active: false, revokedAt: expect.any(Date) });
        await expect(db.accessKey.count({ where: binding })).resolves.toBe(0);
    });

    it.each([
        { scenario: 'temporary computer disconnected', expirePresence: false, resumed: false, stopOrdinary: false },
        { scenario: 'temporary computer presence expired', expirePresence: true, resumed: false, stopOrdinary: false },
        { scenario: 'Session resumed elsewhere before stale Stop', expirePresence: true, resumed: true, stopOrdinary: false },
        { scenario: 'ordinary computer disconnected', expirePresence: false, resumed: true, stopOrdinary: true },
    ])('handles an offline Stop when the $scenario', async ({ expirePresence, resumed, stopOrdinary }) => {
        const fixture = await materializationFixture();
        const { activationId, sessionId, machineId } = fixture.created.activation;
        const accountId = fixture.account.id;
        const binding = { accountId, sessionId, machineId };
        expect(await materializeEphemeralRunner({
            creatorAccountId: accountId, request: materializationRequest(fixture),
            authentication: presentUserAuthentication, env: process.env,
        })).toMatchObject({ status: 'materialized' });
        const projection = await readEphemeralRunnerEndpointProjection({
            activationId,
            request: signRunnerEndpointProjectionProofV1({
                payload: {
                    v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                    activationId, sessionId, machineId, creatorTokenEpoch: fixture.account.tokenEpoch,
                    launchManifestCommitment: fixture.review.launchManifestCommitment,
                },
                installationSecretKey: fixture.installationKey.secretKey,
            }),
        });
        if (projection.status !== 'materialized') throw new Error('Expected the endpoint runtime credential');
        const creatorToken = await auth.createToken(accountId, undefined,
            { signIn: { none: 'runner-stop' }, kind: 'account', authority: 'present_user' });
        const transcript = await db.sessionMessage.create({ data: {
            sessionId, seq: 1, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: 'Saved reply' } },
        } });

        await initializeServerIdentityCache();
        const app = Fastify({ logger: false });
        const closeSockets = startSocket(app.withTypeProvider<ZodTypeProvider>());
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const options = { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false };
        const runner = connectSocket(origin, { ...options, auth: {
            token: projection.runtimeToken, clientType: 'session-scoped', sessionId, machineId,
        } });
        const creator = connectSocket(origin, { ...options, auth: { token: creatorToken, clientType: 'user-scoped' } });
        const connect = (socket: typeof runner) => new Promise<void>((resolve, reject) => {
            socket.once('connect', resolve).once('connect_error', reject).connect();
        });
        try {
            await Promise.all([connect(runner), connect(creator)]);
            await expect(runner.timeout(3000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
                sessionId, mutationId: randomUUID(), snapshot: { state: 'active', activeCount: 1 },
            })).resolves.toMatchObject({ status: 'applied' });
            const disconnected = new Promise<void>(resolve => runner.once('disconnect', () => resolve()));
            runner.io.engine.close();
            await disconnected;
            if (expirePresence) {
                const session = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true, lastActiveAt: true } });
                expect(session.active).toBe(true);
                await expect(expireSessionPublisherCandidates({ candidates: [{ sessionId, observedFence: session.lastActiveAt }] }))
                    .resolves.toMatchObject([{ status: 'expired', sessionId }]);
                await expect(db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true } }))
                    .resolves.toEqual({ active: false });
            }
            await expect(db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { revokedAt: true } }))
                .resolves.toEqual({ revokedAt: null });
            expect(await db.accessKey.count({ where: binding })).toBe(1);

            let stopMachineId = machineId;
            let resumedMachineId: string | undefined;
            const turnId = randomUUID();
            if (resumed) {
                const next = await db.machine.create({ data: {
                    id: randomUUID(), accountId, installationId: randomUUID(),
                    metadata: encodePlainMachineStoredContent({ v: 1 }),
                    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
                    operationProtocolCapabilitiesRevision: 1,
                }, select: { id: true } });
                resumedMachineId = next.id;
                await db.accessKey.create({ data: { ...binding, machineId: next.id, data: 'test-access' } });
                await expect(createSessionPublisherPresence().registerPublisher({
                    socket: {}, binding: { ...binding, machineId: next.id },
                    completeActivitySnapshot: { state: 'active', activeCount: 1 },
                })).resolves.toMatchObject({ status: 'registered' });
                await expect(applySessionTurnMutation({
                    actorUserId: accountId, authentication: presentUserAuthentication,
                    mutation: { v: 1, sessionId, mutationId: randomUUID(), action: 'begin', turnId, observedAt: Date.now() },
                })).resolves.toMatchObject({ ok: true, didApply: true });
                await expect(db.session.findUniqueOrThrow({ where: { id: sessionId } })).resolves.toMatchObject({
                    active: true, runtimeMachineTarget: { machineId: next.id }, latestTurnStatus: 'in_progress',
                });
                if (stopOrdinary) stopMachineId = next.id;
            }

            const result = await creator.emitWithAck(SOCKET_RPC_EVENTS.CALL, {
                method: `${stopMachineId}:${RPC_METHODS.STOP_SESSION}`,
                params: { sessionId }, authorization: { kind: 'session.write', sessionId },
            });

            expect(result).toMatchObject({ ok: false, effectAttempted: false });
            if (resumed) {
                await expect(db.session.findUniqueOrThrow({ where: { id: sessionId } })).resolves.toMatchObject({
                    active: true, runtimeMachineTarget: { machineId: resumedMachineId },
                    latestTurnId: turnId, latestTurnStatus: 'in_progress',
                });
                expect(result).toMatchObject({ errorCode: 'target_unavailable' });
                await expect(db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { revokedAt: true } }))
                    .resolves.toEqual({ revokedAt: null });
                expect(await db.accessKey.count({ where: binding })).toBe(1);
                return;
            }
            await expect(db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { revokedAt: true } }))
                .resolves.toMatchObject({ revokedAt: expect.any(Date) });
            expect(result).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.SESSION_RUNNER_ACCESS_REVOKED });
            expect(await db.accessKey.count({ where: { machineId } })).toBe(0);
            await expect(connect(runner)).rejects.toBeInstanceOf(Error);
            await expect(db.sessionMessage.findUnique({ where: { id: transcript.id } })).resolves.toEqual(transcript);
            await expect(db.session.findUnique({ where: { id: sessionId } }))
                .resolves.toMatchObject({ active: false, archivedAt: null });
        } finally {
            creator.disconnect();
            runner.disconnect();
            await closeSockets();
            await app.close();
        }
    });

    it('acknowledges exact readiness after its lost response races materialization through the real endpoint client', async () => {
        // Load the real CLI client at runtime without pulling CLI source and its
        // private path aliases into the server TypeScript program.
        const controlClientPath = '../../../../cli/src/ephemeralRunner/controlClient';
        const { createEphemeralRunnerHttpControlConnection, EphemeralRunnerControlHttpError } =
            await import(controlClientPath) as RunnerControlClientFixtureModule;
        const fixture = await materializationFixture();
        const activationId = fixture.activationRequest.activationId;
        const app = await activationRouteApp();
        const readinessStatuses: number[] = [];
        const connection = createEphemeralRunnerHttpControlConnection({
            activationId,
            pollIntervalMs: 0,
            createProjectionProof: () => signRunnerEndpointProjectionProofV1({
                payload: {
                    v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                    activationId, sessionId: fixture.created.activation.sessionId,
                    machineId: fixture.created.activation.machineId,
                    creatorTokenEpoch: fixture.account.tokenEpoch,
                    launchManifestCommitment: fixture.review.launchManifestCommitment,
                },
                installationSecretKey: fixture.installationKey.secretKey,
            }),
            // HTTP delivery is the boundary: all schemas, signatures, routes,
            // row owners and the endpoint's retry logic remain real.
            request: async (path, init) => {
                const method = init.method;
                if (method !== 'PUT' && method !== 'POST' && method !== 'DELETE') throw new Error('Unexpected endpoint method');
                if (typeof init.body !== 'string') throw new Error('Expected endpoint JSON body');
                const response = await app.inject({
                    method, url: path, headers: { 'content-type': 'application/json' }, payload: init.body,
                });
                if (path.endsWith('/readiness')) {
                    readinessStatuses.push(response.statusCode);
                    if (readinessStatuses.length === 1) {
                        expect(response.statusCode).toBe(200);
                        expect(await materializeEphemeralRunner({
                            creatorAccountId: fixture.account.id, request: materializationRequest(fixture),
                            authentication: presentUserAuthentication, env: process.env,
                        })).toMatchObject({ status: 'materialized' });
                        throw new Error('Response lost after the readiness commit');
                    }
                }
                if (response.statusCode >= 400) throw new EphemeralRunnerControlHttpError(response.statusCode);
                return response.json();
            },
        });
        try {
            await expect(connection.submitReadiness({ readiness: fixture.readiness, signal: new AbortController().signal }))
                .resolves.toBeUndefined();
            expect(readinessStatuses).toEqual([200, 200]);
            await expect(connection.waitForMaterialization({
                launchManifestCommitment: fixture.review.launchManifestCommitment,
                signal: new AbortController().signal,
            })).resolves.toMatchObject({ status: 'materialized', sealedBootstrap: 'sealed-bootstrap-materialize' });
            const differentReadiness = signRunnerReadinessV1({
                payload: {
                    ...fixture.readiness.payload,
                    installation: { ...fixture.readiness.payload.installation, agentRuntimeId: 'different-runtime' },
                },
                installationSecretKey: fixture.installationKey.secretKey,
            });
            await expect(storeRunnerActivationReadiness({ activationId, readiness: differentReadiness }))
                .resolves.toEqual({ status: 'conflict' });
            await expect(connection.decline({ claim: fixture.claim, signal: new AbortController().signal }))
                .resolves.toEqual({ status: 'unavailable', reason: 'already_materialized' });

            await inTx(tx => revokeMaterializedEphemeralRunnerBindingInTx(tx, {
                accountId: fixture.account.id, sessionId: fixture.created.activation.sessionId,
                machineId: fixture.created.activation.machineId,
            }));
            await expect(storeRunnerActivationReadiness({ activationId, readiness: fixture.readiness }))
                .resolves.toEqual({ status: 'unavailable' });
            await expect(connection.waitForMaterialization({
                launchManifestCommitment: fixture.review.launchManifestCommitment,
                signal: new AbortController().signal,
            })).rejects.toThrow('runner_projection_unavailable:not_materialized');
        } finally {
            await connection.close();
            await app.close();
        }
    });

    it('does not acknowledge materialized readiness after creator credential revocation', async () => {
        const fixture = await materializationFixture();
        expect(await materializeEphemeralRunner({
            creatorAccountId: fixture.account.id, request: materializationRequest(fixture),
            authentication: presentUserAuthentication, env: process.env,
        })).toMatchObject({ status: 'materialized' });
        await db.account.update({ where: { id: fixture.account.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(storeRunnerActivationReadiness({
            activationId: fixture.activationRequest.activationId, readiness: fixture.readiness,
        })).resolves.toEqual({ status: 'unavailable' });
    });

    it('serializes creator cancellation against materialization without partial resources', async () => {
        const fixture = await materializationFixture();
        const request = materializationRequest(fixture);
        const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = await activationRouteApp();
        try {
            const [canceled, materialized] = await Promise.all([
                app.inject({
                    method: 'DELETE',
                    url: `/v1/ephemeral-runners/activations/${request.activationId}`,
                    headers: { authorization: `Bearer ${token}` },
                }),
                materializeEphemeralRunner({
                    creatorAccountId: fixture.account.id,
                    request,
                    authentication: presentUserAuthentication,
                    env: process.env,
                }),
            ]);
            expect(canceled.statusCode).toBe(200);
            const activation = await db.ephemeralRunnerActivation.findUniqueOrThrow({ where: { id: request.activationId } });
            const resources = await Promise.all([
                db.session.count({ where: { id: fixture.created.activation.sessionId } }),
                db.machine.count({ where: { id: fixture.created.activation.machineId } }),
                db.accessKey.count({ where: {
                    accountId: fixture.account.id,
                    sessionId: fixture.created.activation.sessionId,
                    machineId: fixture.created.activation.machineId,
                } }),
            ]);
            if (activation.state === 'materialized') {
                expect(materialized).toMatchObject({ status: 'materialized' });
                expect(canceled.json()).toMatchObject({ state: 'materialized', closeReason: null });
                expect(resources).toEqual([1, 1, 1]);
            } else {
                expect(activation).toMatchObject({ state: 'closed', closeReason: 'canceled' });
                expect(materialized).toEqual({ status: 'unavailable', reason: 'activation_closed' });
                expect(canceled.json()).toMatchObject({ state: 'closed', closeReason: 'canceled' });
                expect(resources).toEqual([0, 0, 0]);
            }
        } finally {
            await app.close();
        }
    });

    it('admits only the rotated creator recipient when creating a Runner activation', async () => {
        const fixture = await activationFixture('e2ee', { enrolled: false });
        const rotated = await createRotatedE2eeAccount({ existingAccountId: fixture.account.id });
        const other = await createRotatedE2eeAccount({ seed: 56 });
        const homeId = await getOrCreateServerIdentityId();
        const [current, otherCurrent] = [await readRunnerCreatorRecipient(rotated.accountId), await readRunnerCreatorRecipient(other.accountId)];
        if (current.status !== 'ready' || otherCurrent.status !== 'ready') throw new Error('Expected both rotated recipients');
        const recipient = current.endpointFactsRecipient;
        const substituted = otherCurrent.endpointFactsRecipient;
        expect(recipient).toMatchObject({ mode: 'e2ee', accountRecipient: { signedXWingRecipient: { binding: {
            v: 2, homeId, accountId: rotated.accountId, xWingDraft11Pk: encodeBase64(rotated.currentRecipient.publicKey, 'base64url'),
        } } } });
        const request = { ...fixture.request, homeServerIdentityId: homeId, endpointFactsRecipient: recipient };
        const options = { ...fixture.options, homeServerIdentityId: homeId };
        expect(await createEphemeralRunnerActivation({ creatorAccountId: rotated.accountId, request: {
            ...request, endpointFactsRecipient: { ...substituted, creatorAccountId: rotated.accountId },
        } }, options)).toMatchObject({ status: 'recipient_mismatch' });
        expect(await createEphemeralRunnerActivation({ creatorAccountId: rotated.accountId, request: {
            ...request, endpointFactsRecipient: fixture.request.endpointFactsRecipient,
        } }, options)).toMatchObject({ status: 'recipient_mismatch' });
        const created = await createEphemeralRunnerActivation({ creatorAccountId: rotated.accountId, request }, options);
        expect(created).toMatchObject({ status: 'created', activation: { endpointFactsRecipient: recipient } });
        if (created.status !== 'created') throw new Error('Expected the rotated Runner activation');
        const binding = runnerActivationProjectionBindingV1(created.activation);
        const installation = installationKeyPairFixture();
        const claim = signRunnerClaimV1({
            payload: runnerClaimPayload(binding, installation), activationSecretKey: fixture.activationKey.secretKey,
        });
        expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)).toMatchObject({ status: 'claimed' });
        const factsContent = {
            v: 1, directory: '/work/rotated-runner',
            machine: { host: 'runner', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/runner/home', homeDir: '/endpoint/home' },
        };
        const context = createRunnerEndpointFactsBoxContextV1(binding);
        const envelope = sealXWingBoxV1({
            plaintext: new TextEncoder().encode(JSON.stringify(factsContent)), recipientPublicKey: rotated.currentRecipient.publicKey,
            purpose: 'runner-endpoint-facts', context, kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
        });
        const endpointFacts = signRunnerEndpointFactsV1({
            payload: { v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-facts', claim: claim.payload,
                content: { t: 'encrypted', c: encodeBase64(envelope, 'base64url') } },
            installationSecretKey: installation.secretKey,
        });
        expect(await storeRunnerEndpointFacts({ activationId: request.activationId, endpointFacts }, options)).toMatchObject({ status: 'stored' });
        const projected = await readEphemeralRunnerActivation({ creatorAccountId: rotated.accountId, activationId: request.activationId });
        expect(projected?.endpointFacts).toEqual({ status: 'available', facts: endpointFacts });
        const opened = await openXWingBoxV1WithPortableKem({
            envelope, recipient: rotated.currentRecipient, purpose: 'runner-endpoint-facts', context,
        });
        expect(opened && JSON.parse(new TextDecoder().decode(opened))).toEqual(factsContent);
    });

    it('materializes initial access for another Account through the canonical Session audience', async () => {
        const fixture = await materializationFixture('plain');
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: fixture.team.id, accountId: viewer.id, role: 'member' } });
        const baseRequest = materializationRequest(fixture);
        const request = { ...baseRequest, session: { ...baseRequest.session, initialAccess: { grants: [{
            subject: { kind: 'account' as const, accountId: viewer.id }, accessLevel: 'view' as const,
            canApprovePermissions: false,
        }] } } };
        expect(await materializeEphemeralRunner({ creatorAccountId: fixture.account.id, request,
            authentication: presentUserAuthentication, env: process.env })).toMatchObject({ status: 'materialized' });
        expect(await db.sessionGrant.findFirst({ where: { principalKind: 'account',
            sessionId: fixture.created.activation.sessionId, accountId: viewer.id,
        } })).toMatchObject({ accessLevel: 'view' });
        expect(await db.accountChange.findFirst({ where: { accountId: viewer.id,
            kind: 'session', entityId: fixture.created.activation.sessionId } })).toMatchObject({ accountId: viewer.id });
    });

    async function protectedBirth(fixture: Awaited<ReturnType<typeof materializationFixture>>) {
        const { enrolledCreator } = fixture;
        if (!enrolledCreator) throw new Error('Expected an enrolled creator');
        const accountId = fixture.account.id;
        const activation = fixture.created.activation;
        expect(await getOrCreateServerIdentityId()).toBe(activation.homeServerIdentityId);
        const enrolled = { enrollment: enrolledCreator.enrollment };
        const xWing = enrolledCreator.xWing;
        const recipient = projectVerifiedOtherResourceRecipientV1(enrolled.enrollment.binding);
        const sessionKey = tweetnacl.randomBytes(32);
        const { request: baseRequest, accountRecipientAdmission } = await protectedMaterializationRequest(fixture, recipient, sessionKey);
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            material: enrolledCreator.material, writePolicy: enrolledCreator.writePolicy,
            ownerMetadata: { v: 1, sessionId: activation.sessionId },
            randomBytes: tweetnacl.randomBytes,
        });
        const request = { ...baseRequest, session: { ...baseRequest.session, ownerMetadata } };
        const submit = (body: unknown) => materializeEphemeralRunner({ creatorAccountId: accountId, request: body,
            authentication: presentUserAuthentication, env: process.env });
        const verifyUncommitted = async () => {
            await expect(db.sessionDataKeyEnvelope.count({ where: { sessionId: activation.sessionId } })).resolves.toBe(0);
            await expect(db.session.count({ where: { id: activation.sessionId } })).resolves.toBe(0);
            await expect(db.machine.count({ where: { id: activation.machineId } })).resolves.toBe(0);
            await expect(db.accessKey.count({ where: { sessionId: activation.sessionId } })).resolves.toBe(0);
            await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: activation.activationId } }))
                .resolves.toMatchObject({ state: 'consented', sealedBootstrap: null });
        };
        return { accountId, activation, enrolled, request, submit, verifyUncommitted, accountRecipientAdmission, xWing, sessionKey };
    }

    async function materializationRequestForCurrentWriter(fixture: Awaited<ReturnType<typeof materializationFixture>>) {
        return fixture.mode === 'e2ee'
            ? (await protectedBirth(fixture)).request
            : materializationRequest(fixture);
    }

    it.each([
        ['Session row', 'AFTER INSERT ON "Session"'],
        ['owner DEK tuple', 'AFTER INSERT ON "SessionDataKeyEnvelope"'],
        ['owner read state', 'AFTER INSERT ON "AccountSessionReadState"'],
        ['required Team access', `AFTER INSERT ON "SessionShare" WHEN NEW."principalKind" = 'team'`],
        ['Session publication', 'AFTER INSERT ON "AccountChange" WHEN NEW."kind" = \'session\''],
        ['Runner Machine', 'AFTER INSERT ON "Machine" WHEN NEW."kind" = \'ephemeral_session_runner\''],
        ['Machine publication', 'AFTER INSERT ON "AccountChange" WHEN NEW."kind" = \'machine\''],
        ['AccessKey tuple', 'AFTER INSERT ON "AccessKey"'],
        ['activation transition', 'AFTER UPDATE OF "state" ON "EphemeralRunnerActivation" WHEN NEW."state" = \'materialized\''],
    ] as const)('rolls the complete materialization tuple back after an injected %s mutation failure', async (boundary, triggerTarget) => {
        const teamAudience = boundary === 'required Team access';
        const fixture = await materializationFixture(teamAudience ? 'plain' : 'e2ee');
        const baseRequest = await materializationRequestForCurrentWriter(fixture);
        const request = teamAudience ? {
            ...baseRequest,
            session: { ...baseRequest.session, primaryTeamId: fixture.team.id },
        } : baseRequest;
        if (teamAudience) await db.team.update({ where: { id: fixture.team.id }, data: { sessionCreationPolicy: 'team_required' } });
        const triggerName = `fail_runner_boundary_${randomUUID().replace(/-/g, '_')}`;
        await db.$executeRawUnsafe(`CREATE TRIGGER "${triggerName}" ${triggerTarget}
            BEGIN SELECT RAISE(ABORT, 'injected Runner materialization boundary failure'); END`);
        try {
            await expect(materializeEphemeralRunner({
                creatorAccountId: fixture.account.id,
                request,
                authentication: presentUserAuthentication,
                env: process.env,
            })).rejects.toThrow();
        } finally {
            await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${triggerName}"`);
        }

        const binding = {
            accountId: fixture.account.id,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        };
        await expect(db.session.count({ where: { id: binding.sessionId } })).resolves.toBe(0);
        await expect(db.sessionDataKeyEnvelope.count({ where: { sessionId: binding.sessionId } })).resolves.toBe(0);
        await expect(db.accountSessionReadState.count({ where: { sessionId: binding.sessionId } })).resolves.toBe(0);
        await expect(db.sessionGrant.count({ where: { principalKind: 'team', sessionId: binding.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: binding.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: binding })).resolves.toBe(0);
        await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } }))
            .resolves.toMatchObject({ state: 'consented', sealedBootstrap: null });
    });

    it('will only persist a current Account-keyed activation verifier after rotation', async () => {
        await materializationFixture('e2ee', false, true);
    });

    it('refuses an E2EE materialization with no Session owner envelope, before any row exists', async () => {
        const fixture = await materializationFixture('e2ee');
        const baseRequest = materializationRequest(fixture);

        // Runner bootstrap always mints a fresh Session key, so no legitimate
        // Runner producer can ask for E2EE without its owner envelope. Admitting
        // it would create a Session whose transcript nobody can ever read.
        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: { ...baseRequest, session: { ...baseRequest.session, dataEncryptionKey: null } },
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'invalid_request' });

        const binding = {
            accountId: fixture.account.id,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        };
        await expect(db.session.count({ where: { id: binding.sessionId } })).resolves.toBe(0);
        await expect(db.sessionDataKeyEnvelope.count({ where: { sessionId: binding.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: binding.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: binding })).resolves.toBe(0);

        // The released Plain keyless path is untouched.
        const plain = await materializationFixture();
        await expect(materializeEphemeralRunner({
            creatorAccountId: plain.account.id,
            request: materializationRequest(plain),
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toMatchObject({ status: 'materialized' });
    });

    it('answers a constructor refusal with a typed conflict instead of an unexpected failure', async () => {
        const fixture = await materializationFixture('e2ee');
        const baseRequest = await materializationRequestForCurrentWriter(fixture);

        // The folder was reviewed but removed before the endpoint submitted. The
        // shared constructor throws that refusal so its own transaction rolls
        // back; the Runner route must classify it, not surface it as a 500.
        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: {
                ...baseRequest,
                session: {
                    ...baseRequest.session,
                    organizationPlacement: { folderId: '00000000-0000-4000-8000-0000000000f0', tagIds: [] },
                },
            },
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'conflict', reason: 'session_create_rejected' });

        const binding = {
            accountId: fixture.account.id,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        };
        await expect(db.session.count({ where: { id: binding.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: binding.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: binding })).resolves.toBe(0);
    });

    it('answers a constructor refusal with its typed conflict through the materialization route', async () => {
        const fixture = await materializationFixture();
        const baseRequest = materializationRequest(fixture);
        const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: 'runner-materialization' }, kind: 'account', authority: 'present_user' });
        const app = await activationRouteApp();
        try {
            // The folder was reviewed but removed before the endpoint submitted.
            const response = await app.inject({
                method: 'PUT',
                url: `/v1/ephemeral-runners/activations/${baseRequest.activationId}/session`,
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    ...baseRequest,
                    session: {
                        ...baseRequest.session,
                        organizationPlacement: { folderId: '00000000-0000-4000-8000-0000000000f0', tagIds: [] },
                    },
                },
            });
            expect(response.json()).toEqual({ status: 'conflict', reason: 'session_create_rejected' });
            expect(response.statusCode).toBe(200);
        } finally {
            await app.close();
        }

        const binding = {
            accountId: fixture.account.id,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        };
        await expect(db.session.count({ where: { id: binding.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: binding.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: binding })).resolves.toBe(0);
    });

    it('materializes the canonical team_required edit grant without permission delegation', async () => {
        const fixture = await materializationFixture('plain');
        await db.team.update({
            where: { id: fixture.team.id },
            data: { sessionCreationPolicy: 'team_required' },
        });
        const baseRequest = materializationRequest(fixture);
        const request = {
            ...baseRequest,
            session: { ...baseRequest.session, primaryTeamId: fixture.team.id },
        };

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request,
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toMatchObject({ status: 'materialized' });
        await expect(db.sessionGrant.findUniqueOrThrow({
            where: { principalKind: 'team',
                sessionId_teamId: {
                    sessionId: fixture.created.activation.sessionId,
                    teamId: fixture.team.id,
                },
            },
        })).resolves.toMatchObject({
            accessLevel: 'edit',
            canApprovePermissions: false,
            requiredByTeamPolicy: true,
        });
    });

    it('discloses a published review to the proof the endpoint can actually sign, and never a materialized secret', async () => {
        const fixture = await materializationFixture();
        const activationId = fixture.activationRequest.activationId;
        const proof = (launchManifestCommitment: string | null) => signRunnerEndpointProjectionProofV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                activationId,
                sessionId: fixture.created.activation.sessionId,
                machineId: fixture.created.activation.machineId,
                launchManifestCommitment,
                creatorTokenEpoch: fixture.account.tokenEpoch,
            },
            installationSecretKey: fixture.installationKey.secretKey,
        });

        // The endpoint learns the commitment only by opening the sealed manifest
        // carried inside this very response, so its first poll after the creator
        // publishes a review necessarily carries none.
        await db.ephemeralRunnerActivation.update({ where: { id: activationId }, data: { state: 'claimed', consent: null, readiness: null } });
        const discovered = await readEphemeralRunnerEndpointProjection({ activationId, request: proof(null) });
        expect(discovered).toMatchObject({ status: 'pending' });
        if (discovered.status !== 'pending') throw new Error('Expected a pending Runner endpoint projection');
        expect(discovered.activation.review).not.toBeNull();
        await expect(readEphemeralRunnerEndpointProjection({
            activationId,
            request: proof(encodeBase64(new Uint8Array(32).fill(7), 'base64url')),
        })).resolves.toEqual({ status: 'conflict', reason: 'proof_mismatch' });

        // Once the endpoint has consented it knows the commitment, so the exact
        // commitment is mandatory again for every later disclosure.
        expect(await storeRunnerActivationConsent({ activationId, consent: fixture.consent })).toMatchObject({ status: 'stored' });
        expect(await storeRunnerActivationReadiness({ activationId, readiness: fixture.readiness })).toMatchObject({ status: 'stored' });
        await expect(readEphemeralRunnerEndpointProjection({ activationId, request: proof(null) }))
            .resolves.toEqual({ status: 'conflict', reason: 'proof_mismatch' });

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: materializationRequest(fixture),
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toMatchObject({ status: 'materialized' });
        await expect(readEphemeralRunnerEndpointProjection({ activationId, request: proof(null) }))
            .resolves.toEqual({ status: 'conflict', reason: 'proof_mismatch' });
        await expect(readEphemeralRunnerEndpointProjection({
            activationId,
            request: proof(fixture.review.launchManifestCommitment),
        })).resolves.toMatchObject({ status: 'materialized' });
    });

    it('materializes restricted Team work only from the exact explicitly authorized activation snapshot', async () => {
        const authorized = await materializationFixture('e2ee', true);
        await expect(materializeEphemeralRunner({
            creatorAccountId: authorized.account.id,
            request: await materializationRequestForCurrentWriter(authorized),
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toMatchObject({ status: 'materialized' });
        const projection = await readEphemeralRunnerEndpointProjection({
            activationId: authorized.activationRequest.activationId,
            request: signRunnerEndpointProjectionProofV1({
                payload: {
                    v: 1,
                    purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                    activationId: authorized.activationRequest.activationId,
                    sessionId: authorized.created.activation.sessionId,
                    machineId: authorized.created.activation.machineId,
                    launchManifestCommitment: authorized.review.launchManifestCommitment,
                    creatorTokenEpoch: authorized.account.tokenEpoch,
                },
                installationSecretKey: authorized.installationKey.secretKey,
            }),
        });
        expect(projection).toMatchObject({ status: 'materialized' });
        if (projection.status !== 'materialized') throw new Error('Expected materialized Runner endpoint projection');
        await expect(auth.verifyToken(projection.runtimeToken)).resolves.toMatchObject({
            authTokenKind: 'ephemeral_session_runner',
            authority: 'session_runtime',
            authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            ephemeralSessionRunnerPrincipal: {
                activationId: authorized.activationRequest.activationId,
                sessionId: authorized.created.activation.sessionId,
                machineId: authorized.created.activation.machineId,
                installationId: authorized.claim.payload.installation.installationId,
            },
        });
        await db.ephemeralRunnerActivation.update({
            where: { id: authorized.activationRequest.activationId },
            data: { authenticationEvidence: {
                v: 1,
                evidence: [{ kind: 'home_method', methodId: 'email_password' }],
            } },
        });
        const personalOnlyProjection = await readEphemeralRunnerEndpointProjection({
            activationId: authorized.activationRequest.activationId,
            request: signRunnerEndpointProjectionProofV1({
                payload: {
                    v: 1,
                    purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                    activationId: authorized.activationRequest.activationId,
                    sessionId: authorized.created.activation.sessionId,
                    machineId: authorized.created.activation.machineId,
                    launchManifestCommitment: authorized.review.launchManifestCommitment,
                    creatorTokenEpoch: authorized.account.tokenEpoch,
                },
                installationSecretKey: authorized.installationKey.secretKey,
            }),
        });
        expect(personalOnlyProjection).toMatchObject({ status: 'materialized' });
        if (personalOnlyProjection.status !== 'materialized') throw new Error('Expected personal-only Runner endpoint projection');
        await expect(auth.verifyToken(personalOnlyProjection.runtimeToken)).resolves.not.toHaveProperty('authenticationEvidence');

        const omitted = await materializationFixture();
        await db.team.update({ where: { id: omitted.team.id }, data: { authenticationPolicy: {
            v: 1,
            mode: 'restricted',
            accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        await expect(materializeEphemeralRunner({
            creatorAccountId: omitted.account.id,
            request: materializationRequest(omitted),
            authentication: {
                ...presentUserAuthentication,
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
            env: process.env,
        })).resolves.toEqual({ status: 'conflict', reason: 'binding_mismatch' });
        await expect(db.session.count({ where: { id: omitted.created.activation.sessionId } })).resolves.toBe(0);
    });

    it.each([
        ['resource revision', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.teamCredentialResource.update({ where: { id: fixture.resource.id }, data: { revision: { increment: 1 } } });
        }],
        ['creator entitlement', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.teamMembership.deleteMany({ where: { teamId: fixture.team.id, accountId: fixture.account.id } });
        }],
        ['source currentness', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.teamCredentialResource.update({ where: { id: fixture.resource.id }, data: { sourceBindingJson: '{}' } });
        }],
        ['broker Machine lifetime', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.machine.update({ where: { id: fixture.brokerMachine.id }, data: { revokedAt: new Date() } });
        }],
        ['broker capability', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.machine.update({ where: { id: fixture.brokerMachine.id }, data: {
                operationProtocolCapabilities: {
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: fixture.brokerEndpointId },
                },
                operationProtocolCapabilitiesRevision: { increment: 1 },
            } });
        }],
        ['broker endpoint identity', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.machine.update({ where: { id: fixture.brokerMachine.id }, data: {
                operationProtocolCapabilities: {
                    providerBrokerIngress: { protocolVersions: [1] },
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: 'c'.repeat(64) },
                },
                operationProtocolCapabilitiesRevision: { increment: 1 },
            } });
        }],
    ] as const)('reports a reviewed binding conflict for changed %s before writing any materialized rows', async (_name, change) => {
        const fixture = await materializationFixture();
        const request = materializationRequest(fixture);
        await change(fixture);

        const app = await activationRouteApp();
        try {
            const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const response = await app.inject({
                method: 'PUT',
                url: `/v1/ephemeral-runners/activations/${request.activationId}/session`,
                headers: { authorization: `Bearer ${token}` },
                payload: request,
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ status: 'conflict', reason: 'binding_mismatch' });
        } finally {
            await app.close();
        }
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: {
            accountId: fixture.account.id,
            sessionId: fixture.created.activation.sessionId,
            machineId: fixture.created.activation.machineId,
        } })).resolves.toBe(0);
        await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } }))
            .resolves.toMatchObject({ state: 'consented', sealedBootstrap: null });
    });

    it('can retry the same reviewed binding after its credential reconnects', async () => {
        const { createQualifiedConnectedAccountIdentityDigest, createQualifiedConnectedAccountServiceDigest } =
            await import('@/app/api/routes/connect/qualifiedConnectedAccounts/identity');
        const { createConnectedServiceCredentialRevision } = await import('@/app/api/routes/connect/credentials/credentialRevision');
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const account = { service, accountId: 'runner-reconnect' };
        const metadata = { v: 4, storage: 'stored_envelope_v1', credentialRevision: createConnectedServiceCredentialRevision(), values: {} };
        const fixture = await materializationFixture('plain', false, false, undefined, undefined, async resource => {
            const credential = await db.serviceAccountToken.create({ data: {
                accountId: resource.custodianAccountId, servicePluginId: service.pluginId, serviceLocalId: service.localId,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service), connectedAccountId: account.accountId,
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account), authenticationModeId: 'api-key',
                token: Buffer.from('constructed-test-credential'), metadata,
            } });
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { sourceBindingJson: JSON.stringify({
                v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: credential.id,
            }) } });
        });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: fixture.account.id } });
        const request = materializationRequest(fixture);
        const sessionId = fixture.created.activation.sessionId;
        const app = await activationRouteApp();
        try {
            const token = await auth.createToken(fixture.account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const submit = () => app.inject({
                method: 'PUT', url: `/v1/ephemeral-runners/activations/${request.activationId}/session`,
                headers: { authorization: `Bearer ${token}` }, payload: request,
            });
            await db.serviceAccountToken.update({ where: { id: credential.id }, data: {
                metadata: { ...metadata, health: { v: 1, status: 'needs_reauth', reconnectRequired: true } },
            } });
            expect((await submit()).json()).toEqual({ status: 'unavailable', reason: 'readiness_required' });
            await expect(db.session.count({ where: { id: sessionId } })).resolves.toBe(0);

            await db.serviceAccountToken.update({ where: { id: credential.id }, data: { metadata } });
            const recovered = (await submit()).json();
            expect(recovered).toMatchObject({ status: 'materialized', result: { activationId: request.activationId, sessionId } });
            expect((await submit()).json()).toEqual(recovered);
            await expect(db.session.count({ where: { accountId: fixture.account.id } })).resolves.toBe(1);
        } finally {
            await app.close();
        }
    });

    describe('protected Runner birth', () => {
        it('materializes an activation with its current Account recipient as the only initial DEK recipient', async () => {
            const { accountId, activation, enrolled, request, submit, xWing, sessionKey } = await protectedBirth(await materializationFixture('e2ee'));
            await expect(readEphemeralRunnerActivation({ creatorAccountId: accountId, activationId: activation.activationId }))
                .resolves.toMatchObject({ endpointFactsRecipient: { accountRecipient: { signedXWingRecipient: enrolled.enrollment,
                    recipientEd25519Pk: enrolled.enrollment.binding.ed25519Pk } } });
            const expected = { status: 'materialized', result: { v: 1, activationId: activation.activationId,
                sessionId: activation.sessionId, machineId: activation.machineId } };
            await expect(submit(request)).resolves.toEqual(expected);
            await expect(submit(request)).resolves.toEqual(expected);
            const stored = await db.sessionDataKeyEnvelope.findMany({ where: { sessionId: activation.sessionId } });
            expect(stored.map(row => row.recipientAccountId)).toEqual([accountId]);
            const machine = await db.machine.findUniqueOrThrow({ where: { id: activation.machineId } });
            const kem = await loadXWingDraft11();
            expect(await openEncryptedDataKeyEnvelopeV1({ envelope: stored[0]!.encryptedDataKey, purpose: 'session', recipient: xWing, kem })).toEqual(sessionKey);
            const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(Buffer.from(machine.dataEncryptionKey!).toString('base64'));
            expect(envelope && await openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'machine', recipient: xWing, kem })).toEqual(RUNNER_MACHINE_CONTENT_KEY);
        });

        it('refuses an otherwise valid recipient signature replayed from a different activation', async () => {
            const { request, submit, verifyUncommitted, accountRecipientAdmission } = await protectedBirth(await materializationFixture('e2ee'));
            await expect(submit({ ...request, accountRecipientAdmission: accountRecipientAdmission(randomUUID()) }))
                .resolves.toEqual({ status: 'conflict', reason: 'binding_mismatch' });
            await verifyUncommitted();
        });

        it('materializes a protected encrypted Runner Session in its Team and lets its intended readers reopen it', async () => {
            const fixture = await materializationFixture('e2ee');
            const { accountId, activation, request, submit, sessionKey } = await protectedBirth(fixture);
            const { sessionId, homeServerIdentityId: homeId } = activation;
            const direct = await createRotatedE2eeAccount();
            const teammate = await createRotatedE2eeAccount();
            const outsider = await db.account.create({ data: {
                encryptionMode: 'e2ee', ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey),
            } });
            await db.userRelationship.create({ data: { fromUserId: accountId, toUserId: direct.accountId, status: 'friend' } });
            await db.teamMembership.create({ data: { teamId: fixture.team.id, accountId: teammate.accountId, role: 'member' } });

            const fields = {
                primaryTeamId: fixture.team.id,
                initialAccess: { grants: [
                    { subject: { kind: 'account', accountId: direct.accountId }, accessLevel: 'view', canApprovePermissions: false },
                    { subject: { kind: 'team', teamId: fixture.team.id }, accessLevel: 'view', canApprovePermissions: false },
                ] },
            } satisfies Parameters<typeof materializeSessionInitialAccessCreateFields>[0]['fields'];
            const metadata = addSessionInitialAccessShareStatement({ v: 1 }, fields, 'e2ee');
            const storedMetadata = encodeBase64(await sealSessionDataKeyBundleV0(metadata, sessionKey), 'base64');
            const headers = (id: string) => ({ ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': id });
            const envelopeUrl = `/v2/sessions/${sessionId}/data-key/envelopes`;

            await withAuthenticatedTestApp(app => {
                registerSessionAccessGrantRoutes(app);
                registerSessionDataKeyEnvelopeRoutes(app);
            }, async app => {
                const access = await materializeSessionInitialAccessCreateFields({
                    fields, sessionEncryptionMode: 'e2ee', sessionDataKey: sessionKey, homeId, randomBytes: tweetnacl.randomBytes,
                    readRecipient: async recipientAccountId => {
                        const prepared = await app.inject({
                            method: 'POST', url: '/v2/sessions/access-grants/prepare-initial-recipient', headers: headers(accountId),
                            payload: { recipientAccountId, primaryTeamId: fields.primaryTeamId },
                        });
                        expect(prepared.statusCode, prepared.body).toBe(200);
                        return prepared.json();
                    },
                });
                await expect(submit({ ...request, session: { ...request.session, ...access, metadata: storedMetadata } }))
                    .resolves.toMatchObject({ status: 'materialized' });

                const response = await app.inject({ method: 'GET', url: envelopeUrl, headers: headers(accountId) });
                expect(response.statusCode, response.body).toBe(200);
                const page = SessionDataKeyEnvelopePageV1Schema.parse(response.json());
                const item = page.status === 'required' && page.items.find(row => row.recipientAccountId === teammate.accountId);
                if (!item) throw new Error('Missing Team recipient preparation');
                const sealed = await sealSessionDataKeyEnvelopeItemV1({
                    item, actor: null, homeId, sessionDataKey: sessionKey, randomBytes: tweetnacl.randomBytes,
                });
                if (sealed.kind !== 'prepared') throw new Error(`Team reader key preparation returned ${sealed.kind}`);
                const patched = await app.inject({ method: 'PATCH', url: envelopeUrl, headers: headers(accountId),
                    payload: { entries: [sealed.entry] } });
                expect(patched.statusCode, patched.body).toBe(200);
                expect(patched.json()).toEqual({ appliedCount: 1 });
            });

            // Reopen from the stored Session through the normal read route in a fresh app.
            await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                const read = async (id: string) => {
                    const response = await app.inject({
                        method: 'POST', url: '/v2/sessions/read-batch', headers: headers(id),
                        payload: { sessionIds: [sessionId], accessProjectionVersion: 1,
                            includeSnapshot: true, includeMessages: false, includeTurns: false },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return SessionReadBatchResponseV1Schema.parse(response.json()).results[0]?.detail;
                };
                const kem = await loadXWingDraft11();
                for (const reader of [direct, teammate]) {
                    const detail = await read(reader.accountId);
                    if (detail?.status !== 200 || !detail.body.session.dataEncryptionKey || !detail.body.session.metadata) {
                        throw new Error('Missing reader Session content');
                    }
                    const key = openEncryptedDataKeyEnvelopeV1({
                        envelope: decodeBase64(detail.body.session.dataEncryptionKey, 'base64'),
                        purpose: 'session', recipient: reader.currentRecipient, kem,
                    });
                    if (!key) throw new Error('Could not open Session key with reader credentials');
                    expect(await openSessionDataKeyBundleV0(decodeBase64(detail.body.session.metadata, 'base64'), key))
                        .toEqual({ status: 'authenticated', value: metadata });
                }
                expect(await read(outsider.id)).toMatchObject({ status: 404 });
            });
        });

        it('rolls back the admitted recipient and paired resources if the materialization fence loses', async () => {
            const { request, submit, verifyUncommitted } = await protectedBirth(await materializationFixture('e2ee'));
            await db.$executeRawUnsafe(`CREATE TRIGGER fail_protected_runner_fence BEFORE UPDATE OF state ON "EphemeralRunnerActivation"
                WHEN NEW.state = 'materialized' BEGIN SELECT RAISE(IGNORE); END`);
            try {
                await expect(submit(request)).resolves.toEqual({ status: 'conflict', reason: 'binding_mismatch' });
                await verifyUncommitted();
            } finally {
                await db.$executeRawUnsafe('DROP TRIGGER fail_protected_runner_fence');
            }
            await expect(submit(request)).resolves.toMatchObject({ status: 'materialized' });
        });
    });

    it('materializes an E2EE Runner Session with its owner envelope and reviewed scoped Machine key', async () => {
        const fixture = await materializationFixture('e2ee');
        const request = await materializationRequestForCurrentWriter(fixture);
        const { sessionId, machineId } = fixture.created.activation;

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request,
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'materialized', result: {
            v: 1, activationId: request.activationId, sessionId, machineId,
        } });

        // The shared Session constructor owns the Session row, its canonical owner
        // DEK tuple and owner read state; Runner adds no second envelope writer.
        await expect(db.session.findUnique({ where: { id: sessionId } }))
            .resolves.toMatchObject({ accountId: fixture.account.id, encryptionMode: 'e2ee' });
        await expect(db.sessionDataKeyEnvelope.count({
            where: { sessionId, recipientAccountId: fixture.account.id },
        })).resolves.toBe(1);
        const machine = await db.machine.findUnique({ where: { id: machineId } });
        expect(machine).toMatchObject({ accountId: fixture.account.id, kind: 'ephemeral_session_runner' });
        expect(machine?.runnerContentKeyBinding).toEqual(fixture.review.machineContentKeyBinding);
        expect(machine?.dataEncryptionKey).not.toBeNull();
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id, sessionId, machineId } })).resolves.toBe(1);
        await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } }))
            .resolves.toMatchObject({ state: 'materialized' });
    });

    it('refuses a scoped Machine content key the creator never reviewed and writes no rows', async () => {
        const fixture = await materializationFixture('e2ee');
        const substituted = signRunnerMachineContentKeyBindingV1({
            payload: {
                ...fixture.machineContentKeyBindingPayload,
                machineContentKeyFingerprint: computeRunnerMachineContentKeyFingerprintV1(new Uint8Array(32).fill(77)),
            },
            activationSigningSecretKey: fixture.activationKey.secretKey,
        });
        const base = materializationRequest(fixture);
        const request = { ...base, machine: { ...base.machine, runnerContentKeyBinding: substituted } };

        // A correctly creator-signed binding is still not the reviewed one.
        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request,
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'conflict', reason: 'encryption_mismatch' });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
    });

    it.each([
        ['creator token epoch revocation', 'revoked', 'activation_closed', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.account.update({ where: { id: fixture.account.id }, data: { tokenEpoch: { increment: 1 } } });
        }],
        ['elapsed optional activation expiry', 'expired', 'activation_expired', async (fixture: Awaited<ReturnType<typeof materializationFixture>>) => {
            await db.ephemeralRunnerActivation.update({
                where: { id: fixture.activationRequest.activationId },
                data: { activationExpiresAt: new Date(Date.now() - 1_000) },
            });
        }],
    ] as const)('acknowledges %s at materialization and writes no rows', async (_name, closeReason, expectedReason, change) => {
        const fixture = await materializationFixture();
        const request = materializationRequest(fixture);
        await change(fixture);

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request,
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'unavailable', reason: expectedReason });
        await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } }))
            .resolves.toMatchObject({ state: 'closed', closeReason, sealedBootstrap: null });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
    });

    it.each([
        ['consent', 'consent_required', (request: ReturnType<typeof materializationRequest>) => ({
            ...request,
            consent: { ...request.consent, installationSignature: encodeBase64(new Uint8Array(3_309).fill(9), 'base64url') },
        })],
        ['readiness', 'readiness_required', (request: ReturnType<typeof materializationRequest>) => ({
            ...request,
            readiness: { ...request.readiness, installationSignature: encodeBase64(new Uint8Array(3_309).fill(9), 'base64url') },
        })],
    ] as const)('refuses a substituted %s proof before writing any materialized rows', async (_name, expectedReason, substitute) => {
        const fixture = await materializationFixture();

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: substitute(materializationRequest(fixture)),
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'unavailable', reason: expectedReason });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
        await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: fixture.activationRequest.activationId } }))
            .resolves.toMatchObject({ state: 'consented', sealedBootstrap: null });
    });

    it('revalidates the signed installed Agent target from durable readiness immediately before materialization', async () => {
        const fixture = await materializationFixture();
        const readiness = signRunnerReadinessV1({
            payload: {
                ...fixture.readiness.payload,
                installation: {
                    ...fixture.readiness.payload.installation,
                    agentTarget: {
                        kind: 'agent',
                        identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
                    },
                },
            },
            installationSecretKey: fixture.installationKey.secretKey,
        });
        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.activationRequest.activationId },
            data: { readiness },
        });

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: { ...materializationRequest(fixture), readiness },
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'unavailable', reason: 'readiness_required' });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
        await expect(db.ephemeralRunnerActivation.findUnique({ where: { id: fixture.activationRequest.activationId } }))
            .resolves.toMatchObject({ state: 'consented', sealedBootstrap: null });
    });

    it('refuses a substituted launch manifest commitment before writing any materialized rows', async () => {
        const fixture = await materializationFixture();
        const request = {
            ...materializationRequest(fixture),
            launchManifestCommitment: encodeBase64(new Uint8Array(32).fill(62), 'base64url'),
        };

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request,
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'conflict', reason: 'manifest_mismatch' });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
    });

    it('refuses materialization when the stored review no longer matches the activation authoring commitment', async () => {
        const fixture = await materializationFixture();
        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.activationRequest.activationId },
            data: {
                review: {
                    ...fixture.review,
                    authoringCommitment: encodeBase64(new Uint8Array(32).fill(62), 'base64url'),
                },
            },
        });

        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: materializationRequest(fixture),
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'conflict', reason: 'manifest_mismatch' });
        await expect(db.session.count({ where: { id: fixture.created.activation.sessionId } })).resolves.toBe(0);
        await expect(db.machine.count({ where: { id: fixture.created.activation.machineId } })).resolves.toBe(0);
        await expect(db.accessKey.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);
    });

    it('accepts every statement after the claim only from the claimed installation and for its own activation', async () => {
        const fixture = await materializationFixture();
        const { activationId, sessionId, machineId, creatorTokenEpoch } = fixture.created.activation;
        const row = await db.ephemeralRunnerActivation.findUniqueOrThrow({ where: { id: activationId }, select: { endpointFacts: true } });
        const facts = RunnerEndpointFactsV1Schema.parse(row.endpointFacts);
        const { installationSignature: _signature, ...brokerFacts } = fixture.readiness.payload.brokerReadinessRequest;
        const submit = async (installationSecretKey: Uint8Array, statedActivationId: string) => {
            const claim = { ...fixture.claim, payload: { ...fixture.claim.payload,
                binding: { ...fixture.claim.payload.binding, activationId: statedActivationId } } };
            const brokerReadinessRequest = signRunnerBrokerReadinessRequestV1({
                facts: { ...brokerFacts, activationId: statedActivationId }, claim, installationSecretKey,
            });
            const identity = { v: 1 as const, activationId: statedActivationId, sessionId, machineId, creatorTokenEpoch };
            const projectionProof = signRunnerEndpointProjectionProofV1({
                payload: { ...identity, purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                    launchManifestCommitment: fixture.review.launchManifestCommitment },
                installationSecretKey,
            });
            const broker = await inReadSnapshot(tx => readVerifiedRunnerBrokerReadinessInTx(tx, brokerReadinessRequest));
            return {
                facts: (await storeRunnerEndpointFacts({ activationId, endpointFacts: signRunnerEndpointFactsV1({
                    payload: { ...facts.payload, claim: claim.payload }, installationSecretKey,
                }) }, { homeServerIdentityId: fixture.activationRequest.homeServerIdentityId })).status,
                consent: (await storeRunnerActivationConsent({ activationId, consent: signRunnerConsentV1({
                    payload: { ...fixture.consent.payload, claim: claim.payload }, installationSecretKey,
                }) })).status,
                broker: broker === null ? 'refused' : 'verified',
                readiness: (await storeRunnerActivationReadiness({ activationId, readiness: signRunnerReadinessV1({
                    payload: { ...fixture.readiness.payload, claim: claim.payload, brokerReadinessRequest }, installationSecretKey,
                }) })).status,
                progress: (await storeRunnerActivationPhase({ activationId, update: signRunnerActivationProgressUpdateV1({
                    payload: { ...identity, purpose: 'happier.ephemeral-session-runner.activation-progress', phase: 'checking_ai_access' },
                    installationSecretKey,
                }) })).status,
                projection: (await readEphemeralRunnerEndpointProjection({ activationId, request: projectionProof })).status,
                decline: (await declineEphemeralRunnerActivationByEndpoint({ activationId, request: projectionProof })).status,
            };
        };
        const refused = { facts: 'unavailable', consent: 'invalid_proof', broker: 'refused', readiness: 'invalid_proof',
            progress: 'invalid_proof', projection: 'conflict', decline: 'conflict' };
        // Another computer signs the same statements.
        await expect(submit(installationKeyPairFixture().secretKey, activationId)).resolves.toEqual(refused);
        await expect(submit(fixture.installationKey.secretKey, randomUUID())).resolves.toEqual(refused);
        // Signing the same bytes again gives another valid signature. Home has checked it and keeps the stored statement.
        await expect(submit(fixture.installationKey.secretKey, activationId)).resolves.toEqual({
            facts: 'conflict', consent: 'conflict', broker: 'verified', readiness: 'conflict', progress: 'stored',
            projection: 'pending', decline: 'declined',
        });
    });

    it('projects the one endpoint-reported phase and refuses substituted or terminal updates', async () => {
        const fixture = await materializationFixture();
        const update = (phase: RunnerActivationProgressPhaseV1) =>
            signRunnerActivationProgressUpdateV1({
                payload: {
                    v: 1,
                    purpose: 'happier.ephemeral-session-runner.activation-progress',
                    activationId: fixture.activationRequest.activationId,
                    sessionId: fixture.created.activation.sessionId,
                    machineId: fixture.created.activation.machineId,
                    creatorTokenEpoch: fixture.created.activation.creatorTokenEpoch,
                    phase,
                },
                installationSecretKey: fixture.installationKey.secretKey,
            });

        await expect(storeRunnerActivationPhase({
            activationId: fixture.activationRequest.activationId,
            update: update('checking_ai_access'),
        })).resolves.toEqual({ status: 'stored', value: 'checking_ai_access' });
        await expect(readEphemeralRunnerActivation({
            creatorAccountId: fixture.account.id,
            activationId: fixture.activationRequest.activationId,
        })).resolves.toMatchObject({ progressPhase: 'checking_ai_access' });
        // Re-reporting the same phase is idempotent; there is no second phase
        // left to arbitrate an ordering against.
        await expect(storeRunnerActivationPhase({
            activationId: fixture.activationRequest.activationId,
            update: update('checking_ai_access'),
        })).resolves.toEqual({ status: 'stored', value: 'checking_ai_access' });
        const substituted = update('checking_ai_access');
        await expect(storeRunnerActivationPhase({
            activationId: fixture.activationRequest.activationId,
            update: { ...substituted, payload: { ...substituted.payload, machineId: 'machine-substituted' } },
        })).resolves.toEqual({ status: 'invalid_proof' });

        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.activationRequest.activationId },
            data: { state: 'closed', closeReason: 'canceled' },
        });
        await expect(storeRunnerActivationPhase({
            activationId: fixture.activationRequest.activationId,
            update: update('checking_ai_access'),
        })).resolves.toEqual({ status: 'unavailable' });
        await expect(db.ephemeralRunnerActivation.findUnique({
            where: { id: fixture.activationRequest.activationId },
        })).resolves.toMatchObject({ state: 'closed', progressPhase: 'checking_ai_access' });
    });

    it.each([
        ['canceled', 'activation_closed'],
        ['expired', 'activation_expired'],
    ] as const)('reports a closed %s activation truthfully at materialization', async (closeReason, expectedReason) => {
        const fixture = await materializationFixture();
        await db.ephemeralRunnerActivation.update({
            where: { id: fixture.activationRequest.activationId },
            data: { state: 'closed', closeReason },
        });
        await expect(materializeEphemeralRunner({
            creatorAccountId: fixture.account.id,
            request: {
                v: 1,
                activationId: fixture.activationRequest.activationId,
                launchManifestCommitment: fixture.review.launchManifestCommitment,
                consent: fixture.consent,
                readiness: fixture.readiness,
                sealedBootstrap: 'sealed-bootstrap-closed',
                session: {
                    tag: `runner-${fixture.activationRequest.activationId}`,
                    metadata: JSON.stringify({ v: 1 }),
                    ownerMetadata: { t: 'plain', v: { v: 1 } },
                    agentState: null,
                    dataEncryptionKey: null,
                    requestedEncryptionMode: 'plain',
                },
                machine: { metadata: encodePlainMachineStoredContent({ v: 1 }), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null },
                accessKeyData: 'sealed-runner-access-key',
            },
            authentication: presentUserAuthentication,
            env: process.env,
        })).resolves.toEqual({ status: 'unavailable', reason: expectedReason });
    });

    it.each([
        { mode: 'plain', personal: false },
        { mode: 'e2ee', personal: false },
        { mode: 'plain', personal: true },
        { mode: 'e2ee', personal: true },
    ] as const)('stores proof-bound $mode endpoint facts and consents (personal: $personal)', async ({ mode, personal }) => {
        const { account, request, options, activationKey, accountSigningKey, enrolledCreator } = await activationFixture(mode);
        const created = await createEphemeralRunnerActivation({
            creatorAccountId: account.id,
            request: mode === 'e2ee' ? { ...request, authorizeUnattendedTeamAccess: true } : request,
            authentication: mode === 'e2ee'
                ? {
                    ...presentUserAuthentication,
                    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
                }
                : presentUserAuthentication,
        }, options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const installationKey = installationKeyPairFixture();
        const claim = signRunnerClaimV1({ payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation), installationKey), activationSecretKey: activationKey.secretKey });
        const factsContent = (directory: string) => ({
            v: 1 as const,
            directory,
            machine: {
                host: 'runner.example.test',
                platform: 'linux' as const,
                happyCliVersion: '0.3.0',
                happyHomeDir: '/runner/home',
                homeDir: '/runner/home',
            },
        });
        const createContent = async (directory: string) => enrolledCreator
            ? sealEndpointFactsFixture(claim.payload.binding, enrolledCreator.xWing.publicKey, factsContent(directory))
            : { t: 'plain' as const, v: factsContent(directory) };
        const content = await createContent('/work/selected-project');
        const facts = signRunnerEndpointFactsV1({
            payload: { v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-facts', claim: claim.payload, content },
            installationSecretKey: installationKey.secretKey,
        });
        const payload = facts.payload;
        const application = { agentTargetKey: 'agent:happier.agent.codex/codex', implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' }, endpointTemplateId: 'responses', protocol: 'openai-responses' as const };
        const sourceRevision = 'source-revision-1';
        const app = await activationRouteApp({ ...process.env, HAPPIER_SERVER_IDENTITY_ID: options.homeServerIdentityId },
            async () => ({ ok: true, result: runnerOpenAiProviderProjection(application, sourceRevision) }));
        const factsUrl = `/v1/ephemeral-runners/activations/${request.activationId}/endpoint/facts`;
        const creatorHeaders = { authorization: `Bearer ${await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' })}` };
        const homeName = 'Studio Home';
        try {
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: facts })).statusCode).toBe(404);
            expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)).toMatchObject({ status: 'claimed' });
            const stored = await app.inject({ method: 'PUT', url: factsUrl, payload: facts });
            expect(stored.statusCode).toBe(200);
            expect(stored.json()).toEqual({ status: 'stored', endpointFacts: facts });
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: facts })).json()).toEqual(stored.json());
            const creator = await app.inject({ method: 'GET', url: `/v1/ephemeral-runners/activations/${request.activationId}`, headers: creatorHeaders });
            expect(creator.json()).toMatchObject({ endpointFacts: { status: 'available', facts } });
            if (content.t === 'encrypted') {
                expect(creator.body).not.toContain('/work/selected-project');
                const opened = await openXWingBoxV1WithPortableKem({ envelope: decodeBase64(content.c, 'base64url'),
                    recipient: enrolledCreator!.xWing, purpose: 'runner-endpoint-facts',
                    context: createRunnerEndpointFactsBoxContextV1(claim.payload.binding) });
                expect(opened && JSON.parse(new TextDecoder().decode(opened))).toEqual(factsContent('/work/selected-project'));
            }
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: { ...facts, installationSignature: claim.signature } })).statusCode).toBe(404);
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: { ...facts, payload: { ...payload, content: { t: 'plain', v: factsContent('/work/substituted') } } } })).statusCode).toBe(404);
            const loser = signRunnerEndpointFactsV1({ payload: { ...payload, content: await createContent('/work/loser-package') },
                installationSecretKey: installationKeyPairFixture().secretKey });
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: loser })).statusCode).toBe(404);
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: { ...facts, payload: { ...payload, unexpected: true } } })).statusCode).toBe(400);
            const wrongMode = signRunnerEndpointFactsV1({ payload: { ...payload, content: mode === 'plain'
                ? { t: 'encrypted', c: encodeBase64(tweetnacl.randomBytes(1500), 'base64url') }
                : { t: 'plain', v: factsContent('/work/plain-leak') } }, installationSecretKey: installationKey.secretKey });
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: wrongMode })).statusCode).toBe(400);
            const corrected = signRunnerEndpointFactsV1({ payload: { ...payload, content: await createContent('/work/corrected-before-review') },
                installationSecretKey: installationKey.secretKey });
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: corrected })).json()).toEqual({ status: 'stored', endpointFacts: corrected });
            const lender = personal
                ? await db.account.create({ data: { encryptionMode: 'plain', name: 'Morgan Lender' } })
                : account;
            const readinessResource = await materializationCredentialFixture(lender.id, request.activationId);
            if (personal) {
                readinessResource.resource = await db.teamCredentialResource.update({
                    where: { id: readinessResource.resource.id },
                    data: {
                        teamId: null,
                        allMembersDeliveryMode: null,
                        accountGrants: { create: { accountId: account.id, deliveryMode: 'brokered' } },
                    },
                });
            }
            const homeOwner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
            await expect(setHomeSettings({
                actorAccountId: homeOwner.id,
                write: { expectedRevision: 0, values: { HAPPIER_HOME_DISPLAY_NAME: 'Studio  Home' } },
            })).resolves.toMatchObject({ status: 'applied', projection: { revision: 1 } });
            const teamName = mode === 'plain' ? 'الفريق\u200f Alpha' : '\u200f';
            await db.team.update({ where: { id: readinessResource.team.id }, data: { name: teamName } });
            const machineContentKeyBinding = mode === 'plain' ? null : signRunnerMachineContentKeyBindingV1({
                payload: {
                    v: 1,
                    purpose: 'happier.ephemeral-runner.machine-content-key',
                    homeServerIdentityId: request.homeServerIdentityId,
                    activationId: request.activationId,
                    creatorAccountId: account.id,
                    machineId: created.activation.machineId,
                    installationId: claim.payload.installation.installationId,
                    machineContentKeyFingerprint: computeRunnerMachineContentKeyFingerprintV1(new Uint8Array(32).fill(13)),
                },
                activationSigningSecretKey: activationKey.secretKey,
            });
            const review = {
                sealedLaunchManifest: 'sealed-reviewed-manifest',
                authoringCommitment: request.authoringCommitment,
                launchManifestCommitment: encodeBase64(new Uint8Array(32).fill(43), 'base64url'),
                endpointFactsProof: {
                    installationSignature: corrected.installationSignature,
                },
                agentTargetKey: 'agent:happier.agent.codex/codex',
                machineContentKeyBinding,
                credentialSelectionBinding: { v: 1 as const,
                    resourceId: readinessResource.resource.id,
                    brokerMachineId: readinessResource.brokerMachine.id,
                    revision: readinessResource.resource.revision,
                    application,
                    sourceRevision },
                displayFacts: {
                    v: 1 as const,
                    homeId: request.homeServerIdentityId,
                    homeName,
                    requesterId: account.id,
                    requesterName: 'Alice Example',
                    credentialScope: personal
                        ? { kind: 'personal', accountId: lender.id, displayName: 'Morgan Lender' } as const
                        : { kind: 'team', teamId: readinessResource.team.id,
                            teamName: mode === 'plain' ? 'الفريق Alpha' : readinessResource.team.id } as const,
                },
            };
            const selectionRequest = {
                v: 1 as const,
                selection: {
                    kind: 'team_credential_provider_model' as const,
                    resourceId: readinessResource.resource.id,
                    teamId: readinessResource.resource.teamId,
                    expectedResourceRevision: readinessResource.resource.revision,
                    agentTargetKey: review.agentTargetKey,
                    modelId: 'gpt-5',
                    deliveryMode: 'brokered' as const,
                },
                application: review.credentialSelectionBinding.application,
                sourceRevision: review.credentialSelectionBinding.sourceRevision,
                plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
            };
            if (personal) {
                const outsider = await activationFixture();
                for (const actor of [lender, outsider.account]) {
                    const token = await auth.createToken(actor.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                    expect((await app.inject({
                        method: 'POST',
                        url: `/v1/ephemeral-runners/activations/${request.activationId}/credential-selection`,
                        headers: { authorization: `Bearer ${token}` },
                        payload: selectionRequest,
                    })).json()).toEqual({ v: 1, status: 'unavailable', reason: 'activation_unavailable' });
                }
                const outsideActivation = await createEphemeralRunnerActivation({
                    creatorAccountId: outsider.account.id, request: outsider.request, authentication: presentUserAuthentication,
                }, outsider.options);
                if (outsideActivation.status !== 'created') throw new Error('Outsider activation setup failed');
                const outsideInstallation = installationKeyPairFixture();
                const outsideClaim = signRunnerClaimV1({
                    payload: runnerClaimPayload(runnerActivationProjectionBindingV1(outsideActivation.activation), outsideInstallation),
                    activationSecretKey: outsider.activationKey.secretKey,
                });
                expect(await claimEphemeralRunnerActivation({
                    activationId: outsider.request.activationId, claim: outsideClaim,
                }, outsider.options)).toMatchObject({ status: 'claimed' });
                const outsideFacts = signRunnerEndpointFactsV1({
                    payload: { ...facts.payload, claim: outsideClaim.payload, content: { t: 'plain', v: factsContent('/work/outside') } },
                    installationSecretKey: outsideInstallation.secretKey,
                });
                const outsideUrl = `/v1/ephemeral-runners/activations/${outsider.request.activationId}`;
                expect((await app.inject({ method: 'PUT', url: `${outsideUrl}/endpoint/facts`, payload: outsideFacts })).statusCode).toBe(200);
                const outsiderToken = await auth.createToken(outsider.account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                expect((await app.inject({
                    method: 'POST', url: `${outsideUrl}/credential-selection`,
                    headers: { authorization: `Bearer ${outsiderToken}` }, payload: selectionRequest,
                })).json()).toEqual({ v: 1, status: 'unavailable', reason: 'access_removed' });
            }
            const selectCredential = () => app.inject({
                method: 'POST',
                url: `/v1/ephemeral-runners/activations/${request.activationId}/credential-selection`,
                headers: creatorHeaders,
                payload: selectionRequest,
            });
            const personalGrant = { resourceId: readinessResource.resource.id, accountId: account.id };
            if (personal) {
                await db.teamCredentialResource.update({
                    where: { id: readinessResource.resource.id }, data: { disclosureCeiling: 'direct_allowed' },
                });
                await db.teamCredentialAccountGrant.updateMany({ where: personalGrant, data: { deliveryMode: 'direct' } });
                expect((await selectCredential()).json()).toEqual({ v: 1, status: 'unavailable', reason: 'access_removed' });
                await db.teamCredentialAccountGrant.updateMany({ where: personalGrant, data: { deliveryMode: 'brokered' } });
                await db.teamCredentialResource.update({
                    where: { id: readinessResource.resource.id }, data: { disclosureCeiling: 'brokered_only' },
                });
            }
            const selectionResponse = await selectCredential();
            expect(selectionResponse.statusCode).toBe(200);
            const selection = RunnerCredentialSelectionResolutionResponseV1Schema.parse(selectionResponse.json());
            expect(selection).toEqual({
                v: 1,
                status: 'resolved',
                credentialSelectionBinding: review.credentialSelectionBinding,
                displayFacts: review.displayFacts,
            });
            if (selection.status !== 'resolved') throw new Error('Expected the route to resolve the credential selection');
            await expect(db.team.findUnique({ where: { id: readinessResource.team.id } })).resolves.toMatchObject({ name: teamName });
            if (personal) {
                expect((await app.inject({
                    method: 'PUT', url: `/v1/ephemeral-runners/activations/${request.activationId}/review`,
                    headers: creatorHeaders,
                    payload: {
                        ...review,
                        displayFacts: { ...review.displayFacts, credentialScope: {
                            kind: 'personal', accountId: account.id, displayName: 'Alice Example',
                        } },
                    },
                })).statusCode).toBe(400);
            }
            const mismatchedAuthoringCommitment = encodeBase64(new Uint8Array(32).fill(44), 'base64url');
            await expect(storeRunnerActivationReview({
                creatorAccountId: account.id,
                activationId: request.activationId,
                review: { ...review, authoringCommitment: mismatchedAuthoringCommitment },
            })).resolves.toEqual({ status: 'invalid_proof' });
            await expect(db.ephemeralRunnerActivation.findUniqueOrThrow({ where: { id: request.activationId } }))
                .resolves.toMatchObject({
                    review: null,
                    endpointFacts: corrected,
                    credentialSelection: expect.objectContaining({ binding: review.credentialSelectionBinding }),
                });
            await expect(storeRunnerActivationReview({
                creatorAccountId: account.id,
                activationId: request.activationId,
                review: {
                    ...review,
                    endpointFactsProof: {
                        installationSignature: facts.installationSignature,
                    },
                },
            })).resolves.toEqual({ status: 'invalid_proof' });
            if (mode === 'e2ee') {
                const replayedBinding = signRunnerMachineContentKeyBindingV1({
                    payload: {
                        v: machineContentKeyBinding!.v,
                        purpose: machineContentKeyBinding!.purpose,
                        homeServerIdentityId: machineContentKeyBinding!.homeServerIdentityId,
                        activationId: '00000000-0000-4000-8000-000000000099',
                        creatorAccountId: machineContentKeyBinding!.creatorAccountId,
                        machineId: machineContentKeyBinding!.machineId,
                        installationId: machineContentKeyBinding!.installationId,
                        machineContentKeyFingerprint: machineContentKeyBinding!.machineContentKeyFingerprint,
                    },
                    activationSigningSecretKey: activationKey.secretKey,
                });
                expect((await app.inject({
                    method: 'PUT',
                    url: `/v1/ephemeral-runners/activations/${request.activationId}/review`,
                    headers: creatorHeaders,
                    payload: { ...review, machineContentKeyBinding: replayedBinding },
                })).statusCode).toBe(400);

                // The verifier is the activation identity this Home recorded at
                // creation. A binding re-signed under any other identity the
                // Home could publish — including the Account signing identity
                // carried by the endpoint-facts recipient — is refused.
                for (const substituteSigner of [runnerActivationKeyFixture(accountSigningKey!.secretKey.slice(0, 32)), runnerActivationKeyFixture()]) {
                    const substituted = signRunnerMachineContentKeyBindingV1({
                        payload: {
                            v: machineContentKeyBinding!.v,
                            purpose: machineContentKeyBinding!.purpose,
                            homeServerIdentityId: machineContentKeyBinding!.homeServerIdentityId,
                            activationId: machineContentKeyBinding!.activationId,
                            creatorAccountId: machineContentKeyBinding!.creatorAccountId,
                            machineId: machineContentKeyBinding!.machineId,
                            installationId: machineContentKeyBinding!.installationId,
                            machineContentKeyFingerprint: computeRunnerMachineContentKeyFingerprintV1(
                                new Uint8Array(32).fill(97),
                            ),
                        },
                        activationSigningSecretKey: substituteSigner.secretKey,
                    });
                    expect((await app.inject({
                        method: 'PUT',
                        url: `/v1/ephemeral-runners/activations/${request.activationId}/review`,
                        headers: creatorHeaders,
                        payload: { ...review, machineContentKeyBinding: substituted },
                    })).statusCode).toBe(400);
                }
            }
            expect((await app.inject({ method: 'PUT', url: `/v1/ephemeral-runners/activations/${request.activationId}/review`, headers: creatorHeaders,
                payload: { ...review, machineContentKeyBinding: mode === 'plain' ? {
                    v: 1, purpose: 'happier.ephemeral-runner.machine-content-key', homeServerIdentityId: request.homeServerIdentityId,
                    activationId: request.activationId, creatorAccountId: account.id, machineId: created.activation.machineId,
                    installationId: claim.payload.installation.installationId,
                    machineContentKeyFingerprint: computeRunnerMachineContentKeyFingerprintV1(new Uint8Array(32).fill(14)),
                    accountSignatureBase64Url: encodeBase64(new Uint8Array(3_309).fill(14), 'base64url'),
                } : null },
            })).statusCode).toBe(400);
            expect((await app.inject({ method: 'PUT', url: `/v1/ephemeral-runners/activations/${request.activationId}/review`, headers: creatorHeaders,
                payload: { ...review, displayFacts: selection.displayFacts, credentialSelectionBinding: selection.credentialSelectionBinding },
            })).json())
                .toEqual({ status: 'stored', review });
            const consent = signRunnerConsentV1({ payload: { v: 1, purpose: 'happier.ephemeral-session-runner.consent', allow: true,
                claim: claim.payload, launchManifestCommitment: review.launchManifestCommitment },
                installationSecretKey: installationKey.secretKey });
            expect((await app.inject({ method: 'PUT', url: `/v1/ephemeral-runners/activations/${request.activationId}/endpoint/consent`, payload: consent })).json())
                .toEqual({ status: 'stored', consent });
            const readiness = signRunnerReadinessV1({ payload: { v: 1, purpose: 'happier.ephemeral-session-runner.readiness',
                claim: claim.payload, launchManifestCommitment: review.launchManifestCommitment,
                credentialSelectionBinding: review.credentialSelectionBinding,
                installation: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    agentRuntimeId: 'codex', executablePath: '/managed/codex', authoritativeVersion: '1.0.0' },
                brokerReadinessRequest: signRunnerBrokerReadinessRequestV1({
                    facts: {
                        v: 1,
                        kind: 'provider_broker_readiness',
                        homeServerIdentityId: request.homeServerIdentityId,
                        activationId: request.activationId,
                        launchManifestCommitment: review.launchManifestCommitment,
                        resourceId: readinessResource.resource.id,
                        agentTargetKey: review.agentTargetKey,
                        modelId: selectionRequest.selection.modelId,
                        protocol: 'openai-responses',
                        initiator: {
                            installationId: claim.payload.installation.installationId,
                            endpointId: 'a'.repeat(64),
                        },
                        target: {
                            machineId: readinessResource.brokerMachine.id,
                            endpointId: readinessResource.brokerEndpointId,
                        },
                    },
                    claim,
                    installationSecretKey: installationKey.secretKey,
                }) },
                installationSecretKey: installationKey.secretKey });
            expect((await app.inject({ method: 'PUT', url: `/v1/ephemeral-runners/activations/${request.activationId}/endpoint/readiness`, payload: readiness })).json())
                .toEqual({ status: 'stored', readiness });
            if (personal) {
                const authorize = (custodianAccountId: string) => authorizeRunnerBrokerReadiness({
                    custodianAccountId,
                    resourceId: readinessResource.resource.id,
                    request: readiness.payload.brokerReadinessRequest,
                    authentication: presentUserAuthentication,
                });
                await expect(authorize(lender.id)).resolves.toMatchObject({ ok: true, readiness: { kind: 'available' } });
                await expect(authorize(account.id)).resolves.toBeNull();
                await db.teamCredentialAccountGrant.deleteMany({ where: personalGrant });
                await expect(authorize(lender.id)).resolves.toMatchObject({ ok: true, readiness: { kind: 'policy_denied' } });
                await db.teamCredentialAccountGrant.create({ data: { ...personalGrant, deliveryMode: 'brokered' } });
            }
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: corrected })).statusCode).toBe(200);
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: facts })).statusCode).toBe(409);
            expect((await app.inject({ method: 'GET', url: `/v1/ephemeral-runners/activations/${request.activationId}` })).statusCode).toBe(401);
            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            const otherToken = await auth.createToken(other.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            expect((await app.inject({ method: 'GET', url: `/v1/ephemeral-runners/activations/${request.activationId}`,
                headers: { authorization: `Bearer ${otherToken}` } })).statusCode).toBe(404);
            if (mode === 'plain') {
                const materialization = {
                    v: 1 as const,
                    activationId: request.activationId,
                    launchManifestCommitment: review.launchManifestCommitment,
                    consent,
                    readiness,
                    sealedBootstrap: 'sealed-bootstrap',
                    session: {
                        tag: 'runner-materialized',
                        metadata: JSON.stringify({ v: 1 }),
                        ownerMetadata: { t: 'plain' as const, v: { v: 1 as const } },
                        agentState: null,
                        dataEncryptionKey: null,
                        requestedEncryptionMode: 'plain' as const,
                        teamCredentialBindings: [{
                            v: 1 as const,
                            slot: { kind: 'provider_model' as const },
                            resourceId: selection.credentialSelectionBinding.resourceId,
                            expectedResourceRevision: selection.credentialSelectionBinding.revision,
                            teamId: selectionRequest.selection.teamId,
                            deliveryMode: 'brokered' as const,
                        }],
                    },
                    machine: { metadata: encodePlainMachineStoredContent({ v: 1 }), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null },
                    accessKeyData: 'sealed-access-key',
                };
                const materializeUrl = `/v1/ephemeral-runners/activations/${request.activationId}/session`;
                const firstMaterialization = await app.inject({ method: 'PUT', url: materializeUrl, headers: creatorHeaders, payload: materialization });
                expect(firstMaterialization.statusCode).toBe(200);
                expect(firstMaterialization.json()).toMatchObject({ status: 'materialized', result: {
                    activationId: request.activationId, sessionId: created.activation.sessionId, machineId: created.activation.machineId,
                } });
                expect((await app.inject({ method: 'PUT', url: materializeUrl, headers: creatorHeaders, payload: materialization })).json())
                    .toEqual(firstMaterialization.json());
                const conflict = await app.inject({ method: 'PUT', url: materializeUrl, headers: creatorHeaders,
                    payload: { ...materialization, accessKeyData: 'substituted-access-key' } });
                expect(conflict.statusCode).toBe(200);
                expect(conflict.json()).toEqual({ status: 'conflict', reason: 'binding_mismatch' });
                expect(await db.session.count({ where: { id: created.activation.sessionId, accountId: account.id } })).toBe(1);
                expect(await db.sessionTeamCredentialBinding.findFirst({
                    where: { sessionId: created.activation.sessionId, resourceId: readinessResource.resource.id },
                })).toMatchObject({ resourceId: readinessResource.resource.id, resourceRevision: readinessResource.resource.revision });
                expect(await db.machine.count({ where: { id: created.activation.machineId, accountId: account.id } })).toBe(1);
                expect(await db.accessKey.count({ where: { accountId: account.id, sessionId: created.activation.sessionId, machineId: created.activation.machineId } })).toBe(1);
                const projectionProof = signRunnerEndpointProjectionProofV1({ payload: {
                    v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-projection', activationId: request.activationId,
                    sessionId: created.activation.sessionId, machineId: created.activation.machineId,
                    launchManifestCommitment: review.launchManifestCommitment, creatorTokenEpoch: account.tokenEpoch,
                }, installationSecretKey: installationKey.secretKey });
                const endpointProjectionUrl = `/v1/ephemeral-runners/activations/${request.activationId}/endpoint/projection`;
                const signInsBeforeProjection = await db.accountSignIn.count({ where: { accountId: account.id } });
                const endpointProjection = await app.inject({ method: 'POST', url: endpointProjectionUrl, payload: projectionProof });
                expect(endpointProjection.statusCode).toBe(200);
                expect(endpointProjection.json()).toMatchObject({ status: 'materialized', sealedBootstrap: materialization.sealedBootstrap });
                const runtimeCredential = await auth.verifyToken(endpointProjection.json().runtimeToken);
                expect(runtimeCredential).toMatchObject({
                    authTokenKind: 'ephemeral_session_runner', authority: 'session_runtime',
                    ephemeralSessionRunnerPrincipal: { activationId: request.activationId, sessionId: created.activation.sessionId,
                        machineId: created.activation.machineId, installationId: claim.payload.installation.installationId },
                });
                expect(runtimeCredential?.signIn).toBeUndefined();
                expect(await db.accountSignIn.count({ where: { accountId: account.id } })).toBe(signInsBeforeProjection);
                expect((await app.inject({ method: 'POST', url: endpointProjectionUrl,
                    payload: signRunnerEndpointProjectionProofV1({ payload: projectionProof.payload, installationSecretKey: installationKeyPairFixture().secretKey }) })).json())
                    .toEqual({ status: 'conflict', reason: 'proof_mismatch' });
                expect((await app.inject({ method: 'POST',
                    url: `/v1/ephemeral-runners/activations/${request.activationId}/endpoint/teardown`,
                    payload: projectionProof })).statusCode).toBe(404);
                expect((await app.inject({ method: 'POST',
                    url: `/v1/ephemeral-runners/activations/${request.activationId}/teardown`,
                    headers: creatorHeaders })).statusCode).toBe(404);
                expect(await db.accessKey.count({ where: { accountId: account.id,
                    sessionId: created.activation.sessionId, machineId: created.activation.machineId } })).toBe(1);
                expect(await db.machine.findUniqueOrThrow({ where: { id: created.activation.machineId } }))
                    .toMatchObject({ revokedAt: null });
                return;
            } else {
                await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
                expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId }))
                    .toMatchObject({ state: 'closed', closeReason: 'revoked', endpointFacts: { status: 'available', facts: corrected } });
            }
            await app.inject({ method: 'DELETE', url: `/v1/ephemeral-runners/activations/${request.activationId}`, headers: creatorHeaders });
            expect((await app.inject({ method: 'PUT', url: factsUrl, payload: facts })).statusCode).toBe(404);
        } finally {
            await app.close();
            await db.homeSettings.deleteMany({ where: { id: 'home', revision: 1 } });
        }
    });

    it('projects the current signed key of an enrolled E2EE Account in canonical Runner encoding', async () => {
        const { account } = await activationFixture('e2ee');
        const current = await inTx((tx) => readRunnerCreatorCurrentnessInTx(tx, account.id));
        if (current.status !== 'ready') throw new Error('Valid signed Account key was rejected');
        expect(RunnerEndpointFactsRecipientV1Schema.parse(current.endpointFactsRecipient)).toMatchObject({ mode: 'e2ee' });
        expect(Object.keys(current.endpointFactsRecipient).sort())
            .toEqual(['accountRecipient', 'accountSigningPublicKey', 'creatorAccountId', 'mode']);
    });

    it('refuses to prepare an activation for an E2EE Account without its signed current key', async () => {
        const { account } = await activationFixture('e2ee', { enrolled: false });
        const app = await activationRouteApp();
        const headers = { authorization: `Bearer ${await auth.createToken(account.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` };
        try {
            const refused = await app.inject({ method: 'GET', url: '/v1/ephemeral-runners/creator-recipient', headers });
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: 'encryption_setup_required' });
        } finally { await app.close(); }
    });

    it.each(['exact', 'draft', 'replacement'] as const)('acknowledges elapsed optional expiry through %s without an endpoint claim', async (entryPoint) => {
        const { account, request, options } = await activationFixture();
        const created = await createEphemeralRunnerActivation({ creatorAccountId: account.id,
            request: { ...request, activationExpiresAt: Date.now() + 60_000 } }, options);
        expect(created.status).toBe('created');
        // Persistence boundary represents an elapsed optional package deadline, without an endpoint claim.
        await db.ephemeralRunnerActivation.update({ where: { id: request.activationId }, data: { activationExpiresAt: new Date(Date.now() - 1) } });
        if (entryPoint === 'exact') expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId }))
            .toMatchObject({ state: 'closed', closeReason: 'expired' });
        if (entryPoint === 'draft') expect(await readDraftEphemeralRunnerActivation({ creatorAccountId: account.id, draftId: request.draftId }))
            .toMatchObject({ state: 'closed', closeReason: 'expired' });
        expect((await createEphemeralRunnerActivation({ creatorAccountId: account.id,
            request: { ...request, activationId: randomUUID() } }, options)).status).toBe('created');
        expect(await db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } })).toMatchObject({ state: 'closed', closeReason: 'expired' });
    });

    it('recovers only the creator’s exact pending draft binding and cancels without overwriting newer draft edits', async () => {
        const { account, draftId, draft, request, options } = await activationFixture();
        const created = await createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options);
        expect(created.status).toBe('created');
        if (draft.record.content?.t !== 'plain') throw new Error('Expected a Plain draft');
        const original = draft.record.content.v;
        if (original.document.v !== 1) throw new Error('Expected the new-session draft document');
        const currentDraft = await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId },
            expectedRevision: draft.record.revision, content: { t: 'plain', v: { ...original, document: { ...original.document,
                composer: { ...original.document.composer, text: { mutationId: randomUUID(), value: 'Keep these newer edits' } },
            } } } });
        expect(currentDraft.status).toBe('updated');
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherToken = await auth.createToken(other.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = await activationRouteApp();
        const gatedApp = await activationRouteApp({ ...process.env, HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: '0' });
        const url = `/v1/ephemeral-runners/activations/${request.activationId}`;
        const lookup = `/v1/ephemeral-runners/activations?draftId=${draftId}`;
        const headers = { authorization: `Bearer ${token}` };
        try {
            expect((await gatedApp.inject({ method: 'POST', url: '/v1/ephemeral-runners/activations', headers,
                payload: { ...request, activationId: randomUUID() } })).statusCode).toBe(404);
            const recovered = await gatedApp.inject({ method: 'GET', url: lookup, headers });
            expect(recovered.statusCode).toBe(200);
            expect(recovered.json()).toMatchObject({ activationId: request.activationId, draftId, state: 'pending' });
            expect(recovered.headers['cache-control']).toBe('no-store');
            for (const target of [lookup, url]) {
                expect((await app.inject({ method: 'GET', url: target, headers: { authorization: `Bearer ${otherToken}` } })).statusCode).toBe(404);
            }
            expect((await app.inject({ method: 'GET', url: '/v1/ephemeral-runners/activations', headers })).statusCode).toBe(400);
            expect((await app.inject({ method: 'GET', url: `${lookup}&creatorAccountId=${other.id}`, headers })).statusCode).toBe(400);
            expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(401);
            expect((await app.inject({ method: 'DELETE', url, headers: { authorization: `Bearer ${otherToken}` } })).statusCode).toBe(404);
            expect((await app.inject({ method: 'DELETE', url: `/v1/ephemeral-runners/activations/${randomUUID()}`, headers })).statusCode).toBe(404);
            const canceled = await gatedApp.inject({ method: 'DELETE', url, headers });
            expect(canceled.statusCode).toBe(200);
            expect(canceled.json()).toMatchObject({ activationId: request.activationId, state: 'closed', closeReason: 'canceled' });
            expect(canceled.headers['cache-control']).toBe('no-store');
            expect((await app.inject({ method: 'DELETE', url, headers })).json()).toEqual(canceled.json());
            expect((await app.inject({ method: 'GET', url: lookup, headers })).statusCode).toBe(404);
            expect(await readSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId } })).toEqual({ status: 'present', record: currentDraft.status === 'updated' ? currentDraft.record : null });
            const replacement = await createEphemeralRunnerActivation({ creatorAccountId: account.id, request: { ...request, activationId: randomUUID() } }, options);
            expect(replacement.status).toBe('created');
            expect((await app.inject({ method: 'GET', url: lookup, headers })).json()).toEqual(replacement.status === 'created' ? replacement.activation : null);
        } finally {
            await app.close();
            await gatedApp.close();
        }
    });

    it('acknowledges exact creator cancellation after an opaque draft rewrite without closing sibling activations', async () => {
        const { account, draftId, draft, request, options, enrolledCreator } = await activationFixture('e2ee');
        const created = await createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options);
        expect(created.status).toBe('created');
        const siblingDraftId = randomUUID();
        await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId: siblingDraftId }, expectedRevision: 'absent', content: enrolledCreator!.sealDraft('sibling') });
        const siblingRequest = { ...request, activationId: randomUUID(), draftId: siblingDraftId };
        expect((await createEphemeralRunnerActivation({ creatorAccountId: account.id, request: siblingRequest }, options)).status).toBe('created');
        const rewritten = await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId },
            expectedRevision: draft.record.revision, content: enrolledCreator!.sealDraft('rewrite without the activation reference') });
        expect(rewritten.status).toBe('updated');
        // A newly authenticated creator may close an old package after epoch revocation.
        // Inspection/cancellation also remain available to existing terminal authority.
        await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const app = await activationRouteApp();
        const headers = { authorization: `Bearer ${token}` };
        const url = `/v1/ephemeral-runners/activations/${request.activationId}`;
        try {
            const recovered = await app.inject({ method: 'GET', url: `/v1/ephemeral-runners/activations?draftId=${draftId}`, headers });
            expect(recovered.statusCode).toBe(200);
            expect(recovered.json()).toMatchObject({ activationId: request.activationId, state: 'closed', closeReason: 'revoked' });
            const canceled = await app.inject({ method: 'DELETE', url, headers });
            expect(canceled.statusCode).toBe(200);
            expect(canceled.json()).toMatchObject({ state: 'closed', closeReason: 'revoked' });
            expect((await app.inject({ method: 'DELETE', url, headers })).json()).toEqual(canceled.json());
            expect(await db.ephemeralRunnerActivation.findUnique({ where: { id: siblingRequest.activationId } })).toMatchObject({ state: 'pending' });
            expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: siblingRequest.activationId })).toMatchObject({ state: 'closed', closeReason: 'revoked' });
            expect(await readSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId } })).toEqual({ status: 'present', record: rewritten.status === 'updated' ? rewritten.record : null });
        } finally {
            await app.close();
        }
    });

    it('reserves one activation without runtime rows and closes it only after a successful draft tombstone', async () => {
        const { account, draftId, draft, request, options } = await activationFixture();
        const [created, concurrentRetry] = await Promise.all([
            createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options),
            createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options),
        ]);
        expect(concurrentRetry).toEqual(created);
        expect(created).toMatchObject({ status: 'created', activation: { state: 'pending', creatorAccountId: account.id, draftId } });
        expect(await db.session.count({ where: { id: created.status === 'created' ? created.activation.sessionId : '' } })).toBe(0);
        expect(await db.machine.count({ where: { id: created.status === 'created' ? created.activation.machineId : '' } })).toBe(0);
        expect(await db.accessKey.count({ where: { accountId: account.id } })).toBe(0);
        expect(await createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options)).toEqual(created);
        expect(await createEphemeralRunnerActivation({
            creatorAccountId: account.id,
            request: { ...request, workspace: { kind: 'endpoint_home' } },
        }, options)).toEqual({ status: 'conflict' });
        expect(await db.ephemeralRunnerActivation.findUnique({ where: { id: request.activationId } }))
            .toMatchObject({ workspacePolicy: 'choose_on_endpoint' });
        expect(await createEphemeralRunnerActivation({ creatorAccountId: account.id, request: { ...request, activationId: randomUUID() } }, options)).toEqual({ status: 'conflict' });
        expect(await db.ephemeralRunnerActivation.count({ where: { creatorAccountId: account.id } })).toBe(1);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect(await readEphemeralRunnerActivation({ creatorAccountId: other.id, activationId: request.activationId })).toBeNull();
        const stale = await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId }, expectedRevision: draft.record.revision + 1, content: null });
        expect(stale.status).toBe('conflict');
        expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toMatchObject({ state: 'pending' });
        // Real database failure proves tombstone and activation closure share one transaction.
        await db.$executeRawUnsafe(`CREATE TRIGGER fail_activation_close BEFORE UPDATE ON "EphemeralRunnerActivation"
            WHEN NEW.state = 'closed' BEGIN SELECT RAISE(ABORT, 'injected activation close failure'); END`);
        try {
            await expect(mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId }, expectedRevision: draft.record.revision, content: null })).rejects.toThrow();
            expect(await readSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId } })).toMatchObject({ status: 'present', record: { revision: draft.record.revision } });
            expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toMatchObject({ state: 'pending' });
        } finally {
            await db.$executeRawUnsafe('DROP TRIGGER fail_activation_close');
        }
        await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId }, expectedRevision: draft.record.revision, content: null });
        expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toMatchObject({ state: 'closed', closeReason: 'canceled' });
    });

    it('binds exactly one signed endpoint and does not revive its claim after creator epoch change', async () => {
        const { account, request, options, activationKey } = await activationFixture();
        const created = await createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const binding = runnerActivationProjectionBindingV1(created.activation);
        const payload = runnerClaimPayload(binding);
        const foreign = signRunnerClaimV1({ payload, activationSecretKey: runnerActivationKeyFixture().secretKey });
        const ed25519 = { payload, signature: encodeBase64(tweetnacl.sign.detached(
            new TextEncoder().encode(createCanonicalJsonSigningInput(payload)),
            tweetnacl.sign.keyPair.fromSeed(activationKey.secretKey).secretKey), 'base64url') };
        for (const claim of [foreign, ed25519]) {
            expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)).toEqual({ status: 'unavailable' });
        }
        expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toMatchObject({ state: 'pending', claim: null });
        const first = signRunnerClaimV1({ payload, activationSecretKey: activationKey.secretKey });
        const second = signRunnerClaimV1({ payload: runnerClaimPayload(binding), activationSecretKey: activationKey.secretKey });
        const results = await Promise.all([first, second].map((claim) => claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)));
        expect(results.filter((result) => result.status === 'claimed')).toHaveLength(1);
        expect(results.filter((result) => result.status === 'unavailable')).toHaveLength(1);
        const winningClaim = results[0]?.status === 'claimed' ? first : second;
        expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim: winningClaim }, options)).toMatchObject({ status: 'claimed', claim: winningClaim });
        expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toMatchObject({ claim: winningClaim });
        expect(await db.session.count({ where: { id: binding.sessionId } })).toBe(0);
        expect(await db.machine.count({ where: { id: binding.machineId } })).toBe(0);
        expect(await db.accessKey.count({ where: { accountId: account.id,
            sessionId: binding.sessionId, machineId: binding.machineId } })).toBe(0);
        await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
        expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim: winningClaim }, options)).toEqual({ status: 'unavailable' });
        expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toMatchObject({ state: 'closed', closeReason: 'revoked' });
    });

    it('keeps creator cancellation final when a valid endpoint claim races it', async () => {
        const { account, request, options, activationKey } = await activationFixture();
        const created = await createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const claim = signRunnerClaimV1({ payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation)), activationSecretKey: activationKey.secretKey });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = await activationRouteApp();
        try {
            const [canceled] = await Promise.all([
                app.inject({ method: 'DELETE', url: `/v1/ephemeral-runners/activations/${request.activationId}`, headers: { authorization: `Bearer ${token}` } }),
                claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options),
            ]);
            expect(canceled.statusCode).toBe(200);
            expect(canceled.json()).toMatchObject({ state: 'closed', closeReason: 'canceled' });
            expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)).toEqual({ status: 'unavailable' });
            expect(await db.session.count({ where: { accountId: account.id } })).toBe(0);
            expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);
            expect(await db.accessKey.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it.each(['claimed', 'consented'] as const)('closes a %s activation and retains its verified endpoint binding', async (state) => {
        const { account, request, options, activationKey } = await activationFixture();
        const created = await createEphemeralRunnerActivation({ creatorAccountId: account.id, request }, options);
        if (created.status !== 'created') throw new Error('Activation setup failed');
        const claim = signRunnerClaimV1({ payload: runnerClaimPayload(runnerActivationProjectionBindingV1(created.activation)), activationSecretKey: activationKey.secretKey });
        expect((await claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)).status).toBe('claimed');
        if (state === 'consented') {
            // Persisted pre-Session lifecycle fixture; consent verification belongs to its producer.
            await db.ephemeralRunnerActivation.update({ where: { id: request.activationId }, data: { state } });
        }
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = await activationRouteApp();
        try {
            const response = await app.inject({ method: 'DELETE', url: `/v1/ephemeral-runners/activations/${request.activationId}`, headers: { authorization: `Bearer ${token}` } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ state: 'closed', closeReason: 'canceled', claim });
            expect(await claimEphemeralRunnerActivation({ activationId: request.activationId, claim }, options)).toEqual({ status: 'unavailable' });
        } finally {
            await app.close();
        }
    });

    it('reconciles an already materialized activation without canceling its Session or Machine', async () => {
        const fixture = await materializationFixture();
        const { account, draftId, draft, activationRequest: request } = fixture;
        const binding = runnerActivationProjectionBindingV1(fixture.created.activation);
        // Reach the materialized state through the canonical transaction rather than
        // seeding rows: cancellation must reconcile a genuinely materialized winner.
        expect(await materializeEphemeralRunner({
            creatorAccountId: account.id,
            request: materializationRequest(fixture),
            authentication: presentUserAuthentication,
            env: process.env,
        })).toEqual({ status: 'materialized', result: {
            v: 1, activationId: request.activationId, sessionId: binding.sessionId, machineId: binding.machineId,
        } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = await activationRouteApp();
        const headers = { authorization: `Bearer ${token}` };
        try {
            const response = await app.inject({ method: 'DELETE', url: `/v1/ephemeral-runners/activations/${request.activationId}`, headers });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ state: 'materialized', closeReason: null, sessionId: binding.sessionId, machineId: binding.machineId });
            expect((await app.inject({ method: 'GET', url: `/v1/ephemeral-runners/activations?draftId=${draftId}`, headers })).statusCode).toBe(404);
            expect((await mutateSessionDraft({ accountId: account.id, address: { kind: 'newSession', draftId }, expectedRevision: draft.record.revision, content: null })).status).toBe('updated');
            expect(await readEphemeralRunnerActivation({ creatorAccountId: account.id, activationId: request.activationId })).toEqual(response.json());
            expect(await db.session.findUnique({ where: { id: binding.sessionId } })).not.toBeNull();
            expect(await db.machine.findUnique({ where: { id: binding.machineId } })).toMatchObject({ revokedAt: null });
            expect(await db.accessKey.count({ where: { accountId: account.id, sessionId: binding.sessionId, machineId: binding.machineId } })).toBe(1);
        } finally {
            await app.close();
        }
    });

});
