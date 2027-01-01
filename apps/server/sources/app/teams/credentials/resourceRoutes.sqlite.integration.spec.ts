import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createEncryptionFixtureAccount } from "@/app/deployments/deploymentAccountRecipient.testkit";
import { plainPrivateLabel, prepareCurrentE2eePrivateLabelForAccount, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { projectTeamCredentialResourceDisplayNameForRecipient } from "./privateLabels";
import { captureSqliteTransactionModes } from '@/testkit/observeSqliteRequests';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TeamCredentialSourceCandidateListOutputV1Schema } from "@happier-dev/protocol/teams";
import type { InjectOptions, FastifyInstance, RouteOptions } from "fastify";
import { ClusterAdapter, MessageType, type ClusterMessage } from "socket.io-adapter";
import { io as connect } from "socket.io-client";

import {
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    computeTeamCredentialSourceMemberKeyV1,
    createTeamCredentialDirectMaterialStoredV1,
    encodeSessionTeamCredentialSlotKeyV1,
    TeamCredentialResourceErrorV1Schema,
    TeamCredentialResourceSummaryV1Schema,
    teamCredentialExternalApiKeyLabelPrivateLabelBindingV1,
} from "@happier-dev/protocol/teams";
import { verifyPeerTcpTunnelRelayAuthorizationV2 } from "@happier-dev/protocol/machines/peer/mediation/tunnel/authorization";
import {
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent,
    decodePeerTcpTunnelBinaryFrameV2,
    encodePeerTcpTunnelBinaryFrameV2,
    encodePasswordCredentialFieldV1,
    PeerTcpTunnelRelayAuthorizationPayloadV2Schema,
    type AccountPasswordCredentialV1,
    type PeerTcpTunnelRelayEnvelope,
    API_TOKEN_FULL_GRANT_V1,
    ApiTokenGrantV1Schema,
    PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER,
} from "@happier-dev/protocol";
import type { ProviderConnectionId } from "@happier-dev/protocol/providers/ids";
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceCatalogEntryV1Schema,
    TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema } from "@happier-dev/protocol/teams/credentials/resourceV1";

import { createQualifiedConnectedAccountGroupDigest, createQualifiedConnectedAccountIdentityDigest, createQualifiedConnectedAccountServiceDigest } from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";
import { createConnectedServiceCredentialRevision } from "@/app/api/routes/connect/credentials/credentialRevision";
import { mutateQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredentialHealth } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { isRestrictedAuthTokenDeniedForRoute } from "@/app/api/utils/apiTokenRouteAdmission";
import { getMachineSocketRoom, getSocketRooms, getUserMachinesSocketRoom } from "@/app/api/socketRooms";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { peerMediationGrantSigningEnv } from "@/testkit/env";
import { startRedisAdapterRecoveryCluster } from "@/testkit/redisAdapterRecoveryCluster";
import { getMachineDaemonPresenceInventory } from "@/app/machines/machineDaemonPresence";
import { logger } from "@/utils/logging/log";

import { registerTeamCredentialResourceRoutes } from "./registerTeamCredentialResourceRoutes";
import { projectTeamCredentialResourceSummaryInTx, readTeamCredentialCatalogInTx } from "./resourceRead";
import { resolveTeamCredentialSourceMemberCurrentnessInTx } from "./resourceSourceResolver";
import { inTx } from "@/storage/inTx";
import { recordConnectedServiceAccountProfileChange } from "@/app/api/routes/connect/connectedServicesAccountProfileChange";
import { TEAM_CHANGE_ENTITY_ID, publishTeamChangedInTx } from "../teamChanges";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { ChangesResponseSchema } from "@happier-dev/protocol/changes";
import { recordTeamCredentialDirectDeliveryActivityInTx } from "./resourceActivity";
import { computeTeamCredentialNativeBindingReadDigestV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { createNativeSessionTeamCredentialFixture, TEST_AUTHENTICATION } from './sessionBinding.testkit';
import { writeSessionTeamCredentialBindingsInTx, stampSessionTeamCredentialNativeDeliveryInTx,
    completeSessionTeamCredentialNativeDeliveryInTx, submitSessionTeamCredentialNativeDeliveryInTx,
    readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx } from './sessionBinding';
import { readSessionTeamCredentialNativeSelectionInTx } from './nativeDeliveryRead';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { createTeamCredentialResourceTestBrokerDispatcher } from "@/app/api/routes/providers/externalProviderBrokerDispatcher";
import { readPeerMediationFeatureEnv } from "@/app/features/catalog/readFeatureEnv";

describe("Team credential resource routes (SQLite integration)", () => {
    afterEach(() => vi.restoreAllMocks());
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    const catalogRouteConfigs = new Map<string, RouteOptions["config"]>();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "team-credential-resource-routes-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`,
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED: "1",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
                // The external Provider API is deployment-ready only when the
                // broker relay can mint route grants (`teamsFeature.ts`), so a
                // ready Home carries the same signing substrate production needs.
                ...peerMediationGrantSigningEnv(),
            },
        });
        app = createAuthenticatedTestApp();
        app.addHook("onRoute", (route: RouteOptions) => {
            if (route.url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1
                || route.url === "/v1/teams/credential-resources/entitled/list") {
                catalogRouteConfigs.set(route.url, route.config);
            }
        });
        registerTeamCredentialResourceRoutes(app);
        changesRoutes(app);
        await app.ready();
    }, 180_000);

    afterAll(async () => {
        if (app) await app.close();
        if (harness) await harness.close();
    });

    it("narrows the recipient HTTP catalog to one resource without bypassing entitlement", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Exact HTTP catalog" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: "owner" },
            { teamId: team.id, accountId: recipient.id, role: "member" },
        ] });
        const resources = await Promise.all(["First", "Selected"].map(displayName => db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName, sourceBindingJson: "{}",
            disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", allMembersDeliveryMode: "brokered",
        } })));
        const input = { teamId: team.id, resourceId: resources[1]!.id };
        const read = (payload = input) => post("/v1/teams/credential-resources/entitled/list", recipient.id, payload);
        const result = await read();
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json().resources.map((row: { id: string }) => row.id)).toEqual([resources[1]!.id]);
        expect(result.json().nextCursor).toBeNull();
        for (const url of ["/v1/teams/credential-resources/entitled/list", TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1]) {
            const payload = url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1
                ? { teamIds: [team.id] } : input;
            const custodian = await post(url, owner.id, payload);
            expect(custodian.statusCode, custodian.body).toBe(200);
            expect(custodian.json().resources).toEqual([]);
            const member = await post(url, recipient.id, payload);
            expect(member.statusCode, member.body).toBe(200);
            expect(member.json().resources.map((row: { id: string }) => row.id)).toEqual(
                url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 ? resources.map(row => row.id).sort() : [resources[1]!.id]);
        }
        const foreign = await db.teamCredentialResource.create({ data: {
            id: `zz-foreign-${team.id}`, teamId: team.id, custodianAccountId: recipient.id,
            displayName: "Member source", sourceBindingJson: "{}", disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed", allMembersDeliveryMode: "brokered",
        } });
        for (const url of ["/v1/teams/credential-resources/entitled/list", TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1]) {
            const payload = url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1
                ? { teamIds: [team.id], limit: 1 } : { teamId: team.id, limit: 1 };
            const page = await post(url, owner.id, payload);
            expect(page.statusCode, page.body).toBe(200);
            expect(page.json().resources.map((row: { id: string }) => row.id)).toEqual([foreign.id]);
            expect(page.json().nextCursor).toBeNull();
        }
        await db.teamCredentialResource.update({ where: { id: resources[1]!.id }, data: { allMembersDeliveryMode: null } });
        const withdrawn = await read();
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        expect(withdrawn.json().resources).toEqual([]);
        const otherTeam = await db.team.create({ data: { name: "Unrelated" } });
        const hidden = await read({ ...input, teamId: otherTeam.id });
        expect(hidden.statusCode).toBe(404);
        await db.teamMembership.create({ data: { teamId: otherTeam.id, accountId: recipient.id, role: 'member' } });
        const wrongTeam = await read({ teamId: otherTeam.id, resourceId: resources[0]!.id });
        expect(wrongTeam.statusCode, wrongTeam.body).toBe(200);
        expect(wrongTeam.json().resources).toEqual([]);
    });

    it('selects only the authenticated custodian direct sources and observes authority changes', async () => {
        const owner = await createAccount();
        const foreign = await createAccount();
        const team = await db.team.create({ data: { name: 'Custodian selection' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: foreign.id, role: 'member' },
        ] });
        const source = { v: 1, kind: 'provider_connection', connectionId: 'pc_source',
            connectionSecurityFingerprint: 'connection-security:v1:test', credentialSlotId: 'apiKey' };
        const base = { teamId: team.id, displayName: 'Direct source', sourceBindingJson: JSON.stringify(source),
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed', allMembersDeliveryMode: 'direct' };
        const owned = await db.teamCredentialResource.create({ data: { ...base, custodianAccountId: owner.id } });
        await db.teamCredentialResource.createMany({ data: [
            { ...base, custodianAccountId: foreign.id },
            { ...base, custodianAccountId: owner.id, enabled: false },
            { ...base, custodianAccountId: owner.id, disclosureCeiling: 'brokered_only' },
        ] });
        const read = () => post('/v1/teams/credential-resources/list', owner.id, { scope: 'custodian', filter: 'direct' });
        const selected = await read();
        expect(selected.statusCode, selected.body).toBe(200);
        expect(selected.json().resources.map((row: { id: string }) => row.id)).toEqual([owned.id]);
        const lean = await post('/v1/teams/credential-resources/list', owner.id,
            { scope: 'custodian', filter: 'direct', projection: 'sources' });
        expect(lean.statusCode, lean.body).toBe(200);
        expect(lean.json()).toMatchObject({ resources: [], directSources: [{ id: owned.id, teamId: team.id, source }] });
        const forged = await post('/v1/teams/credential-resources/list', owner.id,
            { scope: 'custodian', filter: 'direct', custodianAccountId: foreign.id });
        expect(forged.statusCode).toBe(400);
        await db.teamCredentialResource.update({ where: { id: owned.id }, data: { custodianAccountId: foreign.id } });
        expect((await read()).json().resources).toEqual([]);
        await db.teamCredentialResource.update({ where: { id: owned.id }, data: { custodianAccountId: owner.id, revision: { increment: 1 } } });
        expect((await read()).json().resources).toContainEqual(expect.objectContaining({ id: owned.id, revision: owned.revision + 1 }));
        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: owner.id } }, data: { status: 'suspended' } });
        expect((await read()).json().resources).toEqual([]);
    });

    async function post(url: string, actorAccountId: string, payload: InjectOptions["payload"], authenticationEvidence?: unknown) {
        return await app.inject({
            method: "POST",
            url,
            headers: {
                "x-test-user-id": actorAccountId,
                ...(authenticationEvidence === undefined
                    ? {}
                    : { "x-test-authentication-evidence": JSON.stringify(authenticationEvidence) }),
            },
            payload,
        });
    }

    it('refuses an installed native private read with no accepted binding without falling back to direct material', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: actor.id,
            metadata: '{}', installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), active: true } });
        const body = { purpose: 'vendor_native_binding' as const, homeId: 'home', teamId: 'team', resourceId: 'resource',
            sessionId: 'session', managedId: 'managed', bindingKey: 'not-accepted', expectedResourceRevision: 1,
            expectedSourceRevision: 'source', expectedProviderTicket: 'ticket', machineId: machine.id,
            installationId: machine.installationId! };
        const proof = signMachineInstallationProof({ payload: { version: 1, machineId: body.machineId,
            installationId: body.installationId, accountId: actor.id,
            nativeCredentialBindingRead: { requestBodyDigest: computeTeamCredentialNativeBindingReadDigestV1(body) } },
            privateKey: keys.secretKey });
        const response = await post('/v2/teams/team/credential-resources/resource/direct-material', actor.id, { ...body, proof });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status: 'unavailable', reason: 'binding_unavailable' });
        expect(response.body).not.toContain('placeholder');
    });

    it('discloses only a confirmed native placeholder to the accepted current installed Session guest', async () => {
        const f = await createNativeSessionTeamCredentialFixture();
        const keys = installationKeyPairFixture();
        await db.machine.update({ where: { id: f.guest.id }, data: { active: true,
            metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
        await db.session.update({ where: { id: f.session.id }, data: { active: true } });
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: f.creator.id,
            machineId: f.guest.id, sessionId: f.session.id, data: 'opaque-native-key' }))).resolves.toMatchObject({ ok: true });
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, { sessionId: f.session.id,
            accountId: f.creator.id, intents: [f.intent], authentication: TEST_AUTHENTICATION }))).resolves.toEqual({ ok: true });
        const pending = await inTx(tx => readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId: f.session.id }));
        if (!pending.ok) throw new Error(pending.code);
        const facet = pending.binding.safeFacet;
        const body = { purpose: 'vendor_native_binding' as const, homeId: f.homeId, teamId: f.team.id, resourceId: f.credential.id,
            sessionId: f.session.id, managedId: f.row.id, bindingKey: facet.bindingKey,
            expectedResourceRevision: f.credential.revision, expectedSourceRevision: facet.sourceRevision,
            expectedProviderTicket: facet.providerTicket, machineId: f.guest.id, installationId: f.guest.installationId! };
        const sign = (value: typeof body, privateKey = keys.secretKey) => ({ ...value, proof: signMachineInstallationProof({
            payload: { version: 1, machineId: value.machineId, installationId: value.installationId, accountId: f.creator.id,
                nativeCredentialBindingRead: { requestBodyDigest: computeTeamCredentialNativeBindingReadDigestV1(value) } }, privateKey }) });
        const path = `/v2/teams/${f.team.id}/credential-resources/${f.credential.id}/direct-material`;
        const read = (value = sign(body), actor = f.creator.id) => post(path, actor, value);
        expect((await read()).json()).toEqual({ status: 'prepared', binding: facet });
        await expect(inTx(tx => stampSessionTeamCredentialNativeDeliveryInTx(tx, { sessionId: f.session.id,
            accountId: f.creator.id, response: f.sourceResponse, authentication: TEST_AUTHENTICATION }))).resolves.toMatchObject({ ok: true });
        expect((await read()).json()).toEqual({ status: 'prepared', binding: facet });
        const complete = async (outcome: 'confirmed' | 'unknown', onSubmitted?: () => Promise<void>) => {
            const mutation = { sessionId: f.session.id, accountId: f.creator.id, bindingKey: facet.bindingKey,
                requestId: crypto.randomUUID(), expectedResourceRevision: f.credential.revision,
                expectedSourceRevision: facet.sourceRevision, expectedProviderTicket: facet.providerTicket,
                operation: 'install' as const, authentication: TEST_AUTHENTICATION };
            const submitted = await inTx(tx => submitSessionTeamCredentialNativeDeliveryInTx(tx, mutation));
            if (!submitted.ok) return submitted;
            const cohort = await inTx(tx => readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx(tx, {
                accountId: mutation.accountId, request: { ...mutation, managedId: pending.binding.managedId },
                authentication: mutation.authentication,
            }));
            if (!cohort.ok) throw new Error('Expected qualified submitted native cohort');
            const completion = { ...mutation, outcome, appliedPolicy: {
                ownedBindingKeys: cohort.ownedBindings.map(row => row.safeFacet.bindingKey),
                desiredBindingKeys: cohort.desiredBindings.map(row => row.safeFacet.bindingKey),
            } };
            await onSubmitted?.();
            return inTx(tx => completeSessionTeamCredentialNativeDeliveryInTx(tx, completion));
        };
        await expect(complete('confirmed', async () => {
            expect((await read()).json()).toEqual({ status: 'unavailable', reason: 'installation_unknown' });
        })).resolves.toMatchObject({ ok: true });
        const ready = await read();
        expect(ready.statusCode, ready.body).toBe(200);
        expect(ready.json()).toMatchObject({ status: 'ready', binding: facet, placeholder: expect.any(String),
            model: { selection: { deliveryMode: 'vendor-native', modelId: f.intent.resourceId ? f.intent.providerModelSelection?.modelId : '' } } });
        expect(ready.body).not.toContain('authorizationTicket');
        expect(ready.body).not.toContain('selectedSecretBindingId');
        const unboundSession = await db.session.create({ data: { accountId: f.creator.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        expect((await read(sign({ ...body, sessionId: unboundSession.id }))).json()).toEqual({ status: 'unavailable', reason: 'binding_removed' });
        const foreignSession = await db.session.create({ data: { accountId: f.stranger.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        for (const value of [sign({ ...body, sessionId: foreignSession.id }), sign({ ...body, machineId: f.controller.id }),
            { ...sign(body), bindingKey: 'tampered-binding' }]) {
            expect((await read(value)).json()).toEqual({ status: 'unavailable', reason: 'binding_unavailable' });
        }
        expect((await read(sign(body), f.stranger.id)).json()).toEqual({ status: 'unavailable', reason: 'binding_unavailable' });
        await expect(complete('unknown')).resolves.toMatchObject({ ok: true });
        expect((await read()).json()).toEqual({ status: 'unavailable', reason: 'installation_unknown' });
        await db.machine.update({ where: { id: f.guest.id }, data: { installationId: crypto.randomUUID() } });
        expect((await read()).json()).toEqual({ status: 'unavailable', reason: 'binding_unavailable' });
    });

    async function get(url: string, actorAccountId: string, authenticationEvidence?: unknown) {
        return await app.inject({
            method: "GET",
            url,
            headers: {
                "x-test-user-id": actorAccountId,
                ...(authenticationEvidence === undefined
                    ? {}
                    : { "x-test-authentication-evidence": JSON.stringify(authenticationEvidence) }),
            },
        });
    }

    async function createAccount() {
        return await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
    }

    it('shares a connected Account with a friend who belongs to no Team', async () => {
        const [owner, recipient, unrelated] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        await makeShareEligibleForTest(owner.id, recipient.id);
        const account = { service: { pluginId: 'test.connected-account', localId: 'subscription' }, accountId: 'source' };
        const written = await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref: account, authenticationModeId: 'import', expectedCredentialRevision: null,
            content: { t: 'plain', v: { accessToken: 'synthetic-credential' } }, metadata: { kind: 'oauth', scopes: [] },
        });
        expect(written.status).toBe('written');
        const source = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: owner.id } });
        const broker = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, metadata: '{}', kind: 'persistent',
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resourceId = crypto.randomUUID();
        const draft = {
            teamId: null, resourceId, displayName: plainPrivateLabel('Personal share'),
            source: { v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: source.id },
            deliveryPolicy: { preferredAllowedModes: ['brokered'] }, sessionUsePolicy: 'personal_allowed',
            brokerPlacement: { kind: 'machine', machineId: broker.id }, requestPolicy: null, allMembersAllowedRoutes: null,
            groupGrants: [], memberGrants: [], usageLimits: [],
        };
        const create = (accountId: string) => post('/v1/teams/credential-resources/create', owner.id, {
            ...draft, accountGrants: [{ accountId, allowedRoutes: ['brokered'] }],
        });
        const list = (accountId: string, includeAccountShares = true) => post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, accountId, {
            teamIds: [], ...(includeAccountShares ? { includeAccountShares: true } : {}),
        });
        const refused = await create(unrelated.id);
        expect(refused.json()).toMatchObject({ error: 'invalid_audience' });
        const retiredResourceId = crypto.randomUUID();
        await inTx(tx => recordTeamCredentialDirectDeliveryActivityInTx(tx, {
            teamId: null, ownerAccountId: unrelated.id, resourceId: retiredResourceId,
            recipientAccountId: recipient.id, subjectDisplayName: plainPrivateLabel('Earlier delivery'),
        }));
        const retired = await post('/v1/teams/credential-resources/create', owner.id, {
            ...draft, resourceId: retiredResourceId,
            accountGrants: [{ accountId: recipient.id, allowedRoutes: ['brokered'] }],
        });
        expect(retired.statusCode, retired.body).toBe(404);
        expect(retired.json()).toEqual({ error: 'not_found_or_not_visible' });
        const shared = await create(recipient.id);
        expect(shared.statusCode, shared.body).toBe(200);
        expect(shared.json()).toMatchObject({ id: resourceId, teamId: null, accountGrants: [{ accountId: recipient.id }] });
        expect((await list(unrelated.id)).json()).toMatchObject({ resources: [] });
        expect((await list(recipient.id, false)).json()).toMatchObject({ resources: [] });
        const received = await list(recipient.id);
        expect(received.statusCode, received.body).toBe(200);
        expect(received.json()).toMatchObject({ resources: [{ id: resourceId, teamId: null, mayBroker: true }] });
        expect(received.json().resources[0]).not.toHaveProperty('poolMemberEligible');

        await db.userRelationship.deleteMany({ where: { fromUserId: owner.id, toUserId: recipient.id } });
        await db.account.update({ where: { id: recipient.id }, data: { name: 'Former friend' } });
        const held = await post('/v1/teams/credential-resources/source-resources/list', owner.id, {
            source: { v: 1, kind: 'connected_account', target: { kind: 'account', account } }, includeAccountShares: true,
        });
        expect(held.statusCode, held.body).toBe(200);
        expect(held.json().resources).toContainEqual(expect.objectContaining({
            id: resourceId, accountGrantProfiles: [{ accountId: recipient.id, displayName: 'Former friend' }],
        }));
        const changed = await post('/v1/teams/credential-resources/update', owner.id, {
            resourceId, expectedRevision: shared.json().revision, displayName: plainPrivateLabel('Edited share'),
        });
        expect(changed.statusCode, changed.body).toBe(200);
        expect((await list(recipient.id)).json()).toMatchObject({
            resources: [{ id: resourceId, mayBroker: true, displayName: { content: { t: 'plain', v: 'Edited share' } } }],
        });

        const withdrawn = await post('/v1/teams/credential-resources/audience/set', owner.id, {
            resourceId, expectedRevision: changed.json().revision, allMembersAllowedRoutes: null,
            groupGrants: [], memberGrants: [], accountGrants: [],
        });
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        expect((await list(recipient.id)).json()).toMatchObject({ resources: [] });
    });

    it('reports the saved access-only expiry failure on an existing share', async () => {
        const owner = await createAccount();
        const team = await db.team.create({ data: { name: 'Access-only source' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const account = { service: { pluginId: 'test.connected-account', localId: 'subscription' }, accountId: 'imported' };
        const message = "This imported Muse login doesn't report when it expires. Reconnect it with Meta sign-in to share it natively.";
        const directExportFailure = { code: 'access_only_expiry_unavailable' as const, message };
        const directExportContract = 'happier.team-credential-access-only-connected-account-direct.v1' as const;
        const created = await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref: account, authenticationModeId: 'import', expectedCredentialRevision: null,
            content: { t: 'plain', v: { accessToken: 'synthetic-credential' } }, metadata: { kind: 'oauth', scopes: [] },
            directExportContract, contributionContractVersion: 'test-contribution',
        });
        if (created.status !== 'written') throw new Error(`unexpected credential create: ${created.status}`);
        expect(await mutateQualifiedConnectedServiceCredentialHealth({ accountId: owner.id, ref: account,
            expectedCredentialRevision: created.credentialRevision, expectedConfigurationRevision: created.configurationRevision,
            health: { v: 1, status: 'connected', reconnectRequired: false },
            exportProjection: { directExportContract, contributionContractVersion: 'test-contribution', directExportFailure },
        })).toMatchObject({ status: 'written' });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: owner.id } });
        const source = { v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: credential.id };
        const resourceId = `A${'群"\\'.repeat(85)}`;
        const draft = { teamId: team.id, resourceId, displayName: plainPrivateLabel('Imported source'), source,
            deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] }, sessionUsePolicy: 'personal_allowed',
            brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: null,
            groupGrants: [], memberGrants: [], usageLimits: [] };
        const { result: candidates, readSnapshots, writeTransactions } = await captureSqliteTransactionModes('Team', () =>
            post('/v1/teams/credential-resources/sources/list', owner.id, { teamId: team.id }));
        expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
        expect(candidates.statusCode, candidates.body).toBe(200);
        expect(candidates.json()).toMatchObject({ candidates: [{ directExportSupport: 'supported' }] });
        expect(candidates.json().candidates[0].directExportFailure).toBeUndefined();
        const brokered = await post('/v1/teams/credential-resources/create', owner.id,
            { ...draft, deliveryPolicy: { preferredAllowedModes: ['brokered'] } });
        expect(brokered.statusCode, brokered.body).toBe(200);
        const resource = await post('/v1/teams/credential-resources/get', owner.id, { resourceId });
        expect(resource.statusCode, resource.body).toBe(200);
        expect(resource.json()).toMatchObject({ directExportSupport: 'supported', directExportFailure });
        const shared = await post('/v1/teams/credential-resources/source-resources/list', owner.id,
            { source: { v: 1, kind: 'connected_account', target: { kind: 'account', account } } });
        expect(shared.statusCode, shared.body).toBe(200);
        expect(shared.json()).toMatchObject({ resources: [{ id: resourceId, directExportFailure,
            team: { id: team.id, name: 'Access-only source' } }] });
        const widened = await post('/v1/teams/credential-resources/update', owner.id, { resourceId,
            expectedRevision: resource.json().revision, deliveryPolicy: draft.deliveryPolicy });
        expect(widened.statusCode, widened.body).toBe(400);
        expect(widened.json()).toEqual({ error: directExportFailure.code, message });

        const nextResourceId = 'Z-next';
        const secondResource = await post('/v1/teams/credential-resources/create', owner.id,
            { ...draft, resourceId: nextResourceId, deliveryPolicy: { preferredAllowedModes: ['brokered'] } });
        expect(secondResource.statusCode, secondResource.body).toBe(200);
        const firstPage = await post('/v1/teams/credential-resources/list', owner.id, { teamId: team.id, limit: 1 });
        expect(firstPage.statusCode, firstPage.body).toBe(200);
        expect(firstPage.json()).toMatchObject({ resources: [{ id: resourceId }], nextCursor: expect.any(String) });
        const nextPage = await post('/v1/teams/credential-resources/list', owner.id,
            { teamId: team.id, limit: 1, cursor: firstPage.json().nextCursor });
        expect(nextPage.statusCode, nextPage.body).toBe(200);
        expect(nextPage.json()).toMatchObject({ resources: [{ id: nextResourceId }], nextCursor: null });
    });

    it('lets only the sharer withdraw quota visibility while its broker is unavailable', async () => {
        const [owner, manager, recipient] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const team = await db.team.create({ data: { name: 'Shared quota visibility' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: manager.id, role: 'admin' },
            { teamId: team.id, accountId: recipient.id, role: 'member' },
        ] });
        const service = { pluginId: 'test.connected-account', localId: 'shared-quota' };
        const account = { service, accountId: 'custodian-credential' };
        expect(await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref: account, authenticationModeId: 'oauth', expectedCredentialRevision: null,
            content: { t: 'plain', v: { accessToken: 'synthetic-credential' } }, metadata: { kind: 'oauth', scopes: [] },
        })).toMatchObject({ status: 'written' });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: owner.id } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: storedPlainPrivateLabel('Shared quota'),
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_account',
                target: { kind: 'account', account }, credentialIncarnation: credential.id }),
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', allMembersDeliveryMode: 'brokered',
        } });
        const get = () => post('/v1/teams/credential-resources/get', owner.id, { resourceId: resource.id });
        const before = await get();
        expect(before.statusCode, before.body).toBe(200);
        expect(before.json()).toMatchObject({ quotaVisible: true, revision: resource.revision });
        const patch = { resourceId: resource.id, expectedRevision: resource.revision, quotaVisible: false };
        for (const actor of [manager, recipient]) {
            const refused = await post('/v1/teams/credential-resources/update', actor.id, patch);
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: 'resource_forbidden' });
        }
        const disabled = await post('/v1/teams/credential-resources/update', owner.id, patch);
        expect(disabled.statusCode, disabled.body).toBe(200);
        expect(disabled.json()).toEqual({ resourceId: resource.id, revision: resource.revision });
        expect((await get()).json()).toMatchObject({ quotaVisible: false, revision: resource.revision });
    });

    it.each(['oauth', 'token'] as const)('refuses direct Team sharing for a Vercel Gateway purpose using %s', async (authenticationModeId) => {
        const owner = await createAccount();
        const member = await createAccount();
        const admin = await createAccount();
        const team = await db.team.create({ data: { name: 'Brokered model purpose' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
            { teamId: team.id, accountId: admin.id, role: 'admin' },
        ] });
        const broker = await db.machine.create({ data: {
            id: `gateway-broker-${owner.id}`, accountId: owner.id, metadata: '{}', kind: 'persistent',
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const service = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' };
        const account = { service, accountId: 'granted-team' };
        const created = await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref: account, authenticationModeId, expectedCredentialRevision: null,
            ...(authenticationModeId === 'token' ? {
                content: { t: 'plain', v: { token: 'synthetic-credential' } } as const,
                metadata: { kind: 'token' as const, scopes: [] },
                directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
                contributionContractVersion: 'test-contribution',
            } : {
                content: { t: 'plain', v: { accessToken: 'synthetic-credential' } } as const,
                metadata: { kind: 'oauth' as const, scopes: [] },
            }),
        });
        expect(created).toMatchObject({ status: 'written' });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: owner.id } });
        const source = {
            v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: credential.id,
        };
        const qualified = { ...source, providerPurpose: {
            consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' },
            purpose: 'model-inference',
        } };
        const resourceId = `brokered-purpose-${owner.id}`;
        const draft = { teamId: team.id, resourceId, displayName: plainPrivateLabel('Gateway models'), source: qualified,
            deliveryPolicy: { preferredAllowedModes: ['brokered'] }, sessionUsePolicy: 'personal_allowed',
            brokerPlacement: { kind: 'machine', machineId: broker.id }, requestPolicy: null, allMembersAllowedRoutes: ['brokered'],
            groupGrants: [], memberGrants: [], usageLimits: [] };
        for (const preferredAllowedModes of [['direct'], ['brokered', 'direct']]) {
            const refused = await post('/v1/teams/credential-resources/create', owner.id, {
                ...draft, resourceId: `${resourceId}-${preferredAllowedModes.join('-')}`, deliveryPolicy: { preferredAllowedModes },
            });
            expect.soft(refused.statusCode, refused.body).toBe(400);
            expect.soft(refused.json()).toEqual({ error: 'disclosure_not_allowed' });
        }
        const unauthorized = await post('/v1/teams/credential-resources/create', member.id, draft);
        expect.soft(unauthorized.statusCode, unauthorized.body).toBe(403);
        expect.soft(unauthorized.json()).toEqual({ error: 'forbidden' });
        const foreign = await post('/v1/teams/credential-resources/create', admin.id, draft);
        expect.soft(foreign.json(), foreign.body).toEqual({ error: 'source_replaced_or_missing' });

        const brokered = await post('/v1/teams/credential-resources/create', owner.id, draft);
        expect(brokered.statusCode, brokered.body).toBe(200);
        const resource = await post('/v1/teams/credential-resources/get', owner.id, { resourceId });
        expect(resource.json()).toMatchObject({ source: qualified, directExportSupport: 'unsupported' });
        const revision = resource.json().revision;
        const directAudience = await post('/v1/teams/credential-resources/audience/set', owner.id, {
            resourceId, expectedRevision: revision, allMembersAllowedRoutes: ['direct'], groupGrants: [], memberGrants: [],
        });
        expect(directAudience.json()).toEqual({ error: 'disclosure_not_allowed' });
        const directUpdate = await post('/v1/teams/credential-resources/update', owner.id, {
            resourceId, expectedRevision: revision, deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] },
        });
        expect(directUpdate.json()).toEqual({ error: 'disclosure_not_allowed' });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({
            kind: 'connected_account', service, connectedAccountId: account.accountId,
        });
        const resolveMember = (deliveryMode: 'brokered' | 'direct') => inTx(tx => resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
            custodianAccountId: owner.id, source: qualified, sourceMemberKey, deliveryMode,
        }));
        await expect(resolveMember('direct')).resolves.toEqual({ status: 'unavailable', reason: 'unsupported_direct_source' });
        await expect(resolveMember('brokered')).resolves.toMatchObject({ status: 'current' });

        const replacement = await post('/v1/teams/credential-resources/update', owner.id, {
            resourceId, expectedRevision: revision, replacement: { custodian: { source,
                deliveryPolicy: draft.deliveryPolicy, brokerPlacement: draft.brokerPlacement } },
        });
        expect(replacement.statusCode, replacement.body).toBe(200);
        expect(replacement.json()).toEqual({ resourceId, revision: revision + 1 });
        const stale = await post('/v1/teams/credential-resources/update', owner.id, {
            resourceId, expectedRevision: revision, replacement: { custodian: { source: qualified,
                deliveryPolicy: draft.deliveryPolicy, brokerPlacement: draft.brokerPlacement } },
        });
        expect(stale.json()).toEqual({ error: 'resource_changed' });
        const retained = await post('/v1/teams/credential-resources/get', owner.id, { resourceId });
        expect(retained.json()).toMatchObject({ source, directExportSupport: authenticationModeId === 'token' ? 'supported' : 'unsupported' });
    });

    it('refuses direct sharing and repair when the connected Account value stays in its Broker', async () => {
        const [owner, laterMember] = await Promise.all([createAccount(), createAccount()]);
        const team = await db.team.create({ data: { name: 'Broker Account sharing' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const service = { pluginId: 'test.connected-account', localId: 'broker-account' };
        const account = { service, accountId: 'oauth-account' };
        expect(await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref: account, authenticationModeId: 'oauth', expectedCredentialRevision: null,
            content: { t: 'plain', v: { brokerId: 'hosted-test-broker' } },
            metadata: { kind: 'oauth', scopes: [], secretLocation: 'broker' }, directExportContract: null,
        })).toMatchObject({ status: 'written' });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: owner.id } });
        const resourceId = `broker-account-${owner.id}`;
        const draft = { teamId: team.id, resourceId, displayName: plainPrivateLabel('Broker account'),
            source: { v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: credential.id },
            deliveryPolicy: { preferredAllowedModes: ['brokered'] }, sessionUsePolicy: 'personal_allowed',
            brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: ['brokered'],
            groupGrants: [], memberGrants: [], usageLimits: [] };
        const refused = await post('/v1/teams/credential-resources/create', owner.id, {
            ...draft, deliveryPolicy: { preferredAllowedModes: ['direct'] }, allMembersAllowedRoutes: ['direct'],
        });
        expect(refused.statusCode, refused.body).toBe(400);
        expect(refused.json()).toEqual({ error: 'disclosure_not_allowed' });
        await expect(db.teamCredentialResource.findUnique({ where: { id: resourceId } })).resolves.toBeNull();

        const shared = await post('/v1/teams/credential-resources/create', owner.id, draft);
        expect(shared.statusCode, shared.body).toBe(200);
        const details = await post('/v1/teams/credential-resources/get', owner.id, { resourceId });
        expect(details.json()).toMatchObject({ directExportSupport: 'unsupported' });
        const laterMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: laterMember.id, role: 'member' } });
        const edited = await post('/v1/teams/credential-resources/audience/set', owner.id, {
            resourceId, expectedRevision: details.json().revision, allMembersAllowedRoutes: null,
            groupGrants: [], memberGrants: [{ teamMembershipId: laterMembership.id, allowedRoutes: ['brokered'] }],
        });
        expect(edited.statusCode, edited.body).toBe(200);
        const setEnabled = (enabled: boolean, expectedRevision: number) =>
            post('/v1/teams/credential-resources/update', owner.id, { resourceId, expectedRevision, enabled });
        const disabled = await setEnabled(false, edited.json().revision);
        expect(disabled.statusCode, disabled.body).toBe(200);
        const suspended = await post('/v1/teams/credential-resources/get', owner.id, { resourceId });
        expect(suspended.json()).toMatchObject({ enabled: false });
        const resumed = await setEnabled(true, disabled.json().revision);
        expect(resumed.statusCode, resumed.body).toBe(200);
        const active = await post('/v1/teams/credential-resources/get', owner.id, { resourceId });
        expect(active.json()).toMatchObject({ enabled: true });

        const path = `/v2/teams/${team.id}/credential-resources/${resourceId}/direct-material`;
        const census = await get(`${path}?view=census`, owner.id);
        expect(census.statusCode, census.body).toBe(200);
        expect(census.json()).toMatchObject({ recipients: [], nextCursor: null });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({
            kind: 'connected_account', service, connectedAccountId: account.accountId,
        });
        const preparation = await get(`${path}?view=preparation&sourceMemberKey=${encodeURIComponent(sourceMemberKey)}`, owner.id);
        expect(preparation.json(), preparation.body).toEqual({ error: 'source_replaced_or_missing' });
        await expect(db.teamCredentialRecipientMaterial.count({ where: { resourceId } })).resolves.toBe(0);
    });

    it('refuses native Gateway sign-in before forwarding any native source request', async () => {
        const f = await createNativeSessionTeamCredentialFixture();
        const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'gateway-team' };
        const purpose = { consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' },
            purpose: 'model-inference' };
        await expect(mutateQualifiedConnectedServiceCredential({ accountId: f.custodian.id, ref: account,
            authenticationModeId: 'oauth', expectedCredentialRevision: null,
            content: { t: 'plain', v: { accessToken: 'synthetic-credential' } }, metadata: { kind: 'oauth', scopes: [] },
        })).resolves.toMatchObject({ status: 'written' });
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: f.custodian.id } });
        const resourceId = `native-signin-${f.custodian.id}`;
        const created = await post('/v1/teams/credential-resources/create', f.custodian.id, {
            teamId: f.team.id, resourceId, displayName: plainPrivateLabel('Gateway sign-in'),
            source: { v: 1, kind: 'connected_account', target: { kind: 'account', account },
                credentialIncarnation: credential.id, providerPurpose: purpose },
            deliveryPolicy: { preferredAllowedModes: ['vendor-native'] }, sessionUsePolicy: 'personal_allowed',
            brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: null,
            groupGrants: [], memberGrants: [{ teamMembershipId: f.membership.id, allowedRoutes: ['vendor-native'] }], usageLimits: [],
        });
        expect(created.statusCode, created.body).toBe(200);
        const priorForward = app.forwardRpcForUser;
        const forward = vi.fn<typeof priorForward>(async () => ({ ok: false, error: 'offline' }));
        app.forwardRpcForUser = forward;
        try {
            const catalog = await post('/v1/teams/credential-resources/entitled/list', f.creator.id, {
                teamId: f.team.id, resourceId, executionMachineId: f.guest.id,
                application: { ...f.application, implementationIdentity: purpose.consumer, endpointTemplateId: 'vercel-codex' },
            });
            expect(catalog.statusCode, catalog.body).toBe(200);
            expect(catalog.json().resources).toMatchObject([{ id: resourceId, allowedRoutes: ['vendor-native'],
                providerModels: [], deliveryUnavailableReason: 'provider_credential_transport_unavailable',
                recoveryAction: 'choose_another_resource' }]);
            expect(forward).not.toHaveBeenCalled();
        } finally {
            app.forwardRpcForUser = priorForward;
        }
    });

    it('qualifies the selected native Machine once per discovery request across applications', async () => {
        const f = await createNativeSessionTeamCredentialFixture();
        const applications = [f.application, { ...f.application, endpointTemplateId: 'other-responses' }];
        const priorForward = app.forwardRpcForUser;
        const forward = vi.fn<typeof priorForward>(async () => ({ ok: false, error: 'offline' }));
        app.forwardRpcForUser = forward;
        try {
            for (let request = 1; request <= 2; request += 1) {
                const response = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, f.creator.id, {
                    teamIds: [f.team.id], resourceIds: [f.credential.id], executionMachineId: f.guest.id, applications,
                });
                expect(response.statusCode, response.body).toBe(200);
                const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(response.json());
                const unaffectedRefusal = { resources: [{ id: f.credential.id, providerModels: [],
                    deliveryUnavailableReason: 'provider_catalog_unavailable', recoveryAction: 'retry' }] };
                expect(page.applicationPages).toMatchObject([unaffectedRefusal, unaffectedRefusal]);
                expect(forward.mock.calls.map(([rpc]) => rpc.method)).toEqual(
                    Array.from({ length: request }, () => `${f.controller.id}:machines.provisioners.check`),
                );
            }
        } finally {
            app.forwardRpcForUser = priorForward;
        }
    });

    it("discovers an Account's admitted Teams in one request while retaining per-Team refusals", async () => {
        const actor = await createAccount();
        const teams = await Promise.all(Array.from({ length: 6 }, (_, index) => db.team.create({
            data: { name: `Discovery ${index}`, memberships: { create: { accountId: actor.id, role: "owner" } } },
        })));
        const denied = await db.team.create({ data: { name: "Unrelated discovery Team" } });
        const response = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, actor.id, {
            teamIds: [...teams.map(team => team.id), denied.id],
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toEqual({ resources: [], nextCursor: null,
            failures: [{ teamId: denied.id, error: "not_found_or_not_visible" }] });
        for (const url of ["/v1/teams/credential-resources/entitled/list", TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1]) {
            const payload = url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 ? { teamIds: [teams[0]!.id] } : { teamId: teams[0]!.id };
            for (const grant of [API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["teams.credentials.entitled.list"] },
            })]) {
                expect(isRestrictedAuthTokenDeniedForRoute({ authTokenKind: "api_token", apiTokenPrincipal: { grant },
                    routeOptions: { config: catalogRouteConfigs.get(url) } })).toBe(true);
            }
            const pat = await app.inject({ method: "POST", url, payload,
                headers: { "x-test-user-id": actor.id, "x-test-auth-token-kind": "api_token" } });
            expect(pat.statusCode, pat.body).toBe(403);
            const terminal = await app.inject({ method: "POST", url, payload,
                headers: { "x-test-user-id": actor.id, "x-test-auth-token-kind": "terminal" } });
            expect(terminal.statusCode, terminal.body).toBe(200);
        }
    });

    it.each([
        { name: 'success', status: '200 OK', applicationCode: null,
            expected: { result: 'available', readiness: { kind: 'available' } } },
        { name: 'typed source refusal', status: '403 Forbidden', applicationCode: 'source_invalid',
            expected: { result: 'needs_attention', code: 'source_invalid', readiness: { kind: 'source_unavailable' },
                failureDetail: { code: 'source_invalid', stage: 'application_response', httpStatus: 403 } } },
        { name: 'unavailable source refusal', status: '403 Forbidden', applicationCode: 'source_unavailable',
            expected: { result: 'needs_attention', code: 'source_unavailable', readiness: { kind: 'source_unavailable' },
                failureDetail: { code: 'source_unavailable', stage: 'application_response', httpStatus: 403 } } },
        { name: 'typed broker refusal', status: '503 Service Unavailable', applicationCode: 'broker_unavailable',
            expected: { result: 'needs_attention', code: 'broker_unavailable', readiness: { kind: 'broker_unavailable' },
                failureDetail: { code: 'broker_unavailable', stage: 'application_response', httpStatus: 503 } } },
        { name: 'unclassified upstream refusal', status: '401 Unauthorized', applicationCode: null,
            expected: { result: 'needs_attention', code: 'upstream_unavailable', readiness: { kind: 'source_unavailable' },
                failureDetail: { stage: 'application_response', httpStatus: 401 } } },
        { name: 'malformed application response', status: 'invalid', applicationCode: null,
            expected: { result: 'needs_attention', code: 'upstream_unavailable', readiness: { kind: 'source_unavailable' },
                failureDetail: { stage: 'response_headers' } } },
    ] as const)("preserves signed brokered Test correlation and $name for a revision-zero resource", async ({ status, applicationCode, expected }) => {
        const custodian = await createAccount();
        const team = await db.team.create({ data: { name: "Initial resource Test" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const broker = await db.machine.create({ data: {
            id: `initial-resource-broker-${custodian.id}`, accountId: custodian.id,
            metadata: "{}", kind: "persistent", active: true,
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: "e".repeat(64) },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const source = {
            v: 1, kind: "connected_account",
            target: { kind: "account", account: {
                service: { pluginId: "happier.agent.codex", localId: "openai-codex" },
                accountId: "initial-connected-account",
            } },
            credentialIncarnation: "initial-credential-incarnation",
        } as const;
        // Keep the database's initial revision, just as the saved-resource route does.
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: "New source",
            disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source), brokerMachineId: broker.id,
        } });
        expect(resource.revision).toBe(0);
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses", protocol: "openai-responses",
        } as const;
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        const previousDispatch = app.forwardTeamCredentialBrokerResourceTest;
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [{
            data: { clientType: "machine-scoped", userId: custodian.id, machineId: broker.id },
        }] }) };
        // The remote daemon is a genuine process boundary; all route, placement,
        // actor, binding construction, minting and signature checks stay real.
        app.forwardRpcForUser = async () => ({ ok: true, result: {
            status: "success", application,
            request: { v: 1, kind: "resource_test", requestId: "initial-resource-test",
                teamId: team.id, resourceId: resource.id, route: "responses",
                method: "POST", pathAndQuery: "/v1/responses", bodyBase64: "e30=" },
        } });
        const signing = peerMediationGrantSigningEnv();
        const trustRoots = readPeerMediationFeatureEnv(signing).grantSigningKeys;
        const relaySocketId = "initial-resource-relay";
        let admitted = false;
        let receive: ((envelope: PeerTcpTunnelRelayEnvelope) => void) | undefined;
        app.forwardTeamCredentialBrokerResourceTest = createTeamCredentialResourceTestBrokerDispatcher({
            env: signing,
            createRelayTransport: () => ({
                relaySocketId, close() {},
                subscribe(handler) { receive = handler; return () => { receive = undefined; }; },
                send(_event, envelope) {
                    if (envelope.v === 1 && envelope.frame.kind === "open") {
                        const authorization = envelope.frame.open.relayAuthorization;
                        expect(authorization).toBeDefined();
                        const verified = verifyPeerTcpTunnelRelayAuthorizationV2({
                            authorization, nowMs: Date.now(), trustRoots,
                        });
                        expect(verified).toMatchObject({ valid: true });
                        if (!verified.valid) return;
                        expect(PeerTcpTunnelRelayAuthorizationPayloadV2Schema.parse(verified.payload).providerBroker)
                            .toEqual({ v: 1, kind: "resource_test", teamId: team.id, resourceId: resource.id,
                                requestId: "initial-resource-test", actorAccountId: custodian.id,
                                expectedResourceRevision: resource.revision, application, source });
                        expect(verifyPeerTcpTunnelRelayAuthorizationV2({ authorization,
                            nowMs: verified.payload.exp, trustRoots }))
                            .toEqual({ valid: false, reasonCode: "authorization_expired" });
                        admitted = true;
                    }
                    if (envelope.v !== 2) return;
                    const decoded = decodePeerTcpTunnelBinaryFrameV2({ frame: envelope.frame,
                        maxHeaderBytes: 64 * 1024, maxPayloadBytes: 64 * 1024 });
                    if (!decoded.ok || decoded.header.kind !== "data") return;
                    expect(admitted).toBe(true);
                    const reply = (frame: Uint8Array) => receive?.({
                        v: 2, encoding: "binary_frame_v2", frame, scopeUserId: custodian.id,
                        sender: { kind: "machine", machineId: broker.id },
                        recipient: { kind: "user", socketId: relaySocketId },
                    });
                    const errorHeader = applicationCode ? `${PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER}: ${applicationCode}\r\n` : '';
                    const payload = new TextEncoder().encode(`HTTP/1.1 ${status}\r\n${errorHeader}Content-Length: 2\r\n\r\nok`);
                    const header = { version: 2 as const, tunnelId: decoded.header.tunnelId,
                        substreamId: decoded.header.substreamId, direction: "daemon_to_client" as const };
                    reply(encodePeerTcpTunnelBinaryFrameV2({ header: { ...header, kind: "data",
                        sequence: 0, payloadLength: payload.byteLength }, payload }));
                    reply(encodePeerTcpTunnelBinaryFrameV2({ header: { ...header, kind: "close",
                        halfClose: true, reasonCode: "upstream_eof", payloadLength: 0 } }));
                },
            }),
        });
        const diagnostics = vi.spyOn(logger, "warn");
        try {
            const tested = await post("/v1/teams/credential-resources/test", custodian.id, {
                teamId: team.id, resourceId: resource.id,
            });
            expect(tested.statusCode, tested.body).toBe(200);
            expect(tested.json(), JSON.stringify(diagnostics.mock.calls))
                .toMatchObject({ ...expected, requestId: "initial-resource-test" });
            expect(admitted).toBe(true);
        } finally {
            app.machineDaemonPresence = previousPresence;
            app.forwardRpcForUser = previousRpc;
            app.forwardTeamCredentialBrokerResourceTest = previousDispatch;
        }
    });

    it("uses live broker presence for generic and exact recipient catalogs without probing an offline broker", async () => {
        const owner = await createAccount();
        await db.account.update({ where: { id: owner.id }, data: { name: "Rina Okafor" } });
        const recipient = await createAccount();
        const team = await db.team.create({ data: { name: "Broker presence catalog" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const account = { service: { pluginId: "happier.agent.codex", localId: "openai-codex" }, accountId: "presence-account" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: owner.id, servicePluginId: account.service.pluginId, serviceLocalId: account.service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(account.service),
            connectedAccountId: account.accountId, qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account),
            authenticationModeId: "api-key", token: Buffer.from("constructed-test-credential"),
            metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: createConnectedServiceCredentialRevision(), values: {} },
        } });
        const broker = await db.machine.create({ data: {
            id: `presence-broker-${owner.id}`, accountId: owner.id, metadata: "{}", kind: "persistent", active: true,
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: "Team account",
            disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", brokerMachineId: broker.id,
            sourceBindingJson: JSON.stringify({ v: 1, kind: "connected_account", target: { kind: "account", account },
                credentialIncarnation: credential.id }),
            memberGrants: { create: { teamMembershipId: member.id, deliveryMode: "brokered" } },
        } });
        const admitted = await inTx(tx => readTeamCredentialCatalogInTx(tx, {
            teamId: team.id, actorAccountId: recipient.id, authentication: { authenticationAuthority: "present_user" },
        }));
        expect(admitted).toMatchObject({ ok: true, page: { resources: [{ id: resource.id, readiness: { kind: "available" } }] } });
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        let connected = false;
        let rpcCount = 0;
        const rooms: unknown[] = [];
        // Socket.IO and daemon RPC are network boundaries; all admission and storage stay real.
        app.machineDaemonPresence = { in: (room: string | string[]) => {
            rooms.push(room);
            return { fetchSockets: async () => connected ? [{
                data: { clientType: "machine-scoped", userId: owner.id, machineId: broker.id },
            }] : [] };
        } };
        app.forwardRpcForUser = async () => { rpcCount += 1; return { ok: false, error: "offline" }; };
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses", protocol: "openai-responses",
        } as const;
        try {
            for (const url of ["/v1/teams/credential-resources/entitled/list", TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1]) {
                for (const exact of [false, true]) {
                    const response = await post(url, recipient.id, {
                        ...(url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 ? { teamIds: [team.id] } : { teamId: team.id }),
                        ...(exact ? { application } : {}),
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    const entry = TeamCredentialResourceCatalogEntryV1Schema.parse(response.json().resources[0]);
                    expect(entry).toMatchObject({ sourceOwnerDisplayName: "Rina Okafor" });
                    for (const privateValue of [owner.id, broker.id, credential.id]) {
                        expect(response.body).not.toContain(privateValue);
                    }
                    expect(response.json().resources).toContainEqual(expect.objectContaining({
                        id: resource.id, readiness: { kind: "broker_unavailable" }, recoveryAction: "source_owner_action",
                        connectedServiceSelections: [{ source: "team_resource", resourceId: resource.id, deliveryMode: "brokered" }],
                    }));
                }
            }
            expect(rpcCount).toBe(0);
            expect(rooms).toHaveLength(4);
            expect(rooms.every(room => room === getMachineSocketRoom(owner.id, broker.id))).toBe(true);
            rooms.length = 0;
            const unrelated = await db.team.create({ data: { name: "Unrelated private resource Team" } });
            const excluded = await db.teamCredentialResource.create({ data: {
                teamId: unrelated.id, custodianAccountId: owner.id, displayName: "Hidden resource",
                sourceBindingJson: "{}", allMembersDeliveryMode: "brokered",
                disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed",
            } });
            const unselected = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: owner.id, displayName: "Other resource",
                sourceBindingJson: "{}", allMembersDeliveryMode: "brokered",
                disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed",
            } });
            const batched = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
                teamIds: [], resourceIds: [resource.id, excluded.id, "unknown-resource"],
                applications: [application, { ...application, endpointTemplateId: "alternate" }],
            });
            expect(batched.statusCode, batched.body).toBe(200);
            const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(batched.json());
            expect(page.resources.map(entry => entry.id)).toEqual([resource.id]);
            expect(page.failures).toEqual([]);
            expect(page.applicationPages?.map(result => result.resources.map(entry => entry.id)))
                .toEqual([[resource.id], [resource.id]]);
            expect(batched.body).not.toContain(unrelated.id);
            expect(batched.body).not.toContain(unselected.id);
            expect(rooms).toEqual([getMachineSocketRoom(owner.id, broker.id)]);
            expect(rpcCount).toBe(0);

            await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
                disclosureCeiling: "direct_allowed", allMembersDeliveryMode: "both",
            } });
            rooms.length = 0;
            const lean = await post("/v1/teams/credential-resources/list", owner.id, {
                scope: "custodian", filter: "direct", projection: "sources",
            });
            expect(lean.statusCode, lean.body).toBe(200);
            expect(lean.json()).toMatchObject({
                resources: [], directSources: [{ id: resource.id, teamId: team.id,
                    source: { kind: "connected_account", credentialIncarnation: credential.id } }],
            });
            expect(rooms).toEqual([]);
            expect(rpcCount).toBe(0);
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
                disclosureCeiling: "brokered_only", allMembersDeliveryMode: null,
            } });
            const administration = await post("/v1/teams/credential-resources/get", owner.id, { resourceId: resource.id });
            expect(administration.statusCode, administration.body).toBe(200);
            expect(administration.json()).toMatchObject({ sourceOwnerDisplayName: "Rina Okafor" });
            connected = true;
            const recovered = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id });
            expect(recovered.json().resources).toContainEqual(expect.objectContaining({
                id: resource.id, readiness: { kind: "available" },
                connectedServiceSelections: [{ source: "team_resource", resourceId: resource.id, deliveryMode: "brokered" }],
            }));
            expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).revision).toBe(resource.revision);
            app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => { throw new Error("constructed presence failure"); } }) };
            const unknown = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id });
            expect(unknown.json().resources).toContainEqual(expect.objectContaining({
                id: resource.id, readiness: { kind: "broker_unavailable", reason: "projection_unavailable" }, recoveryAction: "retry",
            }));
            await db.serviceAccountToken.delete({ where: { id: credential.id } });
            const missingSource = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id });
            expect(missingSource.json().resources).toContainEqual(expect.objectContaining({
                id: resource.id, readiness: { kind: "source_unavailable" }, recoveryAction: "source_owner_action",
            }));
        } finally {
            app.machineDaemonPresence = previousPresence;
            app.forwardRpcForUser = previousRpc;
        }
    });

    it("projects the same connected credential readiness to administrators and recipients", async () => {
        const owner = await createAccount();
        const team = await db.team.create({ data: { name: "Boat credential readiness" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const recipient = await createAccount();
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const service = { pluginId: "happier.machine.boat", localId: "boat-account" };
        const account = { service, accountId: "boat-account" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: owner.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            connectedAccountId: account.accountId, qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account),
            authenticationModeId: "token", token: Buffer.from("constructed-test-credential"),
            metadata: { v: 4, storage: "stored_envelope_v1", credentialRevision: createConnectedServiceCredentialRevision(), values: {} },
        } });
        const broker = await db.machine.create({ data: {
            id: `boat-broker-${owner.id}`, accountId: owner.id, metadata: "{}", kind: "persistent", active: true,
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const source = { v: 1, kind: "connected_account", target: { kind: "account", account }, credentialIncarnation: credential.id };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: "Boat share",
            disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", brokerMachineId: broker.id,
            sourceBindingJson: JSON.stringify(source),
            memberGrants: { create: { teamMembershipId: member.id, deliveryMode: "brokered" } },
        } });
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [{
            data: { clientType: "machine-scoped", userId: owner.id, machineId: broker.id },
        }] }) };
        let sourceAvailable = false;
        let refusal = "source_unavailable";
        app.forwardRpcForUser = async ({ params }: Parameters<FastifyInstance["forwardRpcForUser"]>[0]) => {
            const isSourceCredential = typeof params === "object" && params !== null
                && "scope" in params && params.scope === "source_credential";
            return { ok: true, result: isSourceCredential && sourceAvailable
                ? { status: "eligible" }
                : { status: "unavailable", reason: refusal } };
        };
        try {
            for (const kind of ["source_unavailable", "available"] as const) {
                sourceAvailable = kind === "available";
                const recoveryAction = sourceAvailable ? null : "source_owner_action";
                const expected = { id: resource.id, readiness: { kind }, recoveryAction };
                const point = await post("/v1/teams/credential-resources/get", owner.id, { resourceId: resource.id });
                expect(point.statusCode, point.body).toBe(200);
                expect(point.json()).toMatchObject(expected);
                const catalog = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id, resourceId: resource.id });
                expect(catalog.statusCode, catalog.body).toBe(200);
                expect(catalog.json().resources).toContainEqual(expect.objectContaining(expected));
                expect(catalog.body).not.toContain(credential.id);
            }
            // A pool names no Provider purpose either: whether its members exist is asked of the account owner,
            // not of the model broker, which serves only some services.
            const groupId = "boat-pool";
            const pool = await db.connectedServiceAuthGroup.create({ data: {
                accountId: owner.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
                groupId, displayName: "Boat pool", policyJson: "{}", activeConnectedAccountId: account.accountId,
            } });
            await db.connectedServiceAuthGroupMember.create({ data: {
                groupDbId: pool.id, accountId: owner.id, credentialId: credential.id,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account), priority: 0, enabled: true,
            } });
            const poolShare = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: owner.id, displayName: "Boat pool share",
                disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", brokerMachineId: broker.id,
                sourceBindingJson: JSON.stringify({ v: 1, kind: "connected_pool",
                    target: { kind: "group", service, groupId }, poolIncarnation: pool.id }),
            } });
            expect((await post("/v1/teams/credential-resources/get", owner.id, { resourceId: poolShare.id })).json())
                .toMatchObject({ id: poolShare.id, readiness: { kind: "available" }, recoveryAction: null });
            sourceAvailable = false;
            for (const reason of ["share_again_required", "share_record_unavailable", "shared_connection_changed"]) {
                refusal = reason;
                const readiness = { kind: "source_unavailable", reason };
                expect((await post("/v1/teams/credential-resources/get", owner.id, { resourceId: resource.id })).json())
                    .toMatchObject({ id: resource.id, readiness });
                expect((await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id, resourceId: resource.id }))
                    .json().resources).toContainEqual(expect.objectContaining({ id: resource.id, readiness }));
                const tested = await post("/v1/teams/credential-resources/test", owner.id, { teamId: team.id, resourceId: resource.id });
                expect(tested.statusCode, tested.body).toBe(200);
                expect(tested.json()).toEqual({ result: "needs_attention", readiness, requestId: expect.any(String) });
            }
            // The owner's record names each share, so one share's answer never stands for another share of the same account.
            const second = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: owner.id, displayName: "Second Boat share",
                disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", brokerMachineId: broker.id,
                sourceBindingJson: JSON.stringify(source),
            } });
            app.forwardRpcForUser = async ({ params }: Parameters<FastifyInstance["forwardRpcForUser"]>[0]) => ({ ok: true,
                result: typeof params === "object" && params !== null && "resourceId" in params && params.resourceId === second.id
                    ? { status: "eligible" } : { status: "unavailable", reason: "share_again_required" } });
            const shares = (await post("/v1/teams/credential-resources/list", owner.id, { teamId: team.id })).json().resources;
            expect(shares).toContainEqual(expect.objectContaining({ id: second.id, readiness: { kind: "available" } }));
            expect(shares).toContainEqual(expect.objectContaining({ id: resource.id,
                readiness: { kind: "source_unavailable", reason: "share_again_required" } }));
            // Test runs brokered; a share without that route needs another route tested, not a new share.
            for (const brokerMachineId of [broker.id, null]) {
                await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerMachineId,
                    disclosureCeiling: JSON.stringify({ policy: { preferredAllowedModes: ["direct"] } }) } });
                expect((await post("/v1/teams/credential-resources/test", owner.id, { teamId: team.id, resourceId: resource.id })).json())
                    .toEqual({ result: "needs_attention", readiness: { kind: "broker_unavailable" }, requestId: expect.any(String),
                        recovery: "This share has no brokered route. Test uses that route." });
            }
        } finally {
            app.machineDaemonPresence = previousPresence;
            app.forwardRpcForUser = previousRpc;
        }
    });

    it.each(["connected_account", "connected_pool"] as const)("preserves reconnect-required source health in generic and exact %s catalogs", async kind => {
        const owner = await createAccount();
        const recipient = await createAccount();
        const team = await db.team.create({ data: { name: "Source health catalog" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const service = { pluginId: "happier.agent.codex", localId: "openai-codex" };
        const account = { service, accountId: "reauth-source" };
        const metadata = { v: 4, storage: "stored_envelope_v1", credentialRevision: createConnectedServiceCredentialRevision(), values: {} };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: owner.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            connectedAccountId: account.accountId, qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account),
            authenticationModeId: "api-key", token: Buffer.from("constructed-test-credential"),
            metadata: { ...metadata, health: { v: 1, status: "needs_reauth", reconnectRequired: true } },
        } });
        const groupId = "source-health-pool";
        const pool = await db.connectedServiceAuthGroup.create({ data: {
            accountId: owner.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            groupId, displayName: "Source health pool", policyJson: "{}", activeConnectedAccountId: account.accountId,
        } });
        await db.connectedServiceAuthGroupMember.create({ data: {
            groupDbId: pool.id, accountId: owner.id, credentialId: credential.id,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account), priority: 0, enabled: true,
        } });
        if (kind === 'connected_pool') {
            const backupAccount = { service, accountId: 'healthy-alternative' };
            const backup = await db.serviceAccountToken.create({ data: { accountId: owner.id,
                servicePluginId: service.pluginId, serviceLocalId: service.localId,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service), connectedAccountId: backupAccount.accountId,
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(backupAccount),
                authenticationModeId: 'api-key', token: Buffer.from('constructed-backup-token'), metadata } });
            await db.connectedServiceAuthGroupMember.create({ data: { groupDbId: pool.id, accountId: owner.id, credentialId: backup.id,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(backupAccount), priority: 1, enabled: true } });
        }
        const broker = await db.machine.create({ data: {
            id: `source-health-broker-${owner.id}`, accountId: owner.id, metadata: "{}", kind: "persistent", active: true,
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: "Reconnect source", disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed", brokerMachineId: broker.id,
            sourceBindingJson: JSON.stringify(kind === "connected_account"
                ? { v: 1, kind, target: { kind: "account", account }, credentialIncarnation: credential.id }
                : { v: 1, kind, target: { kind: "group", service, groupId }, poolIncarnation: pool.id }),
            memberGrants: { create: { teamMembershipId: member.id, deliveryMode: "brokered" } },
        } });
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        let rpcCount = 0;
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [] }) };
        app.forwardRpcForUser = async () => { rpcCount += 1; return { ok: false, error: "offline" }; };
        const application = { agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses", protocol: "openai-responses" } as const;
        try {
            for (const url of ["/v1/teams/credential-resources/entitled/list", TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1]) {
                for (const exact of [false, true]) {
                    const response = await post(url, recipient.id, {
                        ...(url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 ? { teamIds: [team.id] } : { teamId: team.id }),
                        ...(exact ? { application } : {}),
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json().resources).toContainEqual(expect.objectContaining({ id: resource.id,
                        readiness: { kind: "source_unavailable", reason: "connected_service_credential_reconnect_required" },
                        recoveryAction: "source_owner_action" }));
                }
            }
            expect(rpcCount).toBe(0);
            const tested = await post("/v1/teams/credential-resources/test", owner.id, { teamId: team.id, resourceId: resource.id });
            expect(tested.statusCode, tested.body).toBe(200);
            expect(tested.json()).toMatchObject({ result: "needs_attention", code: "connected_service_credential_reconnect_required", requestId: expect.any(String),
                readiness: { kind: "source_unavailable", reason: "connected_service_credential_reconnect_required" } });
            const support = await post('/v1/teams/credential-resources/request-policy-support/get', owner.id, { scope: 'resource', resourceId: resource.id });
            expect(support.statusCode, support.body).toBe(200);
            expect(support.json()).toEqual({ status: 'unavailable', reason: 'connected_service_credential_reconnect_required' });
            const administration = await post('/v1/teams/credential-resources/get', owner.id, { resourceId: resource.id });
            expect(administration.statusCode, administration.body).toBe(200);
            expect(administration.json()).toMatchObject({ readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' },
                recoveryAction: 'source_owner_action' });
            await db.serviceAccountToken.update({ where: { id: credential.id }, data: { metadata } });
            const recovered = await inTx(tx => readTeamCredentialCatalogInTx(tx, {
                teamId: team.id, actorAccountId: recipient.id, authentication: { authenticationAuthority: "present_user" },
            }));
            expect(recovered).toMatchObject({ ok: true, page: { resources: [{ id: resource.id, readiness: { kind: "available" } }] } });
            expect((await db.connectedServiceAuthGroup.findUniqueOrThrow({ where: { id: pool.id } })).activeConnectedAccountId).toBe(account.accountId);
        } finally { app.machineDaemonPresence = previousPresence; app.forwardRpcForUser = previousRpc; }
    });

    it("keeps valid catalog siblings when one resource source binding is malformed", async () => {
        const owner = await createAccount();
        const recipient = await createAccount();
        const team = await db.team.create({ data: { name: "Catalog row corruption" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const source = {
            v: 1,
            kind: "provider_connection",
            connectionId: "catalog-row-source",
            connectionSecurityFingerprint: "connection-security:v1:catalog-row",
            credentialSlotId: "apiKey",
        } as const;
        const broker = await db.machine.create({ data: {
            id: `catalog-sibling-broker-${owner.id}`, accountId: owner.id, metadata: "{}", kind: "persistent",
        } });
        const valid = await db.teamCredentialResource.create({ data: {
            id: "catalog-valid-sibling",
            teamId: team.id,
            custodianAccountId: owner.id,
            displayName: "Valid sibling",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
        } });
        await db.teamCredentialResource.create({ data: {
            id: "catalog-invalid-source-shape", teamId: team.id, custodianAccountId: owner.id,
            displayName: "Invalid source shape sibling", disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed", sourceBindingJson: JSON.stringify({ ...source, credentialSlotId: 1 }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
        } });
        await db.teamCredentialResource.create({ data: {
            id: "catalog-invalid-session-policy", teamId: team.id, custodianAccountId: owner.id,
            displayName: "Invalid session policy sibling", disclosureCeiling: "brokered_only",
            sessionUsePolicy: "invalid-policy", sourceBindingJson: JSON.stringify({ ...source, connectionId: "catalog-policy-source" }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
        } });
        await db.teamCredentialResource.create({ data: {
            id: "catalog-malformed-source",
            teamId: team.id,
            custodianAccountId: owner.id,
            displayName: "Malformed source sibling",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: "not-json",
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
        } });

        const response = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().resources).toContainEqual(expect.objectContaining({
            id: valid.id,
        }));
        expect(response.json().resources).toContainEqual(expect.objectContaining({
            id: "catalog-malformed-source",
            readiness: { kind: "resource_corrupt" },
            recoveryAction: "source_owner_action",
        }));
        expect(response.json().resources).toContainEqual(expect.objectContaining({
            id: "catalog-invalid-source-shape", readiness: { kind: "resource_corrupt" },
        }));
        expect(response.json().resources).toContainEqual(expect.objectContaining({
            id: "catalog-invalid-session-policy", readiness: { kind: "resource_corrupt" }, sessionUsePolicy: null,
        }));

        const input = { teamId: team.id, actorAccountId: recipient.id,
            authentication: { authenticationAuthority: "present_user" } } as const;
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses", protocol: "openai-responses",
        } as const;
        // Observe serialization work through the real catalog and database; JSON.parse keeps its implementation.
        const parse = vi.spyOn(JSON, "parse");
        const policyParse = vi.spyOn(TeamCredentialResourceCatalogEntryV1Schema.shape.sessionUsePolicy, "safeParse");
        try {
            const plain = await inTx(tx => readTeamCredentialCatalogInTx(tx, input));
            expect(plain).toMatchObject({ ok: true, projectionRequests: [] });
            const sourceParses = () => parse.mock.calls.filter(([value]) => value === valid.sourceBindingJson).length;
            const baseline = sourceParses();
            expect(baseline).toBe(1);
            const baselinePolicyParses = policyParse.mock.calls.length;
            expect(baselinePolicyParses).toBeGreaterThan(0);
            parse.mockClear();
            policyParse.mockClear();
            const projected = await inTx(tx => readTeamCredentialCatalogInTx(tx, { ...input, application }));
            expect(projected).toMatchObject({ ok: true });
            if (!projected.ok) throw new Error("Catalog projection must be admitted");
            expect(projected.page.resources).toEqual(plain.ok ? plain.page.resources : []);
            expect(projected.projectionRequests).toEqual([{
                resourceId: valid.id, teamId: team.id, resourceRevision: valid.revision,
                custodianAccountId: owner.id, brokerMachineId: broker.id, brokerPoolId: null,
                source, allowedModelIds: null, deliveryMode: "brokered", directMaterialReferences: [],
            }]);
            // Application projection must reuse the same transaction's admitted binding.
            expect(sourceParses()).toBe(1);
            expect(policyParse.mock.calls).toHaveLength(baselinePolicyParses);
        } finally {
            parse.mockRestore();
            policyParse.mockRestore();
        }
    });

    it("authorizes only the assigned external key through the authenticated route without accepting caller proof", async () => {
        const manager = await createEncryptionFixtureAccount("e2ee");
        const member = await createEncryptionFixtureAccount("e2ee");
        const team = await db.team.create({ data: { name: "External route qualification", authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }],
        } } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "owner" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: manager.id, displayName: "External authorization",
            disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: "route-qualification",
                connectionSecurityFingerprint: "connection-security:v1:route", credentialSlotId: "apiKey" }),
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
        } });
        const evidence = [{ kind: "home_method", methodId: "key_challenge" }];
        const keyId = crypto.randomUUID();
        const label = await prepareCurrentE2eePrivateLabelForAccount(manager.id,
            teamCredentialExternalApiKeyLabelPrivateLabelBindingV1(keyId), "Member's tool", { teamIds: [team.id] });
        const created = await post("/v1/teams/credential-resources/external-keys/create", manager.id, {
            resourceId: resource.id, teamMembershipId: membership.id, keyId, label, expiresAt: null,
        }, evidence);
        expect({ status: created.statusCode, error: created.json().error }).toEqual({ status: 200, error: undefined });
        const payload = { resourceId: resource.id, keyId: created.json().key.keyId };
        const url = "/v1/teams/credential-resources/external-keys/authorize";
        expect((await post(url, manager.id, payload, evidence)).statusCode).toBe(403);
        expect((await post(url, member.id, { ...payload, authenticationEvidence: evidence })).statusCode).toBe(400);
        const pending = await post("/v1/teams/credential-resources/external-keys/list", member.id, { resourceId: resource.id });
        expect(pending.statusCode).toBe(200);
        expect(pending.json().keys).toMatchObject([{ authenticationStatus: "authentication_required", canAuthorize: true }]);
        const authorized = await post(url, member.id, payload, evidence);
        expect(authorized.statusCode).toBe(200);
        expect(authorized.json()).toMatchObject({ key: { keyId: payload.keyId, authenticationStatus: "satisfied" } });
        expect(authorized.json()).not.toHaveProperty("token");
        expect(authorized.body).not.toContain(created.json().token);
    });

    it("withdraws only the source owner's captured direct publication and rejects a delayed withdrawal", async () => {
        const owner = await createAccount();
        const outsider = await createAccount();
        const team = await db.team.create({ data: { name: "Direct source withdrawal" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({
            kind: "provider_credential_slot", connectionId: "direct-withdrawal-source" as ProviderConnectionId, credentialSlotId: "apiKey",
        });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: owner.id,
            displayName: "Direct publication",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: "direct-withdrawal-source", connectionSecurityFingerprint: "connection-security:v1:test", credentialSlotId: "apiKey" }),
            directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: "version-2", unrelated: "other-version" }),
        } });
        const withdraw = (accountId: string, expectedPublishedSourceVersion: string) => app.inject({
            method: "DELETE",
            url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
            headers: { "x-test-user-id": accountId },
            payload: { sourceMemberKey, expectedResourceRevision: resource.revision, expectedPublishedSourceVersion },
        });
        // A non-member cannot tell this resource from a missing one.
        const refused = await withdraw(outsider.id, "version-2");
        expect(refused.statusCode, refused.body).toBe(404);
        expect(refused.json()).toEqual({ error: "resource_not_found" });
        const stale = await withdraw(owner.id, "version-1");
        expect(stale.statusCode, stale.body).toBe(400);
        expect(stale.json()).toEqual({ error: "source_replaced_or_missing" });
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).directSourceVersionsJson)
            .toBe(JSON.stringify({ [sourceMemberKey]: "version-2", unrelated: "other-version" }));
        expect((await withdraw(owner.id, "version-2")).statusCode).toBe(200);
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).directSourceVersionsJson)
            .toBe(JSON.stringify({ unrelated: "other-version" }));
        expect((await withdraw(owner.id, "version-2")).statusCode).toBe(200);
    });

    it("discovers value-free request-policy support for every authorized exact source without caller-authored application authority", async () => {
        const owner = await createAccount();
        const manager = await createAccount();
        const outsider = await createAccount();
        const team = await db.team.create({ data: { name: "Request policy support" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: "owner" },
            { teamId: team.id, accountId: manager.id, role: "admin" },
        ] });
        const broker = await db.machine.create({ data: {
            id: `request-policy-broker-${owner.id}`,
            accountId: owner.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses",
            protocol: "openai-responses",
        } as const;
        const providerSource = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "request-policy-connection" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"r".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        const chatApplication = {
            ...application, endpointTemplateId: "chat", protocol: "openai-chat",
        } as const;
        const responsesModel = {
            descriptor: { id: "gpt-5", name: "GPT-5", aliases: ["gpt-latest"] },
            application,
            sourceRevision: "request-policy-source-revision",
            protocolKind: "openai_responses",
            model: { canonicalId: "gpt-5", aliases: ["gpt-latest"] },
            reasoningEffort: { supported: false },
        } as const;
        const supportedModels = [responsesModel, {
            ...responsesModel, application: chatApplication, protocolKind: "openai_chat_completions",
        }];
        const connectedService = { pluginId: "happier.connected.example", localId: "accounts" };
        const connectedAccount = { service: connectedService, accountId: "request-policy-account" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: owner.id,
            servicePluginId: connectedService.pluginId,
            serviceLocalId: connectedService.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(connectedService),
            connectedAccountId: connectedAccount.accountId,
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(connectedAccount),
            authenticationModeId: "api-key",
            token: Buffer.from("request-policy-private-credential"),
            metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: createConnectedServiceCredentialRevision(), values: {} },
        } });
        const connectedGroupId = "request-policy-pool";
        const connectedGroup = await db.connectedServiceAuthGroup.create({ data: {
            accountId: owner.id,
            servicePluginId: connectedService.pluginId,
            serviceLocalId: connectedService.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(connectedService),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service: connectedService, groupId: connectedGroupId }),
            groupId: connectedGroupId,
            displayName: "Request policy pool",
            policyJson: "{}",
        } });
        const connectedAccountSource = {
            v: 1 as const,
            kind: "connected_account" as const,
            target: { kind: "account" as const, account: connectedAccount },
            credentialIncarnation: credential.id,
        };
        const connectedPoolSource = {
            v: 1 as const,
            kind: "connected_pool" as const,
            target: { kind: "group" as const, service: connectedService, groupId: connectedGroupId },
            poolIncarnation: connectedGroup.id,
        };
        app.machineDaemonPresence = {
            in: () => ({
                fetchSockets: async () => [{
                    data: { clientType: "machine-scoped", userId: owner.id, machineId: broker.id },
                }],
            }),
        };
        const rpc = vi.fn(async (_input: unknown): Promise<{ ok: true; result: unknown }> => ({ ok: true as const, result: {
            status: "success" as const,
            models: supportedModels,
        } }));
        app.forwardRpcForUser = rpc;

        for (const source of [providerSource, connectedAccountSource, connectedPoolSource]) {
            const response = await post(
                "/v1/teams/credential-resources/request-policy-support/get",
                owner.id,
                {
                    scope: "source_draft",
                    teamId: team.id,
                    source,
                    brokerPlacement: { kind: "machine", machineId: broker.id },
                },
            );
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({
                status: "available",
                models: supportedModels.map(model => ({
                    descriptor: model.descriptor,
                    application: model.application,
                    sourceRevision: model.sourceRevision,
                    allowedProtocolKinds: [model.protocolKind],
                    reasoningEffort: null,
                })),
            });
            expect(response.body).not.toContain(broker.id);
            expect(response.body).not.toContain(source.kind);
        }
        expect(rpc).toHaveBeenNthCalledWith(1, expect.objectContaining({
            userId: owner.id,
            method: `${broker.id}:daemon.providers.teamCredentialRequestPolicy.support`,
            params: {
                machineId: broker.id,
                source: providerSource,
            },
        }));
        expect(rpc).toHaveBeenNthCalledWith(2, expect.objectContaining({
            params: { machineId: broker.id, source: connectedAccountSource },
        }));
        expect(rpc).toHaveBeenNthCalledWith(3, expect.objectContaining({
            params: { machineId: broker.id, source: connectedPoolSource },
        }));

        const createDraft = {
            teamId: team.id,
            displayName: plainPrivateLabel("Created with policy"),
            source: providerSource,
            deliveryPolicy: { preferredAllowedModes: ["brokered" as const] },
            sessionUsePolicy: "personal_allowed" as const,
            brokerPlacement: { kind: "machine" as const, machineId: broker.id },
            requestPolicy: {
                allowedProtocolKinds: ["openai_responses" as const],
                allowedModelIds: ["missing-model"],
                reasoningEffort: null,
            },
            allMembersAllowedRoutes: null,
            groupGrants: [],
            memberGrants: [],
            usageLimits: [],
        };
        const unsupportedCreate = await post(
            "/v1/teams/credential-resources/create",
            owner.id,
            { ...createDraft, resourceId: `unsupported-policy-${owner.id}` },
        );
        expect(unsupportedCreate.statusCode, unsupportedCreate.body).toBe(400);
        expect(unsupportedCreate.json()).toEqual({ error: "update_required" });
        expect(await db.teamCredentialResource.count({ where: { id: `unsupported-policy-${owner.id}` } })).toBe(0);
        expect(await db.teamCredentialActivityEvent.count({ where: { resourceId: `unsupported-policy-${owner.id}` } })).toBe(0);
        expect(await db.teamCredentialGroupGrant.count({ where: { resourceId: `unsupported-policy-${owner.id}` } })).toBe(0);
        expect(await db.teamCredentialMemberGrant.count({ where: { resourceId: `unsupported-policy-${owner.id}` } })).toBe(0);
        expect(await db.teamCredentialUsageLimit.count({ where: { resourceId: `unsupported-policy-${owner.id}` } })).toBe(0);
        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: `unsupported-policy-${owner.id}` } })).toBe(0);

        const missingProtocolId = `unsupported-protocol-${owner.id}`;
        const missingProtocol = await post("/v1/teams/credential-resources/create", owner.id, {
            ...createDraft, resourceId: missingProtocolId,
            requestPolicy: { ...createDraft.requestPolicy, allowedModelIds: ["gpt-5"], allowedProtocolKinds: ["anthropic_messages"] },
        });
        expect(missingProtocol.statusCode, missingProtocol.body).toBe(400);
        expect(missingProtocol.json()).toEqual({ error: "update_required" });
        expect(await db.teamCredentialResource.findUnique({ where: { id: missingProtocolId } })).toBeNull();

        const canonicalResourceId = `canonical-policy-${owner.id}`;
        const canonicalCreate = await post(
            "/v1/teams/credential-resources/create",
            owner.id,
            {
                ...createDraft,
                resourceId: canonicalResourceId,
                requestPolicy: { ...createDraft.requestPolicy, allowedModelIds: ["gpt-5"] },
                allMembersAllowedRoutes: ["brokered"],
            },
        );
        expect(canonicalCreate.statusCode, canonicalCreate.body).toBe(200);
        expect(canonicalCreate.json()).toMatchObject({
            id: canonicalResourceId,
            requestPolicy: { allowedModelIds: ["gpt-5"] },
        });
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: canonicalResourceId } }))
            .resolves.toMatchObject({
                requestPolicyJson: JSON.stringify({ ...createDraft.requestPolicy, allowedModelIds: ["gpt-5"] }),
            });
        for (const [kind, source] of [["connected-account", connectedAccountSource], ["pool", connectedPoolSource]] as const) {
            const resourceId = `${kind}-canonical-policy-${owner.id}`;
            const created = await post(
                "/v1/teams/credential-resources/create",
                owner.id,
                {
                    ...createDraft,
                    resourceId,
                    source,
                    requestPolicy: { ...createDraft.requestPolicy, allowedModelIds: ["gpt-5"] },
                },
            );
            expect(created.statusCode, created.body).toBe(200);
            await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: resourceId } }))
                .resolves.toMatchObject({
                    requestPolicyJson: JSON.stringify({ ...createDraft.requestPolicy, allowedModelIds: ["gpt-5"] }),
                });
        }

        const aliasResourceId = `alias-policy-${owner.id}`;
        const aliasCreate = await post(
            "/v1/teams/credential-resources/create",
            owner.id,
            {
                ...createDraft,
                resourceId: aliasResourceId,
                requestPolicy: { ...createDraft.requestPolicy, allowedModelIds: ["gpt-latest"] },
            },
        );
        expect(aliasCreate.statusCode, aliasCreate.body).toBe(400);
        expect(aliasCreate.json()).toEqual({ error: "update_required" });
        expect(await db.teamCredentialResource.count({ where: { id: aliasResourceId } })).toBe(0);

        rpc.mockResolvedValueOnce({ ok: true as const, result: {
            status: "success" as const,
            models: [
                {
                    descriptor: { id: "gpt-5", name: "GPT-5", aliases: ["latest"] },
                    application,
                    sourceRevision: "request-policy-source-revision",
                    protocolKind: "openai_responses" as const,
                    model: { canonicalId: "gpt-5", aliases: ["latest"] },
                    reasoningEffort: { supported: false as const },
                },
                {
                    descriptor: { id: "gpt-6", name: "GPT-6", aliases: ["latest"] },
                    application,
                    sourceRevision: "request-policy-source-revision",
                    protocolKind: "openai_responses" as const,
                    model: { canonicalId: "gpt-6", aliases: ["latest"] },
                    reasoningEffort: { supported: false as const },
                },
            ],
        } });
        const ambiguousResourceId = `ambiguous-policy-${owner.id}`;
        const ambiguousCreate = await post(
            "/v1/teams/credential-resources/create",
            owner.id,
            {
                ...createDraft,
                resourceId: ambiguousResourceId,
                requestPolicy: { ...createDraft.requestPolicy, allowedModelIds: ["latest"] },
            },
        );
        expect(ambiguousCreate.statusCode, ambiguousCreate.body).toBe(400);
        expect(ambiguousCreate.json()).toEqual({ error: "update_required" });
        expect(await db.teamCredentialResource.count({ where: { id: ambiguousResourceId } })).toBe(0);

        rpc.mockClear();
        rpc.mockImplementation(async (input: unknown) => {
            if (typeof input === "object" && input !== null && "method" in input
                && String(input.method).endsWith("daemon.providers.teamCredentialRequestPolicy.support")) {
                throw new Error("request-policy support unavailable after lost response");
            }
            return { ok: true as const, result: { status: "unavailable", reason: "source_unavailable" } };
        });
        const replay = await post(
            "/v1/teams/credential-resources/create",
            owner.id,
            {
                ...createDraft,
                resourceId: canonicalResourceId,
                requestPolicy: { ...createDraft.requestPolicy, allowedModelIds: ["gpt-5"] },
                allMembersAllowedRoutes: ["brokered"],
            },
        );
        expect(replay.statusCode, replay.body).toBe(200);
        expect(rpc).not.toHaveBeenCalledWith(expect.objectContaining({
            method: expect.stringContaining("daemon.providers.teamCredentialRequestPolicy.support"),
        }));
        rpc.mockReset();
        rpc.mockResolvedValue({ ok: true as const, result: {
            status: "success" as const,
            models: supportedModels,
        } });

        const managedResource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: owner.id,
            displayName: "Managed request policy",
            sourceBindingJson: JSON.stringify(providerSource),
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            brokerMachineId: broker.id,
        } });
        const managed = await post(
            "/v1/teams/credential-resources/request-policy-support/get",
            manager.id,
            { scope: "resource", resourceId: managedResource.id },
        );
        expect(managed.statusCode, managed.body).toBe(200);
        expect(managed.json()).toMatchObject({ status: "available" });
        expect(managed.body).not.toContain(owner.id);
        expect(managed.body).not.toContain(providerSource.connectionId);
        expect(managed.body).not.toContain(broker.id);
        expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ userId: owner.id }));

        const replacement = {
            enabled: true,
            displayName: plainPrivateLabel("Updated policy"),
            sessionUsePolicy: "personal_allowed" as const,
            requestPolicy: {
                allowedProtocolKinds: ["openai_responses" as const],
                allowedModelIds: ["missing-model"],
                reasoningEffort: null,
            },
            allMembersAllowedRoutes: null,
            groupGrants: [],
            memberGrants: [],
            usageLimitDelta: { upserts: [], deleteIds: [] },
        };
        const unsupported = await post(
            "/v1/teams/credential-resources/update",
            manager.id,
            { resourceId: managedResource.id, expectedRevision: 0, replacement },
        );
        expect(unsupported.statusCode, unsupported.body).toBe(400);
        expect(unsupported.json()).toEqual({ error: "update_required" });
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: managedResource.id } })).resolves.toMatchObject({
            revision: 0,
            displayName: "Managed request policy",
            requestPolicyJson: null,
        });

        const supported = await post(
            "/v1/teams/credential-resources/update",
            manager.id,
            {
                resourceId: managedResource.id,
                expectedRevision: 0,
                replacement: {
                    ...replacement,
                    requestPolicy: { ...replacement.requestPolicy, allowedModelIds: ["gpt-5"] },
                },
            },
        );
        expect(supported.statusCode, supported.body).toBe(200);
        expect(supported.json()).toEqual({ resourceId: managedResource.id, revision: 1 });
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: managedResource.id } })).resolves.toMatchObject({
            revision: 1,
            displayName: storedPlainPrivateLabel("Updated policy"),
        });

        const aliasUpdate = await post(
            "/v1/teams/credential-resources/update",
            manager.id,
            {
                resourceId: managedResource.id,
                expectedRevision: 1,
                replacement: {
                    ...replacement,
                    requestPolicy: { ...replacement.requestPolicy, allowedModelIds: ["gpt-latest"] },
                },
            },
        );
        expect(aliasUpdate.statusCode, aliasUpdate.body).toBe(400);
        expect(aliasUpdate.json()).toEqual({ error: "update_required" });
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: managedResource.id } }))
            .resolves.toMatchObject({ revision: 1 });

        rpc.mockImplementationOnce(async () => {
            await db.serviceAccountToken.update({
                where: { id: credential.id },
                data: {
                    configurationRevision: "configuration-rotated-after-support",
                    configurationContent: new Uint8Array([1]),
                },
            });
            return { ok: true as const, result: {
                status: "success" as const,
                models: [{
                    descriptor: { id: "gpt-5", name: "GPT-5", aliases: ["gpt-latest"] },
                    application,
                    sourceRevision: "stale-source-revision",
                    protocolKind: "openai_responses" as const,
                    model: { canonicalId: "gpt-5", aliases: ["gpt-latest"] },
                    reasoningEffort: { supported: false as const },
                }],
            } };
        });
        const rotatedDuringUpdate = await post(
            "/v1/teams/credential-resources/update",
            owner.id,
            {
                resourceId: managedResource.id,
                expectedRevision: 1,
                replacement: {
                    ...replacement,
                    requestPolicy: {
                        ...replacement.requestPolicy,
                        allowedProtocolKinds: null,
                        allowedModelIds: ["gpt-5"],
                    },
                    custodian: {
                        source: connectedAccountSource,
                        deliveryPolicy: { preferredAllowedModes: ["brokered"] },
                        brokerPlacement: { kind: "machine", machineId: broker.id },
                    },
                },
            },
        );
        expect(rotatedDuringUpdate.statusCode, rotatedDuringUpdate.body).toBe(400);
        expect(rotatedDuringUpdate.json()).toEqual({ error: "update_required" });
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: managedResource.id } }))
            .resolves.toMatchObject({ revision: 1, sourceBindingJson: JSON.stringify(providerSource) });

        const replacedSource = await post(
            "/v1/teams/credential-resources/update",
            owner.id,
            {
                resourceId: managedResource.id,
                expectedRevision: 1,
                replacement: {
                    ...replacement,
                    requestPolicy: {
                        ...replacement.requestPolicy,
                        allowedProtocolKinds: null,
                        allowedModelIds: ["gpt-5"],
                    },
                    custodian: {
                        source: connectedAccountSource,
                        deliveryPolicy: { preferredAllowedModes: ["brokered"] },
                        brokerPlacement: { kind: "machine", machineId: broker.id },
                    },
                },
            },
        );
        expect(replacedSource.statusCode, replacedSource.body).toBe(200);
        expect(replacedSource.json()).toEqual({ resourceId: managedResource.id, revision: 2 });
        expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({
            userId: owner.id,
            params: { machineId: broker.id, source: connectedAccountSource },
        }));
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: managedResource.id } })).resolves.toMatchObject({
            revision: 2,
            sourceBindingJson: JSON.stringify(connectedAccountSource),
            requestPolicyJson: JSON.stringify({
                ...replacement.requestPolicy,
                allowedProtocolKinds: null,
                allowedModelIds: ["gpt-5"],
            }),
        });

        rpc.mockClear();
        const denied = await post(
            "/v1/teams/credential-resources/request-policy-support/get",
            outsider.id,
            {
                scope: "source_draft",
                teamId: team.id,
                source: providerSource,
                brokerPlacement: { kind: "machine", machineId: broker.id },
            },
        );
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toEqual({ error: "resource_forbidden" });
        expect(rpc).not.toHaveBeenCalled();

        rpc.mockResolvedValue({ ok: true, result: {
            status: "success",
            agentTargetKey: application.agentTargetKey,
            groups: [{
                connectionId: providerSource.connectionId,
                providerName: "OpenAI",
                connectionName: "Work",
                connectionRole: "named",
                connectionDisplayNameMode: "custom",
                connectionRevision: 1,
                sourceAuthority: {
                    provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                    connectionSecurityFingerprint: providerSource.connectionSecurityFingerprint,
                },
                sourceRevision: responsesModel.sourceRevision,
                modelLoadAction: "available",
                modelLoadPreflightPolicy: null,
                authorization: { authorized: true },
                manualModelPolicy: "allowed",
                supportsFreeformModelIds: false,
                suppressedConnectedServiceIds: [],
                rows: supportedModels.map(model => ({
                    ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: providerSource.connectionId,
                        modelId: model.descriptor.id },
                    descriptor: model.descriptor,
                    application: model.application,
                    sources: { manual: false, static: true, probe: false },
                    confidence: "verified_static",
                    compatibility: {
                        result: {
                            status: "verified",
                            selectedProtocol: model.application.protocol,
                            evidence: { sourceUrls: ["https://docs.example.test/openai"], verifiedAt: "2026-09-11" },
                        },
                        compatibilityFingerprint: "compatibility:v1:current",
                        confirmed: false,
                    },
                    endpointHealth: "not_checked",
                    catalog: { stale: false },
                    loadState: "unknown",
                    visibility: "visible",
                })),
            }],
        } });
        const listOffers = async (requestedApplication: typeof application | typeof chatApplication) => {
            const response = await post("/v1/teams/credential-resources/entitled/list", manager.id, {
                teamId: team.id, resourceId: canonicalResourceId, application: requestedApplication,
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().resources;
        };
        expect(await listOffers(application)).toEqual([expect.objectContaining({
            id: canonicalResourceId,
            providerModels: [expect.objectContaining({ application,
                selection: expect.objectContaining({ modelId: "gpt-5", deliveryMode: "brokered" }) })],
        })]);
        expect(await listOffers(chatApplication)).toEqual([expect.objectContaining({
            id: canonicalResourceId, providerModels: [],
        })]);
    });

    it.each(['resource', 'source_draft'] as const)('admits %s request-policy Pool placement through the canonical enabled and ownership decision', async (scope) => {
        const owner = await createAccount();
        const outsider = await createAccount();
        const team = await db.team.create({ data: {
            name: 'Request-policy Pool admission', memberships: { create: { accountId: owner.id, role: 'owner' } },
        } });
        const broker = await db.machine.create({ data: {
            id: `policy-pool-admission-${owner.id}`, accountId: owner.id, metadata: '{}', kind: 'persistent',
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, name: 'Policy brokers',
            members: { create: { machineId: broker.id, priorityTier: 0, enabled: true } },
        } });
        const foreignPool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: outsider.id, name: 'Another custodian’s brokers',
        } });
        const source = {
            v: 1, kind: 'provider_connection', connectionId: 'pool-admission-source',
            connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`, credentialSlotId: 'apiKey',
        } as const;
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: 'Pool policy source',
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify(source), brokerPoolId: pool.id,
        } });
        const previousPools = process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        let online = true;
        // Presence discovery and daemon RPC are network boundaries; placement, feature and source owners remain real.
        const presence = vi.fn(async () => online
            ? [{ data: { clientType: 'machine-scoped', userId: owner.id, machineId: broker.id } }]
            : []);
        const rpc = vi.fn(async () => ({ ok: true as const, result: {
            status: 'success', models: [{
                descriptor: { id: 'gpt-5', name: 'GPT-5' },
                application: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
                    endpointTemplateId: 'responses', protocol: 'openai-responses',
                },
                sourceRevision: 'pool-admission-source-revision', protocolKind: 'openai_responses',
                model: { canonicalId: 'gpt-5', aliases: [] }, reasoningEffort: { supported: false },
            }],
        } }));
        const support = (poolId = pool.id) => post('/v1/teams/credential-resources/request-policy-support/get', owner.id,
            scope === 'resource'
                ? { scope, resourceId: resource.id }
                : { scope, teamId: team.id, source, brokerPlacement: { kind: 'machine_pool', poolId } });
        try {
            process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = 'true';
            app.machineDaemonPresence = { in: () => ({ fetchSockets: presence }) };
            app.forwardRpcForUser = rpc;
            expect((await support()).json()).toMatchObject({ status: 'available', models: [{ descriptor: { id: 'gpt-5' } }] });

            online = false;
            presence.mockClear();
            rpc.mockClear();
            expect((await support()).json()).toEqual({ status: 'unavailable', reason: 'broker_unavailable' });
            expect(presence).toHaveBeenCalledOnce();
            expect(rpc).not.toHaveBeenCalled();

            online = true;
            process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = 'false';
            presence.mockClear();
            expect((await support()).json()).toEqual({ status: 'unavailable', reason: 'broker_unavailable' });
            expect(presence).not.toHaveBeenCalled();
            expect(rpc).not.toHaveBeenCalled();

            process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = 'true';
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerPoolId: foreignPool.id } });
            expect((await support(foreignPool.id)).json()).toEqual({ status: 'unavailable', reason: 'broker_unavailable' });
            expect(presence).not.toHaveBeenCalled();
            expect(rpc).not.toHaveBeenCalled();
            if (scope === 'resource') {
                await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerMachineId: broker.id } });
                const corrupt = await support();
                expect(corrupt.statusCode, corrupt.body).toBe(400);
                expect(corrupt.json()).toEqual({ error: 'resource_corrupt' });
                expect(presence).not.toHaveBeenCalled();
                expect(rpc).not.toHaveBeenCalled();
            }
        } finally {
            if (previousPools === undefined) delete process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
            else process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = previousPools;
            app.machineDaemonPresence = previousPresence;
            app.forwardRpcForUser = previousRpc;
        }
    });

    it("requires consensus before reporting a Pool-wide request-policy broker refusal", async () => {
        const owner = await createAccount();
        const team = await db.team.create({ data: {
            name: "Request-policy refusal consensus",
            memberships: { create: { accountId: owner.id, role: "owner" } },
        } });
        const machines = await Promise.all(["first", "second"].map(label => db.machine.create({ data: {
            id: `${label}-consensus-broker-${owner.id}`, accountId: owner.id, metadata: "{}", kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } })));
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, name: "Refusal consensus brokers",
            members: { create: machines.map(machine => ({ machineId: machine.id, priorityTier: 0, enabled: true })) },
        } });
        const source = {
            v: 1, kind: "provider_connection", connectionId: "consensus-policy-connection",
            connectionSecurityFingerprint: `connection-security:v1:${"c".repeat(43)}`, credentialSlotId: "apiKey",
        } as const;
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        try {
            // Socket discovery and daemon RPC are network boundaries; source admission,
            // Pool selection, refusal aggregation and response schemas remain real.
            app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => machines.map(machine => ({
                data: { clientType: "machine-scoped", userId: owner.id, machineId: machine.id },
            })) }) };
            const applicationUnavailable = { status: "unavailable", reason: "application_unavailable" };
            const modelUnavailable = { status: "unavailable", reason: "model_unavailable" };
            const sourceUnavailable = { status: "unavailable", reason: "source_unavailable" };
            for (const scenario of [
                { responses: [applicationUnavailable, modelUnavailable], reason: "broker_unavailable" },
                { responses: [applicationUnavailable, null], reason: "broker_unavailable" },
                { responses: [applicationUnavailable, { status: "invalid" }], reason: "broker_unavailable" },
                { responses: [applicationUnavailable, applicationUnavailable], reason: "unsupported_application" },
                { responses: [modelUnavailable, modelUnavailable], reason: "model_catalog_unavailable" },
                { responses: [sourceUnavailable, sourceUnavailable], reason: "source_unavailable" },
            ]) {
                app.forwardRpcForUser = async input => {
                    const index = machines.findIndex(machine => input.method.startsWith(`${machine.id}:`));
                    const result = scenario.responses[index];
                    return result === null ? { ok: false, error: "offline" } : { ok: true, result };
                };
                const response = await post("/v1/teams/credential-resources/request-policy-support/get", owner.id, {
                    scope: "source_draft", teamId: team.id, source,
                    brokerPlacement: { kind: "machine_pool", poolId: pool.id },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect.soft(response.json(), JSON.stringify(scenario.responses)).toEqual({ status: "unavailable", reason: scenario.reason });
            }
        } finally {
            app.machineDaemonPresence = previousPresence;
            app.forwardRpcForUser = previousRpc;
        }
    });

    it.each(["machine", "machine_pool"] as const)("uses positive partial presence for %s request-policy support and save preflights", async (placementKind) => {
        const owner = await createAccount();
        const team = await db.team.create({ data: { name: "Partial request-policy census" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const machines = await Promise.all(["observed", "unobserved"].map(label => db.machine.create({ data: {
            id: `${label}-policy-broker-${owner.id}`, accountId: owner.id, metadata: "{}", kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } })));
        const [broker, unobserved] = machines;
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, name: "Partially observed brokers",
            members: { create: [
                { machineId: unobserved.id, priorityTier: 0, enabled: true },
                { machineId: broker.id, priorityTier: 1, enabled: true },
            ] },
        } });
        const placement = placementKind === "machine"
            ? { kind: "machine" as const, machineId: broker.id }
            : { kind: "machine_pool" as const, poolId: pool.id };
        const source = {
            v: 1, kind: "provider_connection", connectionId: "partial-policy-connection",
            connectionSecurityFingerprint: `connection-security:v1:${"p".repeat(43)}`, credentialSlotId: "apiKey",
        } as const;
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses", protocol: "openai-responses",
        } as const;
        // Real room discovery and Redis adapters; only the unrelated peer's external
        // transport ingress is held, exactly as in the discovery recovery harness.
        const cluster = await startRedisAdapterRecoveryCluster({ nodeCount: 3 });
        const previousPresence = app.machineDaemonPresence;
        const previousRpc = app.forwardRpcForUser;
        const client = connect(`http://127.0.0.1:${cluster.nodes[1].port}`, {
            path: "/v1/updates", transports: ["websocket"], reconnection: false, autoConnect: false,
        });
        try {
            const joined = new Promise<void>(resolve => cluster.nodes[1].io.once("connection", socket => {
                const identity = { clientType: "machine-scoped" as const, userId: owner.id, machineId: broker.id };
                socket.data = identity;
                void socket.join(getSocketRooms(identity));
                resolve();
            }));
            client.connect();
            await joined;
            const adapter = cluster.nodes[2]!.io.of("/").adapter;
            if (!(adapter instanceof ClusterAdapter)) throw new Error("Expected real ClusterAdapter");
            const receiver = adapter as unknown as { onMessage(message: ClusterMessage, offset?: string): void };
            const onMessage = receiver.onMessage.bind(receiver);
            vi.spyOn(receiver, "onMessage").mockImplementation((message, offset) => {
                if (message.type === MessageType.FETCH_SOCKETS || message.type === MessageType.SERVER_SIDE_EMIT) return;
                onMessage(message, offset);
            });
            app.machineDaemonPresence = cluster.nodes[0].io;
            expect(await getMachineDaemonPresenceInventory({ accountId: owner.id, io: cluster.nodes[0].io }))
                .toEqual({ state: "partial", machineIds: new Set([broker.id]) });
            // The daemon RPC is the external boundary; projection, policy admission,
            // source currentness, Pool selection and SQLite persistence stay real.
            const rpc = vi.fn(async (_input: unknown): Promise<{ ok: true; result: unknown }> => ({ ok: true, result: {
                status: "success", models: [{
                    descriptor: { id: "gpt-5", name: "GPT-5" }, application, sourceRevision: "partial-source-revision",
                    protocolKind: "openai_responses", model: { canonicalId: "gpt-5", aliases: [] },
                    reasoningEffort: { supported: false },
                }],
            } }));
            app.forwardRpcForUser = rpc;
            const support = await post("/v1/teams/credential-resources/request-policy-support/get", owner.id, {
                scope: "source_draft", teamId: team.id, source, brokerPlacement: placement,
            });
            expect(support.statusCode, support.body).toBe(200);
            expect(support.json()).toEqual({ status: "available", models: [{
                descriptor: { id: "gpt-5", name: "GPT-5" }, application, sourceRevision: "partial-source-revision",
                allowedProtocolKinds: ["openai_responses"], reasoningEffort: null,
            }] });
            expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({
                method: `${broker.id}:daemon.providers.teamCredentialRequestPolicy.support`,
                params: { machineId: broker.id, source, ...(placementKind === "machine_pool" ? { refreshPolicy: "current_only" } : {}) },
            }));
            const requestPolicy = { allowedProtocolKinds: ["openai_responses"], allowedModelIds: ["gpt-5"], reasoningEffort: null };
            const draft = {
                teamId: team.id, source, brokerPlacement: placement, displayName: plainPrivateLabel("Partial census policy"),
                deliveryPolicy: { preferredAllowedModes: ["brokered"] }, sessionUsePolicy: "personal_allowed", requestPolicy,
                allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], usageLimits: [],
            };
            const rejectedId = `unsupported-partial-policy-${owner.id}`;
            const rejected = await post("/v1/teams/credential-resources/create", owner.id, {
                ...draft, resourceId: rejectedId, requestPolicy: { ...requestPolicy, allowedModelIds: ["unobserved-model"] },
            });
            expect(rejected.statusCode, rejected.body).toBe(400);
            expect(rejected.json()).toEqual({ error: "update_required" });
            expect(await db.teamCredentialResource.findUnique({ where: { id: rejectedId } })).toBeNull();
            const resourceId = `supported-partial-policy-${owner.id}`;
            const created = await post("/v1/teams/credential-resources/create", owner.id, { ...draft, resourceId });
            expect(created.statusCode, created.body).toBe(200);
            const updatedPolicy = { ...requestPolicy, allowedModelIds: null };
            const replacement = {
                enabled: true, displayName: plainPrivateLabel("Updated partial policy"), sessionUsePolicy: "personal_allowed",
                requestPolicy: updatedPolicy, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
                usageLimitDelta: { upserts: [], deleteIds: [] },
            };
            const updated = await post("/v1/teams/credential-resources/update", owner.id, {
                resourceId, expectedRevision: 0, replacement,
            });
            expect(updated.statusCode, updated.body).toBe(200);
            expect(updated.json()).toEqual({ resourceId, revision: 1 });
            expect(await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resourceId } })).toMatchObject({
                revision: 1, requestPolicyJson: JSON.stringify(updatedPolicy),
            });
            expect(rpc.mock.calls.every(([input]) => (
                typeof input === "object" && input !== null && "method" in input
                && String(input.method).startsWith(`${broker.id}:`)
            ))).toBe(true);

            rpc.mockResolvedValueOnce({ ok: true, result: { status: "unavailable", reason: "application_unavailable" } });
            const unsupportedApplication = await post("/v1/teams/credential-resources/request-policy-support/get", owner.id, {
                scope: "source_draft", teamId: team.id, source, brokerPlacement: placement,
            });
            expect(unsupportedApplication.json()).toEqual({ status: "unavailable", reason: "unsupported_application" });

            rpc.mockClear();
            if (placementKind === "machine_pool") {
                await db.machinePoolMember.updateMany({ where: { poolId: pool.id, machineId: broker.id }, data: { enabled: false } });
            }
            const missingPlacement = placementKind === "machine"
                ? { kind: "machine", machineId: unobserved.id }
                : placement;
            const unavailable = await post("/v1/teams/credential-resources/request-policy-support/get", owner.id, {
                scope: "source_draft", teamId: team.id, source, brokerPlacement: missingPlacement,
            });
            expect(unavailable.statusCode, unavailable.body).toBe(200);
            expect(unavailable.json()).toEqual({ status: "unavailable", reason: "broker_unavailable" });
            const missingId = `unobserved-partial-policy-${owner.id}`;
            const missing = await post("/v1/teams/credential-resources/create", owner.id, {
                ...draft, resourceId: missingId, brokerPlacement: missingPlacement,
            });
            expect(missing.statusCode, missing.body).toBe(400);
            expect(missing.json()).toEqual({ error: "broker_unavailable" });
            expect(await db.teamCredentialResource.findUnique({ where: { id: missingId } })).toBeNull();
            expect(rpc).not.toHaveBeenCalled();
        } finally {
            app.machineDaemonPresence = previousPresence;
            app.forwardRpcForUser = previousRpc;
            client.disconnect();
            vi.restoreAllMocks();
            await cluster.close();
        }
    });

    async function enrollEmailPassword(accountId: string) {
        const credential = {
            v: 1,
            kind: "password_verifier",
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: {
                v: 1,
                algorithm: "scrypt",
                parameters: { n: 16384, r: 8, p: 5, keyLength: 32 },
                salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(4)),
                digest: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(8)),
            } },
        } satisfies AccountPasswordCredentialV1;
        await db.accountPasswordCredential.create({
            data: { accountId, revision: 1, credential },
        });
        await db.accountIdentity.create({
            data: {
                accountId,
                provider: "email",
                providerUserId: `${accountId}@restricted-team.test`,
                profile: {},
            },
        });
    }

    it("lists a qualified non-manager's own resources without granting Team administration fields", async () => {
        const custodian = await createAccount();
        const manager = await createAccount();
        const team = await db.team.create({ data: { name: "Source-owner list" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "My offered source",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "team_visibility_required",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "provider_connection",
                connectionId: "source-owner-list",
                connectionSecurityFingerprint: `connection-security:v1:${"s".repeat(43)}`,
                credentialSlotId: "apiKey",
            }),
        } });

        const own = await post("/v1/teams/credential-resources/list", custodian.id, { teamId: team.id });
        expect(own.statusCode, own.body).toBe(200);
        expect(own.json().resources).toEqual([expect.objectContaining({
            id: resource.id,
            source: expect.objectContaining({ connectionId: "source-owner-list" }),
            capabilities: expect.objectContaining({ disable: true, delete: true, managePolicy: false }),
        })]);
        expect(own.json().viewer).toEqual({ manageCredentials: false, offerOwnCredential: true });

        const managed = await post("/v1/teams/credential-resources/list", manager.id, { teamId: team.id });
        expect(managed.statusCode, managed.body).toBe(200);
        expect(managed.json().resources).toEqual([expect.objectContaining({
            id: resource.id,
            source: null,
            brokerPlacement: null,
        })]);
        expect(managed.body).not.toContain("source-owner-list");
    });

    it("lets a non-manager custodian replace only its source while preserving hidden manager fields", async () => {
        const custodian = await createAccount();
        const manager = await createAccount();
        const team = await db.team.create({ data: { name: "Custodian source repair" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "owner" } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Builders") } });
        const broker = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: custodian.id, metadata: "{}", kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const service = { pluginId: "source-repair.accounts", localId: "primary" };
        const account = { service, accountId: "healthy-account" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: custodian.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            connectedAccountId: account.accountId, qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account),
            authenticationModeId: "api-key", token: new Uint8Array([1]),
            metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: createConnectedServiceCredentialRevision(), values: {} },
        } });
        const source = { v: 1, kind: "connected_account", target: { kind: "account", account }, credentialIncarnation: credential.id } as const;
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: "Offered source", enabled: false,
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "team_visibility_required",
            requestPolicyJson: '{ "allowedProtocolKinds": ["openai_responses"], "allowedModelIds": ["model-a"], "reasoningEffort": null }',
            allMembersDeliveryMode: "brokered", brokerMachineId: broker.id,
            sourceBindingJson: JSON.stringify({ ...source, credentialIncarnation: "replaced-incarnation" }),
        } });
        const groupGrant = await db.teamCredentialGroupGrant.create({ data: { resourceId: resource.id, teamGroupId: group.id, deliveryMode: "brokered", allowTeamAutomations: true } });
        const memberGrant = await db.teamCredentialMemberGrant.create({ data: { resourceId: resource.id, teamMembershipId: membership.id, deliveryMode: "brokered", allowTeamAutomations: true } });
        const limit = await db.teamCredentialUsageLimit.create({ data: {
            resourceId: resource.id, subjectKind: "resource", subjectId: "", period: "month", metric: "inference_requests", maximum: "23",
        } });
        const read = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
        expect(read.statusCode, read.body).toBe(200);
        const summary = TeamCredentialResourceSummaryV1Schema.parse(read.json());
        expect(summary).toMatchObject({ sessionUsePolicy: "personal_allowed", requestPolicy: null,
            allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], capabilities: { managePolicy: false, manageAudience: false, manageLimits: false } });
        const custodianBlock = { source, deliveryPolicy: { preferredAllowedModes: ["brokered", "direct"] }, brokerPlacement: { kind: "machine", machineId: broker.id } } as const;
        // Reproduces the old editor's full replacement from a masked summary.
        const masked = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id, expectedRevision: 0, replacement: {
                enabled: summary.enabled, displayName: plainPrivateLabel("Offered source"), sessionUsePolicy: summary.sessionUsePolicy,
                requestPolicy: summary.requestPolicy, allMembersAllowedRoutes: summary.allMembersAllowedRoutes,
                groupGrants: summary.groupGrants, memberGrants: summary.memberGrants,
                usageLimitDelta: { upserts: [], deleteIds: [] }, custodian: custodianBlock,
            },
        });
        expect(masked.statusCode, masked.body).toBe(403);
        expect(masked.json()).toMatchObject({ error: "resource_forbidden" });
        const repaired = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id, expectedRevision: 0, replacement: { custodian: custodianBlock },
        });
        expect(repaired.statusCode, repaired.body).toBe(200);
        expect(repaired.json()).toEqual({ resourceId: resource.id, revision: 1 });
        for (const managerEdit of [
            { enabled: true }, { displayName: plainPrivateLabel("Unauthorized rename") }, { sessionUsePolicy: "personal_allowed" },
            { requestPolicy: null }, { allMembersAllowedRoutes: null }, { groupGrants: [] }, { memberGrants: [] },
            { usageLimitDelta: { upserts: [], deleteIds: [limit.id] } },
        ]) {
            const refused = await post("/v1/teams/credential-resources/update", custodian.id, {
                resourceId: resource.id, expectedRevision: 1, replacement: { custodian: custodianBlock, ...managerEdit },
            });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toMatchObject({ error: "resource_forbidden" });
        }
        expect(await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).toMatchObject({
            enabled: resource.enabled, displayName: resource.displayName, sessionUsePolicy: resource.sessionUsePolicy,
            requestPolicyJson: resource.requestPolicyJson, allMembersDeliveryMode: JSON.stringify(["brokered"]),
            sourceBindingJson: JSON.stringify(source), revision: 1,
        });
        expect(await db.teamCredentialGroupGrant.findMany({ where: { resourceId: resource.id } })).toEqual([groupGrant]);
        expect(await db.teamCredentialMemberGrant.findMany({ where: { resourceId: resource.id } })).toEqual([memberGrant]);
        expect(await db.teamCredentialUsageLimit.findMany({ where: { resourceId: resource.id } })).toEqual([limit]);
        const stale = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id, expectedRevision: 0, replacement: { custodian: custodianBlock },
        });
        expect(stale.statusCode, stale.body).toBe(409);
        expect(stale.json()).toMatchObject({ error: "resource_changed" });
        const managed = await post("/v1/teams/credential-resources/update", manager.id, {
            resourceId: resource.id, expectedRevision: 1, replacement: {
                enabled: true, displayName: plainPrivateLabel("Manager policy"), sessionUsePolicy: "team_context_required", requestPolicy: null,
                allMembersAllowedRoutes: null,
                groupGrants: [{ teamGroupId: group.id, allowedRoutes: ["brokered"] }],
                memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: ["brokered"] }],
                usageLimitDelta: { upserts: [], deleteIds: [] },
            },
        });
        expect(managed.statusCode, managed.body).toBe(200);
        expect(managed.json()).toEqual({ resourceId: resource.id, revision: 2 });
        expect(await db.teamCredentialGroupGrant.findMany({ where: { resourceId: resource.id } }))
            .toMatchObject([{ teamGroupId: group.id, allowTeamAutomations: true }]);
        expect(await db.teamCredentialMemberGrant.findMany({ where: { resourceId: resource.id } }))
            .toMatchObject([{ teamMembershipId: membership.id, allowTeamAutomations: true }]);
    });

    it("uses a query-bound stable keyset for equal names and non-sort updates", async () => {
        const owner = await createAccount();
        const team = await db.team.create({ data: { name: "Credential pagination" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "pagination-source" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"p".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        for (const row of [
            { id: `page-a-${owner.id}`, displayName: "Alpha" },
            { id: `page-same-a-${owner.id}`, displayName: "Same" },
            { id: `page-same-b-${owner.id}`, displayName: "Same" },
            { id: `page-same-c-${owner.id}`, displayName: "Same" },
            { id: `page-same-d-${owner.id}`, displayName: "Same" },
            { id: `page-z-${owner.id}`, displayName: "Zulu" },
        ]) {
            await db.teamCredentialResource.create({ data: {
                ...row,
                teamId: team.id,
                custodianAccountId: owner.id,
                disclosureCeiling: "direct_allowed",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify(source),
            } });
        }

        const first = await post("/v1/teams/credential-resources/list", owner.id, { teamId: team.id, limit: 2 });
        expect(first.statusCode, first.body).toBe(200);
        expect(first.json().resources.map((row: { id: string }) => row.id)).toEqual([
            `page-a-${owner.id}`,
            `page-same-a-${owner.id}`,
        ]);
        expect(first.json().nextCursor).toEqual(expect.any(String));
        await db.teamCredentialResource.update({
            where: { id: `page-a-${owner.id}` },
            data: { enabled: false, revision: { increment: 1 } },
        });
        const second = await post("/v1/teams/credential-resources/list", owner.id, {
            teamId: team.id,
            limit: 2,
            cursor: first.json().nextCursor,
        });
        expect(second.statusCode, second.body).toBe(200);
        expect(second.json().resources.map((row: { id: string }) => row.id)).toEqual([
            `page-same-b-${owner.id}`,
            `page-same-c-${owner.id}`,
        ]);
        expect(second.json().nextCursor).toEqual(expect.any(String));
        const third = await post("/v1/teams/credential-resources/list", owner.id, {
            teamId: team.id,
            limit: 2,
            cursor: second.json().nextCursor,
        });
        expect(third.statusCode, third.body).toBe(200);
        expect(third.json().resources.map((row: { id: string }) => row.id)).toEqual([
            `page-same-d-${owner.id}`,
            `page-z-${owner.id}`,
        ]);
        expect(third.json().nextCursor).toBeNull();
        const allIds = [...first.json().resources, ...second.json().resources, ...third.json().resources]
            .map((row: { id: string }) => row.id);
        expect(new Set(allIds).size).toBe(6);

        const mismatched = await post("/v1/teams/credential-resources/list", owner.id, {
            teamId: team.id,
            limit: 2,
            search: "Same",
            cursor: first.json().nextCursor,
        });
        expect({ status: mismatched.statusCode, body: mismatched.json() }).toEqual({
            status: 400,
            body: { error: "invalid_resource_input" },
        });
        const malformed = await post("/v1/teams/credential-resources/list", owner.id, {
            teamId: team.id,
            cursor: "not-a-valid-cursor",
        });
        expect({ status: malformed.statusCode, body: malformed.json() }).toEqual({
            status: 400,
            body: { error: "invalid_resource_input" },
        });
    });

    it("filters administration rows by effective delivery grants and only current external keys", async () => {
        const owner = await createAccount();
        const recipient = await createAccount();
        const team = await db.team.create({ data: { name: "Credential list filters" } });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner" },
        });
        const recipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "member" },
        });
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "filter-source" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"f".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        const createResource = async (input: Readonly<{
            id: string;
            ceiling?: "brokered_only" | "direct_allowed";
            mode?: "brokered" | "direct" | "both";
            enabled?: boolean;
        }>) => await db.teamCredentialResource.create({ data: {
            id: `${input.id}-${owner.id}`,
            teamId: team.id,
            custodianAccountId: owner.id,
            displayName: input.id,
            enabled: input.enabled ?? true,
            disclosureCeiling: input.ceiling ?? "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            allMembersDeliveryMode: input.mode ?? null,
        } });
        const brokered = await createResource({ id: "Brokered grant", mode: "brokered" });
        const direct = await createResource({ id: "Direct grant", mode: "direct" });
        const both = await createResource({ id: "Both grant", mode: "both" });
        const ceilingOnly = await createResource({ id: "Ceiling only", ceiling: "brokered_only" });
        const currentExternal = await createResource({ id: "Current external", mode: "brokered" });
        const expiredExternal = await createResource({ id: "Expired external", mode: "brokered" });
        const disabledExternal = await createResource({ id: "Disabled external", mode: "brokered", enabled: false });
        // Six withdrawn rows sort ahead of the one current row, so a page of
        // one only fills after advancing through more candidate windows than
        // any fixed local budget would allow.
        const withdrawnExternalRows = await Promise.all(
            [1, 2, 3, 4, 5, 6].map((index) => createResource({ id: `A withdrawn external ${index}` })),
        );
        await db.teamCredentialMemberGrant.createMany({ data: withdrawnExternalRows.map((resource) => ({
            resourceId: resource.id,
            teamMembershipId: recipientMembership.id,
            deliveryMode: "brokered",
        })) });
        const future = new Date(Date.now() + 60_000);
        const past = new Date(Date.now() - 60_000);
        for (const [index, row] of [currentExternal, expiredExternal, disabledExternal].entries()) {
            await db.teamCredentialExternalApiKey.create({ data: {
                id: `filter-key-${index}-${owner.id}`,
                resourceId: row.id,
                teamMembershipId: membership.id,
                label: `Key ${index}`,
                displayPrefix: `hpk_${index}`,
                secretDigest: `filter-digest-${index}-${owner.id}`,
                expiresAt: row.id === expiredExternal.id ? past : future,
            } });
        }
        for (const [index, resource] of withdrawnExternalRows.entries()) {
            await db.teamCredentialExternalApiKey.create({ data: {
                id: `filter-key-withdrawn-${index}-${owner.id}`,
                resourceId: resource.id,
                teamMembershipId: recipientMembership.id,
                label: `Withdrawn audience key ${index}`,
                displayPrefix: `hpk_withdrawn_${index}`,
                secretDigest: `filter-digest-withdrawn-${index}-${owner.id}`,
                expiresAt: future,
            } });
        }
        await db.teamCredentialMemberGrant.deleteMany({ where: {
            resourceId: { in: withdrawnExternalRows.map((resource) => resource.id) },
            teamMembershipId: recipientMembership.id,
        } });

        const listIds = async (filter: "brokered" | "direct" | "external_api") => {
            const response = await post("/v1/teams/credential-resources/list", owner.id, { teamId: team.id, filter });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().resources.map((row: { id: string }) => row.id) as string[];
        };

        const brokeredIds = await listIds("brokered");
        expect(brokeredIds).toEqual(expect.arrayContaining([
            brokered.id,
            both.id,
            currentExternal.id,
            expiredExternal.id,
            disabledExternal.id,
        ]));
        expect(brokeredIds).not.toContain(ceilingOnly.id);
        const directIds = await listIds("direct");
        expect(directIds).toEqual(expect.arrayContaining([direct.id, both.id]));
        expect(directIds).not.toContain(brokered.id);
        const externalResponse = await post("/v1/teams/credential-resources/list", owner.id, {
            teamId: team.id,
            filter: "external_api",
            limit: 1,
        });
        expect(externalResponse.statusCode, externalResponse.body).toBe(200);
        expect(externalResponse.json()).toMatchObject({
            resources: [{ id: currentExternal.id }],
            nextCursor: null,
        });
    });

    it("continues needs-attention filtering until it fills from later keyset rows", async () => {
        const owner = await createAccount();
        const team = await db.team.create({ data: { name: "Credential attention continuation" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const service = { pluginId: "attention.source", localId: "primary" };
        const account = { service, accountId: "attention-account" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: owner.id,
            servicePluginId: service.pluginId,
            serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            connectedAccountId: account.accountId,
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(account),
            authenticationModeId: "api-key",
            token: Buffer.from("attention-source-material"),
            metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: createConnectedServiceCredentialRevision(), values: {} },
        } });
        const source = {
            v: 1 as const,
            kind: "connected_account" as const,
            target: { kind: "account" as const, account },
            credentialIncarnation: credential.id,
        };
        for (const displayName of ["Alpha", "Bravo", "Charlie", "Delta", "Zulu"]) {
            await db.teamCredentialResource.create({ data: {
                id: `attention-${displayName}-${owner.id}`,
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName,
                enabled: displayName !== "Zulu",
                disclosureCeiling: "direct_allowed",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify(source),
            } });
        }
        const resources: Array<{ id: string; readiness: { kind: string } }> = [];
        let cursor: string | null = null;
        do {
            const response = await post("/v1/teams/credential-resources/list", owner.id, {
                teamId: team.id, filter: "needs_attention", limit: 2, ...(cursor ? { cursor } : {}),
            });
            expect(response.statusCode, response.body).toBe(200);
            resources.push(...response.json().resources);
            cursor = response.json().nextCursor;
        } while (cursor);
        expect(resources).toEqual([
            expect.objectContaining({ id: `attention-Zulu-${owner.id}`, readiness: { kind: "resource_unavailable" } }),
        ]);
    });

    it("asks each computer once per share and describes a shared Provider source once", async () => {
        const owner = await createAccount();
        const team = await db.team.create({ data: { name: "Batched credential readiness" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const machine = async (suffix: string) => await db.machine.create({ data: {
            id: `batched-readiness-${suffix}-${owner.id}`,
            accountId: owner.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const machineA = await machine("a");
        const machineB = await machine("b");
        const pool = await db.machinePool.create({ data: {
            id: `batched-readiness-pool-${owner.id}`,
            accountId: owner.id,
            name: "Ready Pool",
            members: { create: [
                { machineId: machineA.id, priorityTier: 0, enabled: true },
                { machineId: machineB.id, priorityTier: 1, enabled: true },
            ] },
        } });
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "batched-readiness-source" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"b".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        for (const [suffix, placement] of [
            ["machine-a-1", { brokerMachineId: machineA.id }],
            ["machine-a-2", { brokerMachineId: machineA.id }],
            ["machine-b", { brokerMachineId: machineB.id }],
            ["pool", { brokerPoolId: pool.id }],
        ] as const) {
            await db.teamCredentialResource.create({ data: {
                id: `batched-readiness-resource-${suffix}-${owner.id}`,
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName: `Ready ${suffix}`,
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify(source),
                ...placement,
            } });
        }
        const fetchSockets = vi.fn(async () => [machineA, machineB].map(row => ({
            data: { clientType: "machine-scoped", userId: owner.id, machineId: row.id },
        })));
        app.machineDaemonPresence = { in: () => ({ fetchSockets }) };
        const providerDescription = {
            connectionId: source.connectionId,
            contributionKey: "happier.provider.openai/openai",
            displayName: "OpenAI",
            providerName: "OpenAI",
            icon: null,
            role: "default" as const,
            displayNameMode: "automatic" as const,
            sourceStatus: "available" as const,
            probeCapability: "catalog" as const,
            manualModelPolicy: "allowed" as const,
            compatibility: [],
            grants: { accountEnabled: true, enabledMachineIds: [] },
            credential: { required: true, accountBound: true, boundMachineIds: [] },
            teamCredentialSourceOffer: {
                connectionId: source.connectionId,
                connectionSecurityFingerprint: source.connectionSecurityFingerprint,
                credentialSlotId: source.credentialSlotId,
                label: "OpenAI",
            },
            deployment: { kind: "external" as const },
            managedLocalOption: null,
            endpoints: [],
            scope: "account" as const,
            authorized: true,
            authorizationError: null,
            revision: 1,
            runtime: { health: "available" as const, modelCount: 1, checkedAt: 1 },
        };
        const rpc = vi.fn(async (input: Readonly<{ method: string }>) => input.method.endsWith("daemon.providers.connections.describe")
            ? { ok: true as const, result: {
                status: "success" as const,
                connections: [providerDescription],
                available: [], discoveryCandidates: [], localInstallations: [], diagnostics: [],
                diagnosticsTruncated: false, availableTruncated: false,
            } }
            : { ok: true as const, result: { status: "eligible" as const } });
        app.forwardRpcForUser = rpc;
        const response = await post("/v1/teams/credential-resources/list", owner.id, { teamId: team.id });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().resources).toHaveLength(4);
        expect(response.json().resources.every((row: { readiness: { kind: string } }) => (
            row.readiness.kind === "available"
        ))).toBe(true);
        expect(fetchSockets).toHaveBeenCalledTimes(1);
        expect(response.json().resources.find((row: { id: string }) => row.id.includes("resource-pool"))).toMatchObject({
            readiness: { kind: "available" },
            brokerPresentation: {
                selectedPool: { poolId: pool.id, availability: "available", availableMachineCount: 2 },
            },
        });
        const eligibilityCalls = rpc.mock.calls.filter(([input]) => input.method.endsWith("teamCredentialBroker.eligibility"));
        const descriptionCalls = rpc.mock.calls.filter(([input]) => input.method.endsWith("providers.connections.describe"));
        // The owner's record answers per share: four shares on two computers. The source itself is described once per computer.
        expect(eligibilityCalls).toHaveLength(8);
        expect(descriptionCalls).toHaveLength(2);
    });

    it("source-lists exact owned Account, Pool, and Provider rows after Team departure without Team administration data", async () => {
        const custodian = await createAccount();
        const unrelated = await createAccount();
        const team = await db.team.create({ data: { name: "Private source administration" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: unrelated.id, role: "admin" } });
        const service = { pluginId: "route.source-admin", localId: "primary" };
        const sources = {
            account: {
                v: 1 as const,
                kind: "connected_account" as const,
                target: { kind: "account" as const, account: { service, accountId: "account-1" } },
                credentialIncarnation: "credential-incarnation-1",
            },
            pool: {
                v: 1 as const,
                kind: "connected_pool" as const,
                target: { kind: "group" as const, service, groupId: "pool-1" },
                poolIncarnation: "pool-incarnation-1",
            },
            provider: {
                v: 1 as const,
                kind: "provider_connection" as const,
                connectionId: "provider-connection-1",
                connectionSecurityFingerprint: "connection-security:v1:route-source-admin",
                credentialSlotId: "apiKey",
            },
            otherProvider: {
                v: 1 as const,
                kind: "provider_connection" as const,
                connectionId: "provider-connection-2",
                connectionSecurityFingerprint: "connection-security:v1:route-other-source",
                credentialSlotId: "apiKey",
            },
        };
        for (const [id, source] of Object.entries(sources)) {
            await db.teamCredentialResource.create({ data: {
                id: `route-source-admin-${id}`,
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: `${id} source`,
                disclosureCeiling: "direct_allowed",
                sessionUsePolicy: "personal_allowed",
                requestPolicyJson: JSON.stringify({
                    allowedProtocolKinds: null,
                    allowedModelIds: null,
                    reasoningEffort: null,
                }),
                sourceBindingJson: JSON.stringify(source),
            } });
        }
        await db.teamCredentialResource.create({ data: {
            id: "route-source-admin-provider-2", teamId: team.id,
            custodianAccountId: custodian.id, displayName: "provider source",
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(sources.provider),
        } });
        for (const suffix of ["a", "b"]) {
            await db.teamCredentialResource.create({ data: {
                id: `route-source-admin-account-false-${suffix}`, teamId: team.id,
                custodianAccountId: custodian.id, displayName: `0 false account ${suffix}`,
                disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    ...sources.account,
                    target: {
                        ...sources.account.target,
                        account: {
                            ...sources.account.target.account,
                            service: { pluginId: "route.source-admin.other", localId: suffix },
                        },
                    },
                }),
            } });
        }

        const currentMemberTeamList = await post(
            "/v1/teams/credential-resources/list",
            custodian.id,
            { teamId: team.id },
        );
        expect(currentMemberTeamList.statusCode, currentMemberTeamList.body).toBe(200);
        expect(currentMemberTeamList.json().resources).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: "route-source-admin-provider",
                capabilities: expect.objectContaining({
                    managePolicy: false,
                    updateBrokerPlacement: true,
                    narrowDisclosure: true,
                    disable: true,
                    delete: true,
                }),
            }),
        ]));
        const currentMemberDetail = await post(
            "/v1/teams/credential-resources/get",
            custodian.id,
            { resourceId: "route-source-admin-provider" },
        );
        expect(currentMemberDetail.statusCode, currentMemberDetail.body).toBe(200);
        expect(currentMemberDetail.json()).toMatchObject({
            id: "route-source-admin-provider",
            requestPolicy: null,
            groupGrants: [],
            memberGrants: [],
            capabilities: {
                manageAudience: false,
                managePolicy: false,
                manageLimits: false,
                updateBrokerPlacement: true,
                narrowDisclosure: true,
                refreshDirectMaterial: true,
                disable: true,
                enable: false,
                delete: true,
            },
        });

        const managerTeamList = await post(
            "/v1/teams/credential-resources/list",
            unrelated.id,
            { teamId: team.id },
        );
        expect(managerTeamList.statusCode, managerTeamList.body).toBe(200);
        expect(managerTeamList.json().resources.find(
            (row: { id: string }) => row.id === "route-source-admin-provider",
        )).toMatchObject({
            capabilities: {
                manageAudience: true,
                managePolicy: true,
                manageLimits: true,
                updateBrokerPlacement: false,
                narrowDisclosure: false,
                refreshDirectMaterial: false,
                disable: true,
                enable: false,
                delete: true,
            },
        });

        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: custodian.id } });

        const list = async (source: unknown, actorAccountId = custodian.id) => await post(
            "/v1/teams/credential-resources/source-resources/list",
            actorAccountId,
            { source },
        );
        const accountResources: unknown[] = [];
        let accountCursor: string | null = null;
        do {
            const page = await post("/v1/teams/credential-resources/source-resources/list", custodian.id, {
                source: { v: 1, kind: "connected_account", target: sources.account.target }, limit: 1,
                ...(accountCursor ? { cursor: accountCursor } : {}),
            });
            expect(page.statusCode, page.body).toBe(200);
            accountResources.push(...page.json().resources);
            accountCursor = page.json().nextCursor;
        } while (accountCursor);
        const pool = await list({ v: 1, kind: "connected_pool", target: sources.pool.target });
        const providerFirst = await post("/v1/teams/credential-resources/source-resources/list", custodian.id, {
            source: { v: 1, kind: "provider_connection", connectionId: sources.provider.connectionId }, limit: 1,
        });
        const provider = await post("/v1/teams/credential-resources/source-resources/list", custodian.id, {
            source: { v: 1, kind: "provider_connection", connectionId: sources.provider.connectionId },
            cursor: providerFirst.json().nextCursor, limit: 1,
        });
        expect(pool.statusCode, pool.body).toBe(200);
        expect(providerFirst.statusCode, providerFirst.body).toBe(200);
        expect(provider.statusCode, provider.body).toBe(200);
        const wrongScope = await post("/v1/teams/credential-resources/source-resources/list", custodian.id, {
            source: { v: 1, kind: "provider_connection", connectionId: sources.otherProvider.connectionId },
            cursor: providerFirst.json().nextCursor, limit: 1,
        });
        expect(wrongScope.statusCode, wrongScope.body).toBe(400);
        // The Team the owner left is withheld, its id included (see the forbidden list below).
        expect(accountResources).toMatchObject([{ id: "route-source-admin-account", team: null }]);
        expect(pool.json().resources.map((row: { id: string }) => row.id)).toEqual(["route-source-admin-pool"]);
        expect([...providerFirst.json().resources, ...provider.json().resources]).toMatchObject([{
            id: "route-source-admin-provider",
            capabilities: {
                manageAudience: false,
                managePolicy: false,
                manageLimits: false,
                updateBrokerPlacement: false,
                narrowDisclosure: true,
                refreshDirectMaterial: false,
                disable: true,
                enable: false,
                delete: true,
            },
        }, { id: "route-source-admin-provider-2" }]);
        const guessed = await list({
            v: 1,
            kind: "provider_connection",
            connectionId: sources.provider.connectionId,
        }, unrelated.id);
        expect(guessed.statusCode, guessed.body).toBe(200);
        expect(guessed.json()).toEqual({ resources: [], nextCursor: null });
        for (const forbidden of [
            team.id,
            "custodianAccountId",
            "sourceBindingJson",
            "groupGrants",
            "memberGrants",
            "requestPolicy",
            "usageLimits",
            sources.provider.connectionSecurityFingerprint,
            sources.provider.credentialSlotId,
        ]) {
            expect(provider.body).not.toContain(forbidden);
        }
        const providerRevision = provider.json().resources[0].revision as number;

        const narrowed = await post(
            "/v1/teams/credential-resources/update",
            custodian.id,
            {
                resourceId: "route-source-admin-provider",
                expectedRevision: providerRevision,
                deliveryPolicy: { preferredAllowedModes: ["brokered"] },
            },
        );
        expect(narrowed.statusCode, narrowed.body).toBe(200);
        expect(narrowed.json()).toEqual({
            resourceId: "route-source-admin-provider",
            revision: providerRevision + 1,
        });
        expect(narrowed.body).not.toContain(team.id);
        expect(narrowed.body).not.toContain('"source":');
        expect(narrowed.body).not.toContain("requestPolicy");

        const audienceNarrowed = await post(
            "/v1/teams/credential-resources/audience/set",
            custodian.id,
            {
                resourceId: "route-source-admin-provider",
                expectedRevision: providerRevision + 1,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: [],
            },
        );
        expect(audienceNarrowed.statusCode, audienceNarrowed.body).toBe(200);
        expect(audienceNarrowed.json()).toEqual({
            resourceId: "route-source-admin-provider",
            revision: providerRevision + 2,
        });
        expect(audienceNarrowed.body).not.toContain(team.id);
        expect(audienceNarrowed.body).not.toContain('"source":');
        expect(audienceNarrowed.body).not.toContain("groupGrants");

        const teamList = await post("/v1/teams/credential-resources/list", custodian.id, { teamId: team.id });
        expect(teamList.statusCode).toBe(404);
        const detail = await post("/v1/teams/credential-resources/get", custodian.id, {
            resourceId: "route-source-admin-provider",
        });
        expect(detail.statusCode).toBe(404);
    });

    it("projects exact persistent broker presence and current Provider Connection readiness", async () => {
        const custodian = await createAccount();
        const manager = await createAccount();
        const team = await db.team.create({ data: { name: "Exact broker readiness" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } });
        const member = await createAccount();
        const memberSeat = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
        const createMachine = async (suffix: string, data: Record<string, unknown> = {}) => await db.machine.create({ data: {
            id: `exact-readiness-${suffix}-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            ...data,
        } });
        const online = await createMachine("online");
        const offline = await createMachine("offline");
        const unsupported = await createMachine("unsupported", {
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [2] } },
        });
        const updateRequired = await createMachine("unversioned", {
            operationProtocolCapabilitiesRevision: null,
        });
        const ephemeral = await createMachine("ephemeral", { kind: "ephemeral_session_runner" });
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: custodian.id, name: storedPlainPrivateLabel("Exact broker Pool"),
            members: { create: [{ machineId: online.id, priorityTier: 0, enabled: true }] },
        } });
        const fingerprint = `connection-security:v1:${"c".repeat(43)}`;
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "pc_exact-readiness-connection" as ProviderConnectionId,
            connectionSecurityFingerprint: fingerprint,
            credentialSlotId: "apiKey",
        };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Exact Provider",
            enabled: true,
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            brokerMachineId: online.id,
            memberGrants: { create: { teamMembershipId: memberSeat.id, deliveryMode: "brokered" } },
        } });
        app.machineDaemonPresence = {
            in: () => ({
                fetchSockets: async () => [online, unsupported, updateRequired, ephemeral].map(machine => ({
                    data: { clientType: "machine-scoped", userId: custodian.id, machineId: machine.id },
                })),
            }),
        };
        const providerConnection = {
            connectionId: source.connectionId,
            contributionKey: "happier.provider.openai/openai",
            displayName: "OpenAI",
            providerName: "OpenAI",
            icon: null,
            role: "default" as const,
            displayNameMode: "automatic" as const,
            sourceStatus: "available" as const,
            probeCapability: "catalog" as const,
            manualModelPolicy: "allowed" as const,
            compatibility: [],
            grants: { accountEnabled: true, enabledMachineIds: [] },
            credential: { required: true, accountBound: true, boundMachineIds: [] },
            teamCredentialSourceOffer: {
                connectionId: source.connectionId,
                connectionSecurityFingerprint: fingerprint,
                credentialSlotId: source.credentialSlotId,
                label: "OpenAI",
            },
            deployment: { kind: "external" as const },
            managedLocalOption: null,
            endpoints: [],
            scope: "account" as const,
            authorized: true,
            authorizationError: null,
            revision: 1,
            runtime: { health: "available" as const, modelCount: 1, checkedAt: 1 },
        };
        let describedConnections: Array<Omit<typeof providerConnection, "contributionKey"> & { contributionKey: string | null }> = [providerConnection];
        let brokerRefusal: "shared_connection_changed" | "shared_connection_off" | "application_unavailable" | "model_unavailable" | "source_unavailable" | null = null;
        app.forwardRpcForUser = vi.fn(async (input: Readonly<{ method: string }>) => {
            if (input.method.endsWith("daemon.providers.connections.describe")) {
                return { ok: true as const, result: {
                    status: "success" as const,
                    connections: describedConnections,
                    available: [],
                    discoveryCandidates: [],
                    localInstallations: [],
                    diagnosticsTruncated: false,
                    diagnostics: [],
                    availableTruncated: false,
                } };
            }
            return { ok: true as const, result: brokerRefusal === null
                ? { status: "eligible" as const }
                : { status: "unavailable" as const, reason: brokerRefusal } };
        });

        const listed = await post("/v1/teams/credential-resources/list", custodian.id, { teamId: team.id });
        expect(listed.statusCode, listed.body).toBe(200);
        const projected = listed.json().resources.find((candidate: { id: string }) => candidate.id === resource.id);
        expect(projected).toMatchObject({
            readiness: { kind: "available" },
            recoveryAction: null,
            sourcePresentation: {
                kind: "provider",
                provider: {
                    identity: { pluginId: "happier.provider.openai", localId: "openai" },
                    definitionRevision: 1,
                },
            },
            brokerPresentation: {
                selectedTarget: { machineId: online.id, availability: "available" },
                eligibleTargets: expect.arrayContaining([
                    { machineId: online.id, availability: "available", displayName: null },
                    { machineId: offline.id, availability: "offline", displayName: null },
                    { machineId: unsupported.id, availability: "update_required", displayName: null },
                    { machineId: updateRequired.id, availability: "update_required", displayName: null },
                ]),
            },
        });
        expect(projected.brokerPresentation.eligibleTargets).toHaveLength(4);
        expect(projected.brokerPresentation.eligibleTargets).not.toContainEqual(expect.objectContaining({ machineId: ephemeral.id }));

        const managerList = await post("/v1/teams/credential-resources/list", manager.id, { teamId: team.id });
        expect(managerList.statusCode, managerList.body).toBe(200);
        expect(managerList.json().resources.find((candidate: { id: string }) => candidate.id === resource.id)).toMatchObject({
            source: null,
            brokerPlacement: null,
            readiness: { kind: "available" },
            recoveryAction: null,
            sourcePresentation: {
                kind: "provider",
                provider: { identity: { pluginId: "happier.provider.openai", localId: "openai" } },
            },
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [],
                selectedPool: null,
                eligiblePools: [],
            },
        });
        expect(managerList.body).not.toContain(online.id);
        expect(managerList.body).not.toContain(source.connectionId);
        expect(managerList.body).not.toContain(source.connectionSecurityFingerprint);

        // A member's page asks the same question for the one share it shows, and is told only the answer.
        const readAs = async (accountId: string, observeSource: boolean) => {
            const response = await post("/v1/teams/credential-resources/entitled/list", accountId,
                { teamId: team.id, resourceId: resource.id, ...(observeSource ? { observeSource } : {}) });
            expect(response.statusCode, response.body).toBe(200);
            for (const ownerFact of [online.id, source.connectionId, source.connectionSecurityFingerprint]) {
                expect(response.body).not.toContain(ownerFact);
            }
            return response.json().resources[0];
        };
        const questions = vi.mocked(app.forwardRpcForUser);
        questions.mockClear();
        expect(await readAs(member.id, false)).toMatchObject({ sourcePresentation: null,
            readiness: { kind: "broker_unavailable", reason: "projection_unavailable" } });
        // Administering the Team is no share: nobody's computer is asked for it.
        expect(await readAs(manager.id, true)).toBeUndefined();
        expect(questions).not.toHaveBeenCalled();
        expect(await readAs(member.id, true)).toMatchObject({
            readiness: { kind: "available" }, recoveryAction: null, sourcePresentation: projected.sourcePresentation });
        expect(questions).toHaveBeenCalledTimes(2);

        const otherCustodianSources = await post("/v1/teams/credential-resources/sources/list", manager.id, { teamId: team.id });
        expect(otherCustodianSources.statusCode, otherCustodianSources.body).toBe(200);
        expect(otherCustodianSources.body).not.toContain(source.connectionId);
        expect(otherCustodianSources.body).not.toContain(source.connectionSecurityFingerprint);

        const listSources = () => post("/v1/teams/credential-resources/sources/list", custodian.id, { teamId: team.id });
        const sources = await listSources();
        expect(sources.statusCode, sources.body).toBe(200);
        expect(TeamCredentialSourceCandidateListOutputV1Schema.parse(sources.json())).toMatchObject({
            supportedKinds: expect.arrayContaining(["provider_connection"]),
            candidates: [{ source, offeredByResourceId: resource.id, directExportSupport: "supported" }],
            brokerPresentation: {
                eligiblePools: [{ poolId: pool.id, availability: "not_verified", reason: "source_eligibility_not_checked", availableMachineCount: null }],
                eligibleTargets: expect.arrayContaining([
                    { machineId: online.id, displayName: null, availability: "available" },
                    { machineId: offline.id, displayName: null, availability: "offline" },
                    { machineId: updateRequired.id, displayName: null, availability: "update_required" },
                ]),
            },
        });

        const got = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
        expect(got.statusCode, got.body).toBe(200);
        expect(got.json()).toMatchObject({
            readiness: { kind: "available" },
            brokerPresentation: { selectedTarget: { machineId: online.id, availability: "available" } },
        });

        const observedPresence = app.machineDaemonPresence;
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => { throw new Error("presence unavailable"); } }) };
        try {
            const unknownSources = await listSources();
            expect(unknownSources.statusCode, unknownSources.body).toBe(200);
            expect(TeamCredentialSourceCandidateListOutputV1Schema.parse(unknownSources.json())).toMatchObject({
                brokerPresentation: {
                    eligibleTargets: expect.arrayContaining([
                        { machineId: online.id, displayName: null, availability: "not_verified", reason: "broker_presence_unknown" },
                        { machineId: offline.id, displayName: null, availability: "not_verified", reason: "broker_presence_unknown" },
                        { machineId: updateRequired.id, displayName: null, availability: "update_required" },
                    ]),
                },
            });
            const unknown = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
            expect(unknown.statusCode, unknown.body).toBe(200);
            expect(unknown.json()).toMatchObject({
                readiness: { kind: "broker_unavailable", reason: "projection_unavailable" },
                brokerPresentation: {
                    selectedTarget: { machineId: online.id, availability: "not_verified", reason: "broker_presence_unknown" },
                    eligiblePools: [{ poolId: pool.id, availability: "not_verified", reason: "broker_presence_unknown", availableMachineCount: null }],
                },
            });
        } finally {
            app.machineDaemonPresence = observedPresence;
        }

        const changed = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            displayName: plainPrivateLabel("Exact Provider updated"),
        });
        expect(changed.statusCode, changed.body).toBe(200);
        // A display-name edit carries no authority: the revision every durable
        // Session binding and signed broker open compares must not move, so a
        // rename never invalidates a colleague's live selection.
        expect(changed.json()).toEqual({ resourceId: resource.id, revision: resource.revision });
        const changedDetail = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
        expect(changedDetail.statusCode, changedDetail.body).toBe(200);
        expect(changedDetail.json()).toMatchObject({
            displayName: { content: { t: "plain", v: "Exact Provider updated" }, recipientEnvelope: null },
            readiness: { kind: "available" },
            brokerPresentation: { selectedTarget: { machineId: online.id, availability: "available" } },
        });

        // Sharing from an online Providers Machine does not itself set Team broker placement.
        // Its current connection can still have no usable model in a broker application.
        brokerRefusal = "source_unavailable";
        const freshId = crypto.randomUUID();
        const fresh = await post("/v1/teams/credential-resources/create", custodian.id, {
            resourceId: freshId,
            teamId: team.id,
            displayName: plainPrivateLabel("Main gateway"),
            source,
            deliveryPolicy: { preferredAllowedModes: ["brokered"] },
            sessionUsePolicy: "personal_allowed",
            brokerPlacement: null,
            requestPolicy: null,
            allMembersAllowedRoutes: null,
            groupGrants: [],
            memberGrants: [],
            usageLimits: [],
        });
        expect(fresh.statusCode, fresh.body).toBe(200);
        const freshProjection = {
            source,
            sourcePresentation: projected.sourcePresentation,
            brokerPlacement: null,
            readiness: { kind: "broker_unavailable" },
            recoveryAction: "select_broker",
            brokerPresentation: {
                eligibleTargets: expect.arrayContaining([{ machineId: online.id, availability: "available", displayName: null }]),
            },
        };
        expect(fresh.json()).toMatchObject(freshProjection);
        const freshEdit = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: freshId });
        expect(freshEdit.statusCode, freshEdit.body).toBe(200);
        expect(freshEdit.json()).toMatchObject(freshProjection);

        for (const reason of ["application_unavailable", "model_unavailable"] as const) {
            brokerRefusal = reason;
            for (const viewer of [custodian, manager]) {
                const unavailable = await post("/v1/teams/credential-resources/get", viewer.id, { resourceId: resource.id });
                expect(unavailable.statusCode, unavailable.body).toBe(200);
                const summary = TeamCredentialResourceSummaryV1Schema.parse(unavailable.json());
                expect(summary.readiness).toEqual({ kind: "broker_unavailable", reason });
                if (viewer.id === manager.id) {
                    expect(unavailable.body).not.toContain(online.id);
                    expect(unavailable.body).not.toContain(source.connectionId);
                }
            }
        }
        brokerRefusal = null;

        // A provider the person set up by hand names no catalog provider. Its share still works, so it says so.
        describedConnections = [{ ...providerConnection, contributionKey: null, displayName: "My gateway", providerName: "My gateway" }];
        for (const viewer of [custodian, manager]) {
            const custom = await post("/v1/teams/credential-resources/get", viewer.id, { resourceId: resource.id });
            expect(custom.statusCode, custom.body).toBe(200);
            expect(custom.json()).toMatchObject({
                readiness: { kind: "available" }, recoveryAction: null,
                sourcePresentation: { kind: "provider", provider: null },
            });
        }

        // A computer that stops withdraws what it offers. It is off then, not out of date.
        const connectedPresence = app.machineDaemonPresence;
        const setOffered = (protocolVersions: number[]) => db.machine.update({ where: { id: online.id },
            data: { operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions } } } });
        await setOffered([]);
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [] }) };
        try {
            for (const viewer of [custodian, manager]) {
                const off = await post("/v1/teams/credential-resources/get", viewer.id, { resourceId: resource.id });
                expect(off.statusCode, off.body).toBe(200);
                expect(off.json()).toMatchObject({
                    readiness: { kind: "broker_unavailable" }, recoveryAction: "retry",
                    ...(viewer.id === custodian.id ? { brokerPresentation: { selectedTarget: { machineId: online.id, availability: "offline" } } } : {}),
                });
            }
            expect(await readAs(member.id, true)).toMatchObject({ readiness: { kind: "broker_unavailable" },
                recoveryAction: "source_owner_action", sourcePresentation: null });
            const offerable = async () => (await listSources()).json().brokerPresentation.eligibleTargets
                .find((target: { machineId: string }) => target.machineId === online.id)?.availability;
            expect(await offerable()).toBe("offline");
            app.machineDaemonPresence = connectedPresence;
            expect(await offerable()).toBe("update_required");
            const outdated = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
            expect(outdated.json()).toMatchObject({ readiness: { kind: "update_required" }, recoveryAction: "update_required" });
        } finally {
            app.machineDaemonPresence = connectedPresence;
            await setOffered([1]);
        }

        for (const driftedConnections of [
            [{ ...providerConnection, teamCredentialSourceOffer: {
                ...providerConnection.teamCredentialSourceOffer,
                connectionSecurityFingerprint: `connection-security:v1:${"d".repeat(43)}`,
            } }],
            [{ ...providerConnection, teamCredentialSourceOffer: {
                ...providerConnection.teamCredentialSourceOffer,
                credentialSlotId: "otherSlot",
            } }],
            [],
        ]) {
            describedConnections = driftedConnections;
            const drifted = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
            expect(drifted.statusCode, drifted.body).toBe(200);
            expect(drifted.json()).toMatchObject({
                readiness: { kind: "source_unavailable" },
                recoveryAction: "source_owner_action",
                sourcePresentation: null,
            });
        }
        // The sharer's computer says the connection was changed after it was shared.
        brokerRefusal = "shared_connection_changed";
        describedConnections = [{ ...providerConnection, teamCredentialSourceOffer: { ...providerConnection.teamCredentialSourceOffer,
            connectionSecurityFingerprint: `connection-security:v1:${"d".repeat(43)}` } }];
        for (const viewer of [custodian, manager]) {
            const changed = await post("/v1/teams/credential-resources/get", viewer.id, { resourceId: resource.id });
            expect(changed.json()).toMatchObject({ readiness: { kind: "source_unavailable", reason: "shared_connection_changed" },
                recoveryAction: "source_owner_action" });
        }
        expect(await readAs(member.id, true)).toMatchObject({ recoveryAction: "source_owner_action",
            readiness: { kind: "source_unavailable", reason: "shared_connection_changed" } });
        // Chosen again, but turned off: the version matches, and its owner's computer says why it can't be used.
        brokerRefusal = "shared_connection_off";
        describedConnections = [providerConnection];
        for (const viewer of [custodian, manager]) {
            const off = await post("/v1/teams/credential-resources/get", viewer.id, { resourceId: resource.id });
            expect(off.json()).toMatchObject({ readiness: { kind: "source_unavailable", reason: "shared_connection_off" },
                recoveryAction: "source_owner_action" });
        }
        expect(await readAs(member.id, true)).toMatchObject({ recoveryAction: "source_owner_action",
            readiness: { kind: "source_unavailable", reason: "shared_connection_off" } });
        brokerRefusal = null;
        describedConnections = [];
        const managerRecovery = await post("/v1/teams/credential-resources/get", manager.id, { resourceId: resource.id });
        expect(managerRecovery.statusCode, managerRecovery.body).toBe(200);
        expect(managerRecovery.json()).toMatchObject({
            source: null,
            brokerPlacement: null,
            readiness: { kind: "source_unavailable" },
            recoveryAction: "source_owner_action",
            sourcePresentation: null,
        });
        expect(managerRecovery.body).not.toContain(online.id);
        expect(managerRecovery.body).not.toContain(source.connectionId);
        expect(managerRecovery.body).not.toContain(source.connectionSecurityFingerprint);
        describedConnections = [providerConnection];

        const movedOffline = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            brokerPlacement: { kind: "machine", machineId: offline.id },
        });
        expect(movedOffline.statusCode, movedOffline.body).toBe(200);
        // Moving the broker location IS an authority change, so this one advances.
        expect(movedOffline.json()).toEqual({ resourceId: resource.id, revision: resource.revision + 1 });
        const movedOfflineDetail = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id });
        expect(movedOfflineDetail.statusCode, movedOfflineDetail.body).toBe(200);
        expect(movedOfflineDetail.json()).toMatchObject({
            readiness: { kind: "broker_unavailable" },
            recoveryAction: "retry",
            brokerPresentation: { selectedTarget: { machineId: offline.id, availability: "offline" } },
        });
        const unsupportedSave = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision + 1,
            brokerPlacement: { kind: "machine", machineId: unsupported.id },
        });
        expect(unsupportedSave.statusCode, unsupportedSave.body).toBe(400);
        expect(unsupportedSave.json()).toEqual({ error: "update_required" });
        const ephemeralSave = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision + 1,
            brokerPlacement: { kind: "machine", machineId: ephemeral.id },
        });
        expect(ephemeralSave.statusCode, ephemeralSave.body).toBe(400);
        expect(ephemeralSave.json()).toEqual({ error: "broker_unavailable" });
    });

    it("atomically switches broker placement between an exact Machine and an owned Machine Pool", async () => {
        const custodian = await createAccount();
        const team = await db.team.create({ data: { name: "Pool placement" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "admin" } });
        const machine = await db.machine.create({ data: {
            id: `pool-placement-machine-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const pool = await db.machinePool.create({ data: {
            id: `pool-placement-${custodian.id}`,
            accountId: custodian.id,
            name: "Broker pool",
            members: { create: { machineId: machine.id, priorityTier: 0, enabled: true } },
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            id: `pool-placement-resource-${custodian.id}`,
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Pool source",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({
                v: 1, kind: "provider_connection", connectionId: "connection-1",
                connectionSecurityFingerprint: "connection-security:v1:test", credentialSlotId: "api-key",
            }),
            brokerMachineId: machine.id,
        } });

        const toPool = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            brokerPlacement: { kind: "machine_pool", poolId: pool.id },
        });
        expect(toPool.statusCode, toPool.body).toBe(200);
        expect(toPool.json()).toEqual({ resourceId: resource.id, revision: resource.revision + 1 });
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id }, select: {
            brokerMachineId: true, brokerPoolId: true,
        } })).resolves.toEqual({ brokerMachineId: null, brokerPoolId: pool.id });

        const toMachine = await post("/v1/teams/credential-resources/update", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision + 1,
            brokerPlacement: { kind: "machine", machineId: machine.id },
        });
        expect(toMachine.statusCode, toMachine.body).toBe(200);
        await expect(db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id }, select: {
            brokerMachineId: true, brokerPoolId: true,
        } })).resolves.toEqual({ brokerMachineId: machine.id, brokerPoolId: null });
    });

    it("projects current direct-only provider models without treating broker placement as universal", async () => {
        const custodian = await createAccount();
        const recipient = await createAccount();
        const team = await db.team.create({ data: { name: "Direct-only catalog" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const recipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "member" },
        });
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses",
            protocol: "openai-responses",
        } as const;
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "direct-only-connection" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"a".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        const sourceMember = {
            kind: "provider_credential_slot" as const,
            connectionId: source.connectionId,
            credentialSlotId: source.credentialSlotId,
        };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = "direct-source-v1";
        const directResource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Direct provider",
            requestPolicyJson: JSON.stringify({ allowedModelIds: null, allowedProtocolKinds: null, reasoningEffort: { allowedValues: ["low", "high"], defaultValue: "low" } }),
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: sourceVersion }),
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: "direct" } },
        } });
        const deliverDirectMaterial = (resource: { id: string; teamId: string | null; revision: number }) =>
            db.teamCredentialRecipientMaterial.create({ data: {
                resourceId: resource.id,
                recipientAccountId: recipient.id,
                sourceMemberKey,
                sourceVersion,
                recipientMode: "plain",
                recipientContentPublicKeyFingerprint: null,
                storedMaterial: Buffer.from(JSON.stringify(createTeamCredentialDirectMaterialStoredV1({
                    recipientMode: "plain",
                    payload: {
                        v: 1,
                        domain: "happier.team-credential-direct-material",
                        homeServerIdentityId: "home",
                        teamId: resource.teamId,
                        resourceId: resource.id,
                        resourceRevision: resource.revision,
                        recipientAccountId: recipient.id,
                        sourceMember,
                        sourceVersion,
                        material: {
                            kind: "provider_api_key",
                            value: "direct-secret",
                            runtimeBinding: {
                                provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                                endpoints: [{
                                    endpointTemplateId: "responses",
                                    normalizedUrl: "https://api.example.test/v1",
                                    protocol: "openai-responses",
                                    publicHeaders: {},
                                    credentialTransport: {
                                        id: "api-key",
                                        protocols: ["openai-responses"],
                                        uses: ["runtime"],
                                        destination: { kind: "httpHeader", name: "Authorization", format: "bearer" },
                                    },
                                }],
                            },
                        },
                    },
                }))),
            } });
        await deliverDirectMaterial(directResource);
        const broker = await db.machine.create({ data: {
            id: `combined-broker-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const combinedResource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Combined provider",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: sourceVersion }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: "both" } },
        } });
        await db.teamCredentialRecipientMaterial.create({ data: {
            resourceId: combinedResource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            storedMaterial: Buffer.from(JSON.stringify(createTeamCredentialDirectMaterialStoredV1({
                recipientMode: "plain",
                payload: {
                    v: 1,
                    domain: "happier.team-credential-direct-material",
                    homeServerIdentityId: "home",
                    teamId: team.id,
                    resourceId: combinedResource.id,
                    resourceRevision: combinedResource.revision,
                    recipientAccountId: recipient.id,
                    sourceMember,
                    sourceVersion,
                    material: {
                        kind: "provider_api_key",
                        value: "combined-secret",
                        runtimeBinding: {
                            provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                            endpoints: [{
                                endpointTemplateId: "responses",
                                normalizedUrl: "https://api.example.test/v1",
                                protocol: "openai-responses",
                                publicHeaders: {},
                                credentialTransport: {
                                    id: "api-key",
                                    protocols: ["openai-responses"],
                                    uses: ["runtime"],
                                    destination: { kind: "httpHeader", name: "Authorization", format: "bearer" },
                                },
                            }],
                        },
                    },
                },
            }))),
        } });
        const brokerlessResource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Broken broker-only provider",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ ...source, connectionId: "broker-only-connection" }),
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: "brokered" } },
        } });

        const sourceProjectionMachineId = `source-projection-${custodian.id}`;
        const rpc = vi.fn(async (_input: Parameters<typeof app.forwardRpcForUser>[0]) => ({
            ok: true as const,
            result: {
                status: "success" as const,
                agentTargetKey: application.agentTargetKey,
                groups: [{
                    connectionId: source.connectionId,
                    providerName: "OpenAI",
                    connectionName: "Work",
                    connectionRole: "named" as const,
                    connectionDisplayNameMode: "custom" as const,
                    connectionRevision: 1,
                    sourceAuthority: {
                        provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                        connectionSecurityFingerprint: source.connectionSecurityFingerprint,
                    },
                    sourceRevision: sourceVersion,
                    modelLoadAction: "available" as const,
                    modelLoadPreflightPolicy: null,
                    authorization: { authorized: true as const },
                    manualModelPolicy: "allowed" as const,
                    supportsFreeformModelIds: false,
                    suppressedConnectedServiceIds: [],
                    rows: [{
                        ref: {
                            agentTargetKey: application.agentTargetKey,
                            providerConnectionId: source.connectionId,
                            modelId: "gpt-5",
                        },
                        descriptor: { id: "gpt-5", name: "GPT-5", capabilities: { reasoningControls: "supported" as const }, modelOptions: [{
                            id: "reasoning_effort", name: "Thinking", type: "select" as const, currentValue: "medium",
                            options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }],
                        }] },
                        application,
                        directMaterialization: {
                            endpoint: {
                                endpointTemplateId: "responses",
                                normalizedUrl: "https://api.example.test/v1",
                                protocol: "openai-responses" as const,
                                publicHeaders: {},
                            },
                            credentialTransport: {
                                id: "api-key",
                                protocols: ["openai-responses" as const],
                                uses: ["runtime" as const],
                                destination: { kind: "httpHeader" as const, name: "Authorization", format: "bearer" as const },
                            },
                        },
                        sources: { manual: false, static: true, probe: false },
                        confidence: "verified_static" as const,
                        compatibility: {
                            result: {
                                status: "verified" as const,
                                selectedProtocol: "openai-responses" as const,
                                evidence: { sourceUrls: ["https://docs.example.test/openai"], verifiedAt: "2026-09-11" },
                            },
                            compatibilityFingerprint: "compatibility:v1:current",
                            confirmed: false,
                        },
                        endpointHealth: "not_checked" as const,
                        catalog: { stale: false },
                        loadState: "unknown" as const,
                        visibility: "visible" as const,
                    }],
                }],
            },
        }));
        app.forwardRpcForUser = rpc;
        app.machineDaemonPresence = {
            in: (room: string) => ({
                fetchSockets: async () => room === getUserMachinesSocketRoom(custodian.id)
                    ? [{ data: { clientType: "machine-scoped", userId: custodian.id, machineId: sourceProjectionMachineId } }]
                    : [],
            }),
        };

        const exactDirect = await post("/v1/teams/credential-resources/entitled/list", recipient.id, {
            teamId: team.id, resourceId: directResource.id,
        });
        expect(exactDirect.statusCode, exactDirect.body).toBe(200);
        expect(exactDirect.json().resources).toMatchObject([{
            id: directResource.id,
            readiness: { kind: "available" },
            recoveryAction: null,
            mayBroker: false,
            mayReceiveDirect: true,
            directMaterialState: "current",
        }]);
        expect(rpc).not.toHaveBeenCalled();

        const response = await post("/v1/teams/credential-resources/entitled/list", recipient.id, {
            teamId: team.id,
            application,
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().resources.find((resource: { id: string }) => resource.id === directResource.id)).toMatchObject({
            readiness: { kind: "available" },
            mayBroker: false,
            mayReceiveDirect: true,
            directMaterialState: "current",
            providerModels: [{
                selection: { kind: "team_credential_provider_model", modelId: "gpt-5", deliveryMode: "direct" },
                availability: "available",
                descriptor: { modelOptions: [{ id: "reasoning_effort", currentValue: "low",
                    options: [{ value: "low" }, { value: "high" }] }] },
                direct: { sourceMemberKey, sourceVersion },
            }],
        });
        expect(response.json().resources.find((resource: { id: string }) => resource.id === brokerlessResource.id)).toMatchObject({
            // Its source is there; no computer has been chosen to serve it.
            readiness: { kind: "broker_unavailable" },
            recoveryAction: "source_owner_action",
            mayBroker: true,
            providerModels: [],
        });
        expect(response.json().resources.find((resource: { id: string }) => resource.id === combinedResource.id)).toMatchObject({
            readiness: { kind: "available" },
            mayBroker: true,
            mayReceiveDirect: true,
            providerModels: expect.arrayContaining([
                expect.objectContaining({
                    selection: expect.objectContaining({ deliveryMode: "direct", modelId: "gpt-5" }),
                    availability: "available",
                    direct: { sourceMemberKey, sourceVersion },
                }),
            ]),
        });
        expect(response.json().resources.find((resource: { id: string }) => resource.id === combinedResource.id).providerModels)
            .toHaveLength(1);
        // The source daemon needs these fields to prepare recipient-private
        // material, but the recipient catalog is only a selection surface.
        expect(response.body).not.toContain('"normalizedUrl"');
        expect(response.body).not.toContain('"publicHeaders"');
        expect(response.body).not.toContain('"credentialTransport"');
        expect(response.body).not.toContain("https://api.example.test/v1");
        expect(response.body).not.toContain("Authorization");
        expect(rpc.mock.calls.filter(([input]) => (
            typeof input === "object"
            && input !== null
            && "method" in input
            && input.method === `${sourceProjectionMachineId}:daemon.providers.model.projection`
        // The two rows share the exact source/application/material request, so
        // page projection asks the source daemon once and reuses that result.
        ))).toHaveLength(1);
        expect(rpc.mock.calls.filter(([input]) => (
            typeof input === "object"
            && input !== null
            && "method" in input
            && input.method === `${broker.id}:daemon.providers.model.projection`
        ))).toHaveLength(0);
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
            userId: custodian.id,
            method: `${sourceProjectionMachineId}:daemon.providers.model.projection`,
            params: expect.objectContaining({
                machineId: sourceProjectionMachineId,
                includeDirectMaterialization: true,
            }),
        }));

        await db.teamCredentialResource.update({ where: { id: directResource.id }, data: {
            requestPolicyJson: JSON.stringify({ allowedModelIds: ['absent-model'], allowedProtocolKinds: null, reasoningEffort: null }),
        } });
        const directModelRead = { teamId: team.id, resourceId: directResource.id, application };
        const absentDirect = await post('/v1/teams/credential-resources/entitled/list', recipient.id,
            { ...directModelRead, brokerModelId: 'absent-model' });
        expect(absentDirect.statusCode, absentDirect.body).toBe(200);
        expect(absentDirect.json().resources).toMatchObject([{ id: directResource.id, providerModels: [] }]);
        const refusedDirect = await post('/v1/teams/credential-resources/entitled/list', recipient.id,
            { ...directModelRead, brokerModelId: 'gpt-5' });
        expect.soft(refusedDirect.statusCode, refusedDirect.body).toBe(403);
        expect.soft(refusedDirect.json()).toEqual({ error: 'model_not_allowed' });
        const refusedDirectDiscovery = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
            teamIds: [team.id], resourceIds: [directResource.id], applications: [application],
            brokerModel: { resourceId: directResource.id, modelId: 'gpt-5' },
        });
        expect.soft(refusedDirectDiscovery.statusCode, refusedDirectDiscovery.body).toBe(403);
        expect.soft(refusedDirectDiscovery.json()).toEqual({ error: 'model_not_allowed' });

        const batchDirect = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
            teamIds: [team.id], resourceIds: [directResource.id, combinedResource.id], applications: [application],
            brokerModel: { resourceId: directResource.id, modelId: 'gpt-5' },
        });
        expect(batchDirect.statusCode, batchDirect.body).toBe(200);
        expect(batchDirect.json()).toMatchObject({
            resources: expect.arrayContaining([expect.objectContaining({ id: combinedResource.id })]),
            failures: [{ teamId: team.id, error: 'model_not_allowed' }],
        });

        const personalResource = await db.teamCredentialResource.create({ data: {
            teamId: null,
            custodianAccountId: custodian.id,
            displayName: "Personal Direct provider",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: sourceVersion }),
            accountGrants: { create: { accountId: recipient.id, deliveryMode: "direct" } },
        } });
        await deliverDirectMaterial(personalResource);
        const personalBatch = {
            teamIds: [team.id], includeAccountShares: true,
            resourceIds: [personalResource.id, combinedResource.id], applications: [application],
            brokerModel: { resourceId: personalResource.id, modelId: 'gpt-5' },
        };
        const beforeDenial = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, personalBatch);
        expect(beforeDenial.statusCode, beforeDenial.body).toBe(200);
        const availableModel = (resourceId: string) => expect.objectContaining({
            id: resourceId,
            providerModels: expect.arrayContaining([expect.objectContaining({
                selection: expect.objectContaining({ modelId: 'gpt-5', deliveryMode: 'direct' }),
                availability: 'available',
            })]),
        });
        expect(TeamCredentialResourceDiscoveryPageV1Schema.parse(beforeDenial.json()).applicationPages?.[0]?.resources)
            .toContainEqual(availableModel(personalResource.id));
        await db.teamCredentialResource.update({ where: { id: personalResource.id }, data: {
            requestPolicyJson: JSON.stringify({ allowedModelIds: ['absent-model'], allowedProtocolKinds: null, reasoningEffort: null }),
        } });
        const afterDenial = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, personalBatch);
        expect(afterDenial.statusCode, afterDenial.body).toBe(200);
        const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(afterDenial.json());
        expect(page.failures).toEqual([{ teamId: null, resourceId: personalResource.id, error: 'model_not_allowed' }]);
        expect(page.applicationPages?.[0]?.resources).toContainEqual(availableModel(combinedResource.id));

        for (const [result, reason] of [
            [{ status: "success", agentTargetKey: application.agentTargetKey, groups: [] }, "catalog_empty"],
            [{}, "response_invalid"],
            [{ status: "error", error: { v: 1, code: "provider_endpoint_unavailable", retryable: true, action: "retry" } }, "projection_unavailable"],
            [{ status: "error", error: { v: 1, code: "connected_service_credential_reconnect_required", retryable: false, action: "review_connection" } }, "connected_service_credential_reconnect_required"],
            [{ status: "error", error: { v: 1, code: "provider_connection_changed", retryable: true, action: "review_connection" } }, "shared_connection_changed"],
            [{ status: "error", error: { v: 1, code: "provider_connection_disabled", retryable: false, action: "enable_connection" } }, "shared_connection_off"],
        ] as const) {
            app.forwardRpcForUser = vi.fn(async () => ({ ok: true as const, result }));
            const failed = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id, application });
            expect(failed.statusCode, failed.body).toBe(200);
            expect(failed.json().resources.find((resource: { id: string }) => resource.id === combinedResource.id)).toMatchObject({
                readiness: { kind: reason === "connected_service_credential_reconnect_required" || reason.startsWith("shared_connection_") ? "source_unavailable" : "broker_unavailable", reason },
                mayBroker: true,
                mayReceiveDirect: true,
                providerModels: [],
            });
            expect(failed.body).not.toContain(source.connectionId);
            expect(failed.body).not.toContain(broker.id);
        }
        app.forwardRpcForUser = vi.fn(async () => ({ ok: false as const, error: "machine_offline" }));
        const offline = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id, application });
        expect(offline.statusCode, offline.body).toBe(200);
        expect(offline.json().resources.find((resource: { id: string }) => resource.id === combinedResource.id)).toMatchObject({
            readiness: { kind: "broker_unavailable", reason: "projection_unavailable" },
            recoveryAction: "retry",
        });
        // Without an application the key this person holds still works, whatever the owner's computer leaves open.
        const direct = await post("/v1/teams/credential-resources/entitled/list", recipient.id,
            { teamId: team.id, resourceId: combinedResource.id, observeSource: true });
        expect(direct.json().resources).toMatchObject([{ id: combinedResource.id, directMaterialState: "current", readiness: { kind: "available" } }]);
        const presence = app.machineDaemonPresence;
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [] }) };
        const directWhileOff = await post("/v1/teams/credential-resources/entitled/list", recipient.id,
            { teamId: team.id, resourceId: combinedResource.id, observeSource: true });
        expect(directWhileOff.json().resources).toMatchObject([{ id: combinedResource.id, readiness: { kind: "available" },
            sourcePresentation: { kind: "provider", provider: null } }]);
        app.machineDaemonPresence = presence;
        app.forwardRpcForUser = vi.fn(async () => { throw new Error("private source details"); });
        const rejected = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id, application });
        expect(rejected.statusCode, rejected.body).toBe(200);
        expect(rejected.json().resources.find((resource: { id: string }) => resource.id === combinedResource.id)).toMatchObject({
            readiness: { kind: "broker_unavailable", reason: "projection_unavailable" },
            mayBroker: true,
        });
        expect(rejected.body).not.toContain("private source details");

        const exactBrokerModel = {
            teamId: team.id, resourceId: combinedResource.id, application, brokerModelId: 'gpt-5',
        };
        await db.teamCredentialResource.update({ where: { id: combinedResource.id }, data: {
            revision: { increment: 1 },
            requestPolicyJson: JSON.stringify({ allowedModelIds: ['another-model'], allowedProtocolKinds: null, reasoningEffort: null }),
        } });
        const refused = await post('/v1/teams/credential-resources/entitled/list', recipient.id, exactBrokerModel);
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toEqual({ error: 'model_not_allowed' });
        const discover = (resourceIds: readonly string[]) => post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
            teamIds: [team.id], resourceIds, applications: [application],
            brokerModel: { resourceId: combinedResource.id, modelId: 'gpt-5' },
        });
        const exactDiscovery = await discover([combinedResource.id]);
        expect(exactDiscovery.statusCode, exactDiscovery.body).toBe(403);
        expect(exactDiscovery.json()).toEqual({ error: 'model_not_allowed' });
        // In a list of several accounts the others stay.
        const listed = await discover([combinedResource.id, directResource.id]);
        expect(listed.statusCode, listed.body).toBe(200);
        expect(listed.json().resources.map((resource: { id: string }) => resource.id)).toContain(directResource.id);
        await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: combinedResource.id } });
        const withdrawn = await post('/v1/teams/credential-resources/entitled/list', recipient.id, exactBrokerModel);
        expect(withdrawn.json()).not.toEqual({ error: 'model_not_allowed' });
    });

    it("does not read source-custodian presence before resource Test authorization", async () => {
        const custodian = await createAccount();
        const outsider = await createAccount();
        const team = await db.team.create({ data: { name: "Private resource Test" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const broker = await db.machine.create({ data: {
            id: `private-resource-test-broker-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Private Provider",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "provider_connection",
                connectionId: "private-resource-test",
                connectionSecurityFingerprint: `connection-security:v1:${"p".repeat(43)}`,
                credentialSlotId: "apiKey",
            }),
            brokerMachineId: broker.id,
        } });
        const fetchSockets = vi.fn(async () => []);
        const readPresenceRoom = vi.fn(() => ({ fetchSockets }));
        app.machineDaemonPresence = { in: readPresenceRoom };

        const missing = await post("/v1/teams/credential-resources/test", outsider.id, {
            teamId: team.id,
            resourceId: `missing-${resource.id}`,
        });
        const privateResource = await post("/v1/teams/credential-resources/test", outsider.id, {
            teamId: team.id,
            resourceId: resource.id,
        });

        expect({ status: privateResource.statusCode, body: privateResource.json() }).toEqual({
            status: missing.statusCode,
            body: missing.json(),
        });
        expect(privateResource.json()).toEqual({ error: "not_found_or_not_visible" });
        expect(readPresenceRoom).not.toHaveBeenCalled();
        expect(fetchSockets).not.toHaveBeenCalled();
    });

    it("rejects resource Test source, placement, and revision changes observed while resolving presence", async () => {
        const custodian = await createAccount();
        const team = await db.team.create({ data: { name: "Resource Test currentness" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const [brokerA, brokerB] = await Promise.all(["a", "b"].map(async suffix => await db.machine.create({ data: {
            id: `resource-test-currentness-${suffix}-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: suffix.repeat(64) },
            },
            operationProtocolCapabilitiesRevision: 1,
        } })));
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "resource-test-currentness" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"c".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses",
            protocol: "openai-responses",
        } as const;
        app.forwardRpcForUser = vi.fn(async (input: Readonly<{ params: unknown }>) => ({
            ok: true as const,
            result: {
                status: "success" as const,
                application,
                request: {
                    v: 1 as const,
                    kind: "resource_test" as const,
                    requestId: "resource-test-currentness",
                    teamId: team.id,
                    resourceId: (input.params as { resourceId: string }).resourceId,
                    route: "responses" as const,
                    method: "POST" as const,
                    pathAndQuery: "/v1/responses",
                    bodyBase64: "e30=",
                },
            },
        }));
        const dispatch = vi.fn(async () => ({
            ok: true as const,
            statusCode: 200,
            headers: {},
            body: (async function* () { yield new Uint8Array(); })(),
        }));
        app.forwardTeamCredentialBrokerResourceTest = dispatch;

        for (const [name, mutation] of [
            ["source", { sourceBindingJson: JSON.stringify({ ...source, credentialSlotId: "replacement" }) }],
            ["placement", { brokerMachineId: brokerB.id }],
            ["revision", { revision: { increment: 1 } }],
        ] as const) {
            const resource = await db.teamCredentialResource.create({ data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: `Resource Test ${name}`,
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify(source),
                brokerMachineId: brokerA.id,
            } });
            let mutated = false;
            app.machineDaemonPresence = {
                in: () => ({
                    fetchSockets: async () => {
                        if (!mutated) {
                            mutated = true;
                            await db.teamCredentialResource.update({ where: { id: resource.id }, data: mutation });
                        }
                        return [brokerA, brokerB].map(machine => ({
                            data: { clientType: "machine-scoped", userId: custodian.id, machineId: machine.id },
                        }));
                    },
                }),
            };

            const response = await post("/v1/teams/credential-resources/test", custodian.id, {
                teamId: team.id,
                resourceId: resource.id,
            });

            expect({ name, status: response.statusCode, body: response.json() }).toEqual({
                name,
                status: 409,
                body: { error: "resource_changed" },
            });
        }
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("uses current-only Pool projections for one roster-free model row and canonically pins resource Test", async () => {
        const custodian = await createAccount();
        const recipient = await createAccount();
        const manager = await createAccount();
        const team = await db.team.create({ data: { name: "Pool model catalog and Test" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } });
        const recipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "member" },
        });
        const [machineA, machineB] = await Promise.all(["a", "b"].map(async suffix => await db.machine.create({ data: {
            id: `pool-catalog-${suffix}-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } })));
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(),
            accountId: custodian.id,
            name: "Catalog Pool",
            members: { create: [
                { machineId: machineA.id, priorityTier: 0, enabled: true },
                { machineId: machineB.id, priorityTier: 1, enabled: true },
            ] },
        } });
        const unavailablePool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(),
            accountId: custodian.id,
            name: "Unavailable Pool",
            members: { create: { machineId: machineA.id, priorityTier: 0, enabled: true } },
        } });
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses",
            protocol: "openai-responses",
        } as const;
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "pool-catalog-connection" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"b".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        const requestPolicy = { allowedModelIds: ["gpt-5"], allowedProtocolKinds: null, reasoningEffort: null };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Pool provider",
            enabled: true,
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            requestPolicyJson: JSON.stringify(requestPolicy),
            brokerPoolId: pool.id,
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: "brokered" } },
        } });
        const daemonOwners = new Map([machineA, machineB].map(machine => [machine.id, custodian.id]));
        const presenceRequests: string[][] = [];
        let transportedIdentities = 0;
        app.machineDaemonPresence = {
            in: (room: string | string[]) => ({ fetchSockets: async () => {
                const rooms = typeof room === 'string' ? [room] : room;
                presenceRequests.push(rooms);
                const sockets = [...daemonOwners].flatMap(([machineId, accountId]) =>
                    rooms.includes(getUserMachinesSocketRoom(accountId)) || rooms.includes(getMachineSocketRoom(accountId, machineId))
                        ? [{ data: { clientType: 'machine-scoped', userId: accountId, machineId } }] : []);
                transportedIdentities += sockets.length;
                return sockets;
            } }),
        };
        const projectionMachineIds = new Set([machineA.id, machineB.id]);
        const eligibilityOverrides = new Map<string, unknown>();
        const forwardRpcForUser = vi.fn(async (input: Readonly<{ method: string; params: unknown }>) => {
            const machineId = input.method.split(":", 1)[0]!;
            if (!projectionMachineIds.has(machineId)) return { ok: false as const, error: 'machine_offline' };
            if (input.method.endsWith("daemon.providers.teamCredentialResourceTest.candidate")) {
                return { ok: true as const, result: {
                    status: "success" as const,
                    application,
                    ...(machineId === machineA.id ? { policyDenied: true as const } : {}),
                    request: {
                        v: 1 as const,
                        kind: "resource_test" as const,
                        requestId: "pool-resource-test",
                        teamId: team.id,
                        resourceId: resource.id,
                        route: "responses" as const,
                        method: "POST" as const,
                        pathAndQuery: "/v1/responses",
                        bodyBase64: "e30=",
                    },
                } };
            }
            if (input.method.endsWith("daemon.providers.teamCredentialBroker.eligibility")) {
                if (eligibilityOverrides.has(machineId)) {
                    return { ok: true as const, result: eligibilityOverrides.get(machineId) };
                }
                return machineId === machineB.id
                    ? { ok: true as const, result: { status: "eligible" as const } }
                    : { ok: true as const, result: { status: "unavailable" as const, reason: "model_unavailable" as const } };
            }
            return { ok: true as const, result: {
                status: "success" as const,
                agentTargetKey: application.agentTargetKey,
                groups: [{
                    connectionId: source.connectionId,
                    providerName: "OpenAI",
                    connectionName: "Pool",
                    connectionRole: "named" as const,
                    connectionDisplayNameMode: "custom" as const,
                    connectionRevision: 1,
                    sourceAuthority: {
                        provider: { identity: application.implementationIdentity, definitionRevision: 1 as const },
                        connectionSecurityFingerprint: source.connectionSecurityFingerprint,
                    },
                    sourceRevision: machineId === machineA.id ? "pool-source-revision-a" : "pool-source-revision-b",
                    modelLoadAction: "available" as const,
                    modelLoadPreflightPolicy: null,
                    authorization: { authorized: true as const },
                    manualModelPolicy: "allowed" as const,
                    supportsFreeformModelIds: false,
                    suppressedConnectedServiceIds: [],
                    rows: [{
                        ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: source.connectionId, modelId: "gpt-5" },
                        descriptor: { id: "gpt-5", name: machineId === machineA.id ? "GPT-5 A" : "GPT-5 B" },
                        application,
                        sources: { manual: false, static: true, probe: false },
                        confidence: "verified_static" as const,
                        compatibility: {
                            result: {
                                status: "verified" as const,
                                selectedProtocol: "openai-responses" as const,
                                evidence: { sourceUrls: ["https://docs.example.test/openai"], verifiedAt: "2026-09-11" },
                            },
                            compatibilityFingerprint: "compatibility:v1:pool-current",
                            confirmed: false,
                        },
                        endpointHealth: "not_checked" as const,
                        catalog: { stale: false },
                        loadState: "unknown" as const,
                        visibility: "visible" as const,
                    }],
                }],
            } };
        });
        app.forwardRpcForUser = forwardRpcForUser;
        const dispatch = vi.fn(async () => ({
            ok: true as const,
            statusCode: 200,
            headers: {},
            body: (async function* () { yield new Uint8Array(); })(),
        }));
        app.forwardTeamCredentialBrokerResourceTest = dispatch;

        const ownerResources = await post("/v1/teams/credential-resources/list", custodian.id, { teamId: team.id });
        expect(ownerResources.statusCode, ownerResources.body).toBe(200);
        expect(ownerResources.json().resources.find((candidate: { id: string }) => candidate.id === resource.id)).toMatchObject({
            brokerPlacement: { kind: "machine_pool", poolId: pool.id },
            brokerPresentation: {
                selectedPool: {
                    poolId: pool.id,
                    availability: "available",
                    availableMachineCount: 1,
                },
                eligiblePools: expect.arrayContaining([{
                    poolId: pool.id,
                    displayName: { kind: "available", label: expect.objectContaining({ content: { t: "plain", v: "Catalog Pool" } }) },
                    availability: "available",
                    availableMachineCount: 1,
                }, {
                    poolId: unavailablePool.id,
                    displayName: { kind: "available", label: expect.objectContaining({ content: { t: "plain", v: "Unavailable Pool" } }) },
                    availability: "unavailable",
                    availableMachineCount: 0,
                }]),
            },
        });
        const managerResources = await post("/v1/teams/credential-resources/list", manager.id, { teamId: team.id });
        expect(managerResources.statusCode, managerResources.body).toBe(200);
        expect(managerResources.json().resources.find((candidate: { id: string }) => candidate.id === resource.id)).toMatchObject({
            source: null,
            brokerPlacement: null,
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [],
                selectedPool: null,
                eligiblePools: [],
            },
        });
        expect(managerResources.body).not.toContain(pool.id);
        expect(managerResources.body).not.toContain(unavailablePool.id);
        expect(managerResources.body).not.toContain(machineA.id);
        expect(managerResources.body).not.toContain(machineB.id);
        const availabilityCalls = forwardRpcForUser.mock.calls.filter(([input]) => (
            input.method.endsWith("daemon.providers.teamCredentialBroker.eligibility")
        ));
        // Each administration request asks each exact Machine once for this
        // immutable source, even though both Pools contain machine A and the
        // selected Pool is inspected again while projecting readiness. The
        // second pair is the manager request above, not resource×Pool work.
        expect(availabilityCalls).toHaveLength(4);
        expect(availabilityCalls.map(([input]) => {
            const params = input.params as Record<string, unknown>;
            return params.machineId;
        }).sort()).toEqual([
            machineA.id,
            machineA.id,
            machineB.id,
            machineB.id,
        ].sort());
        expect(availabilityCalls.every(([input]) => {
            const params = input.params as Record<string, unknown>;
            return params.scope === "source_any"
                && !("application" in params)
                && !("modelId" in params)
                && !("sourceRevision" in params);
        })).toBe(true);
        forwardRpcForUser.mockClear();

        // Direct-material reconciliation uses this existing filter. A Team
        // with only brokered grants must not turn that read into broker work.
        const directResources = await post("/v1/teams/credential-resources/list", custodian.id, {
            teamId: team.id, filter: "direct",
        });
        expect(directResources.statusCode, directResources.body).toBe(200);
        expect(directResources.json().resources).toEqual([]);
        expect(forwardRpcForUser).not.toHaveBeenCalled();

        // Many known Pools share two candidates; unrelated authenticated daemons
        // must be excluded before transport, not filtered after a full census.
        const additionalPoolIds = Array.from({ length: 11 }, () => crypto.randomUUID());
        await db.machinePool.createMany({ data: additionalPoolIds.map(id => ({ id, accountId: custodian.id, name: 'Shared catalog Pool' })) });
        await db.machinePoolMember.createMany({ data: additionalPoolIds.flatMap(poolId => [machineA, machineB].map((machine, priorityTier) => ({
            poolId, machineId: machine.id, priorityTier, enabled: true,
        }))) });
        for (const brokerPoolId of additionalPoolIds) await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: `Pool provider ${brokerPoolId}`,
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: JSON.stringify(source), brokerPoolId,
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: 'brokered' } },
        } });
        for (let index = 0; index < 1000; index++) daemonOwners.set(`unrelated-catalog-daemon-${index}`, custodian.id);
        presenceRequests.length = 0;
        transportedIdentities = 0;

        const catalog = await post("/v1/teams/credential-resources/entitled/list", recipient.id, {
            teamId: team.id,
            application,
        });
        expect(catalog.statusCode, catalog.body).toBe(200);
        const projected = catalog.json().resources.find((candidate: { id: string }) => candidate.id === resource.id);
        expect(projected.providerModels).toHaveLength(1);
        expect(projected.providerModels[0]).toMatchObject({
            selection: { modelId: "gpt-5" },
            sourceRevision: "pool-source-revision-a",
            descriptor: { name: "GPT-5 A" },
        });
        expect(catalog.body).not.toContain(pool.id);
        expect(catalog.body).not.toContain(machineA.id);
        expect(catalog.body).not.toContain(machineB.id);
        const projectionCalls = forwardRpcForUser.mock.calls.filter(([input]) => (
            input.method.endsWith("daemon.providers.model.projection")
        ));
        expect(projectionCalls).toHaveLength(2);
        expect(projectionCalls.every(([input]) => (
            (input.params as { refreshPolicy?: string }).refreshPolicy === "current_only"
        ))).toBe(true);
        expect(catalog.json().resources).toHaveLength(12);
        expect(catalog.json().resources.every((entry: { providerModels: unknown[] }) => entry.providerModels.length === 1)).toBe(true);
        console.info('POOL_ONLY_CATALOG_CENSUS', JSON.stringify({ pools: 12, unrelatedDaemons: 1000,
            censuses: presenceRequests.length, transportedIdentities }));
        expect.soft(presenceRequests).toHaveLength(1);
        expect.soft(presenceRequests[0]?.slice().sort()).toEqual([machineA, machineB].map(machine => getMachineSocketRoom(custodian.id, machine.id)).sort());
        expect.soft(transportedIdentities).toBe(2);

        const test = await post("/v1/teams/credential-resources/test", custodian.id, {
            teamId: team.id,
            resourceId: resource.id,
        });
        expect(test.statusCode, test.body).toBe(200);
        expect(test.json()).toMatchObject({ result: "available", readiness: { kind: "available" } });
        const candidateCalls = forwardRpcForUser.mock.calls.filter(([input]) => (
            input.method.endsWith("daemon.providers.teamCredentialResourceTest.candidate")
        ));
        expect(candidateCalls).toHaveLength(2);
        for (const [input] of candidateCalls) expect(input.params).toMatchObject({
            refreshPolicy: "current_only",
            expectedResourceRevision: resource.revision,
            requestPolicy,
        });
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ brokerMachineId: machineB.id }));

        // Refusal details are a Pool fact only when every candidate agrees.
        // Unknown transport/schema outcomes remain distinguishable from
        // differing observed refusals without disclosing candidate identities.
        for (const scenario of [
            { first: "model_unavailable", second: "model_unavailable", reason: "model_unavailable" },
            { first: "application_unavailable", second: "application_unavailable", reason: "application_unavailable" },
            { first: "model_unavailable", second: "application_unavailable", reason: null },
            { first: "model_unavailable", second: null, reason: "projection_unavailable" },
        ]) {
            eligibilityOverrides.set(machineA.id, { status: "unavailable", reason: scenario.first });
            eligibilityOverrides.set(machineB.id, scenario.second === null
                ? {}
                : { status: "unavailable", reason: scenario.second });
            const unavailable = await post("/v1/teams/credential-resources/get", manager.id, { resourceId: resource.id });
            expect(unavailable.statusCode, unavailable.body).toBe(200);
            const summary = TeamCredentialResourceSummaryV1Schema.parse(unavailable.json());
            expect(summary.readiness).toEqual({
                kind: "broker_unavailable",
                ...(scenario.reason === null ? {} : { reason: scenario.reason }),
            });
            expect(unavailable.body).not.toContain(machineA.id);
            expect(unavailable.body).not.toContain(machineB.id);
            expect(unavailable.body).not.toContain(pool.id);
        }

        // A real direct-mode projection on this same Account legitimately needs
        // its full inventory. A second pool-only custodian must stay exact.
        const directResource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: 'Direct catalog neighbor',
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed', sourceBindingJson: JSON.stringify(source),
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: 'direct' } },
        } });
        const otherCustodian = await createAccount();
        await db.teamMembership.create({ data: { teamId: team.id, accountId: otherCustodian.id, role: 'member' } });
        const otherMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: otherCustodian.id,
            metadata: '{}', operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const otherPool = await db.machinePool.create({ data: { id: crypto.randomUUID(), accountId: otherCustodian.id, name: 'Other custodian Pool',
            members: { create: { machineId: otherMachine.id, priorityTier: 0, enabled: true } } } });
        const otherResource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: otherCustodian.id, displayName: 'Other custodian catalog',
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: JSON.stringify(source), brokerPoolId: otherPool.id,
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: 'brokered' } },
        } });
        daemonOwners.set(otherMachine.id, otherCustodian.id);
        projectionMachineIds.add(otherMachine.id);
        presenceRequests.length = 0;
        transportedIdentities = 0;
        forwardRpcForUser.mockClear();
        const mixedCatalog = await post('/v1/teams/credential-resources/entitled/list', recipient.id, { teamId: team.id, application });
        expect(mixedCatalog.statusCode, mixedCatalog.body).toBe(200);
        expect(mixedCatalog.json().resources.find((entry: { id: string }) => entry.id === otherResource.id).providerModels).toHaveLength(1);
        expect(forwardRpcForUser.mock.calls.some(([input]) => input.method.startsWith('unrelated-catalog-daemon-'))).toBe(true);
        console.info('MIXED_CATALOG_CENSUS', JSON.stringify({ censuses: presenceRequests.length, transportedIdentities }));
        expect.soft(presenceRequests).toHaveLength(2);
        expect.soft(presenceRequests).toEqual(expect.arrayContaining([
            [getUserMachinesSocketRoom(custodian.id)], [getMachineSocketRoom(otherCustodian.id, otherMachine.id)],
        ]));
        expect.soft(transportedIdentities).toBe(1003);
        const discoveredCatalog = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, recipient.id, {
            teamIds: [team.id], application,
        });
        expect(discoveredCatalog.statusCode, discoveredCatalog.body).toBe(200);
        const scopedPage = TeamCredentialResourceEntitledPageV1Schema.parse(mixedCatalog.json());
        const crossTeamPage = TeamCredentialResourceDiscoveryPageV1Schema.parse(discoveredCatalog.json());
        expect(scopedPage.resources.map(entry => entry.sharedWithTeamScope)).toEqual(
            scopedPage.resources.map(() => "team"),
        );
        expect(crossTeamPage).toEqual({
            ...scopedPage,
            resources: scopedPage.resources.map(({ sharedWithTeamScope, ...entry }) => entry),
            failures: [],
        });
        await db.teamCredentialResource.delete({ where: { id: directResource.id } });
        await db.machinePoolMember.updateMany({ where: { poolId: { in: [pool.id, ...additionalPoolIds, otherPool.id] } }, data: { enabled: false } });
        presenceRequests.length = 0;
        forwardRpcForUser.mockClear();
        const emptyCatalog = await post('/v1/teams/credential-resources/entitled/list', recipient.id, { teamId: team.id, application });
        expect(emptyCatalog.statusCode, emptyCatalog.body).toBe(200);
        expect.soft(presenceRequests).toEqual([]);
        expect.soft(forwardRpcForUser).not.toHaveBeenCalled();
    });

    it("qualifies restricted-Team activity reads and limit mutations before effects", async () => {
        const manager = await createAccount();
        const custodian = await createAccount();
        await enrollEmailPassword(manager.id);
        const team = await db.team.create({ data: {
            name: "Restricted credential operations",
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "email_password" }],
            },
        } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: manager.id, role: "admin" },
            { teamId: team.id, accountId: custodian.id, role: "member" },
        ] });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Restricted source",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: "{}",
            allMembersDeliveryMode: "brokered",
        } });

        const activity = await post("/v1/teams/credential-resources/activity/list", manager.id, {
            resourceId: resource.id,
        });
        expect({ status: activity.statusCode, body: activity.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const upsert = await post("/v1/teams/credential-resources/limits/upsert", manager.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            limit: {
                subjectKind: "resource",
                subjectId: "",
                period: "day",
                metric: "inference_requests",
                maximum: "1",
                enabled: true,
            },
        });
        expect({ status: upsert.statusCode, body: upsert.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        expect(await db.teamCredentialUsageLimit.count({ where: { resourceId: resource.id } })).toBe(0);
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).revision).toBe(0);
        const evidence = [{ kind: "home_method", methodId: "email_password" }] as const;
        const qualifiedActivity = await post(
            "/v1/teams/credential-resources/activity/list",
            manager.id,
            { resourceId: resource.id },
            evidence,
        );
        expect(qualifiedActivity.statusCode, qualifiedActivity.body).toBe(200);
        const qualifiedUpsert = await post(
            "/v1/teams/credential-resources/limits/upsert",
            manager.id,
            {
                resourceId: resource.id,
                expectedRevision: resource.revision,
                limit: {
                    subjectKind: "resource",
                    subjectId: "",
                    period: "day",
                    metric: "inference_requests",
                    maximum: "1",
                    enabled: true,
                },
            },
            evidence,
        );
        expect(qualifiedUpsert.statusCode, qualifiedUpsert.body).toBe(200);
        expect(await db.teamCredentialUsageLimit.count({ where: { resourceId: resource.id } })).toBe(1);
        // A limit is not an authority fact; it keeps the authority revision.
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).revision).toBe(0);

        const broker = await db.machine.create({ data: {
            id: `restricted-resource-test-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            active: true,
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: "e".repeat(64) },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const source = {
            v: 1 as const,
            kind: "provider_connection" as const,
            connectionId: "restricted-resource-test" as ProviderConnectionId,
            connectionSecurityFingerprint: `connection-security:v1:${"e".repeat(43)}`,
            credentialSlotId: "apiKey",
        };
        const application = {
            agentTargetKey: "agent:happier.agent.codex/codex",
            implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
            endpointTemplateId: "responses",
            protocol: "openai-responses",
        } as const;
        const currentResource = await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { sourceBindingJson: JSON.stringify(source), brokerMachineId: broker.id },
        });
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [{
            data: { clientType: "machine-scoped", userId: custodian.id, machineId: broker.id },
        }] }) };
        app.forwardRpcForUser = vi.fn(async () => ({ ok: true as const, result: {
            status: "success" as const,
            application,
            request: {
                v: 1 as const,
                kind: "resource_test" as const,
                requestId: "restricted-resource-test-request",
                teamId: team.id,
                resourceId: resource.id,
                route: "responses" as const,
                method: "POST" as const,
                pathAndQuery: "/v1/responses",
                bodyBase64: "e30=",
            },
        } }));
        const dispatch = vi.fn(async () => ({
            ok: true as const,
            statusCode: 200,
            headers: {},
            body: (async function* () { yield new Uint8Array(); })(),
        }));
        app.forwardTeamCredentialBrokerResourceTest = dispatch;

        const unqualifiedTest = await post("/v1/teams/credential-resources/test", manager.id, {
            teamId: team.id,
            resourceId: resource.id,
        });
        expect({ status: unqualifiedTest.statusCode, body: unqualifiedTest.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        expect(dispatch).not.toHaveBeenCalled();
        const qualifiedTest = await post(
            "/v1/teams/credential-resources/test",
            manager.id,
            { teamId: team.id, resourceId: resource.id },
            evidence,
        );
        expect(qualifiedTest.statusCode, qualifiedTest.body).toBe(200);
        expect(qualifiedTest.json()).toMatchObject({ result: "available", readiness: { kind: "available" } });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            actorAccountId: manager.id,
            resourceId: resource.id,
            expectedResourceRevision: currentResource.revision,
            brokerMachineId: broker.id,
            application,
            source,
            verifiedCredentialEvidence: evidence,
        }));
        const successfulCandidateRpc = app.forwardRpcForUser;
        for (const reason of ["application_unavailable", "model_unavailable"] as const) {
            app.forwardRpcForUser = async () => ({ ok: true, result: { status: "unavailable", reason } });
            const unavailable = await post("/v1/teams/credential-resources/test", manager.id, {
                teamId: team.id, resourceId: resource.id,
            }, evidence);
            expect(unavailable.statusCode, unavailable.body).toBe(200);
            expect(unavailable.json()).toMatchObject({
                result: "needs_attention",
                readiness: { kind: "broker_unavailable", reason },
            });
        }
        expect(dispatch).toHaveBeenCalledOnce();
        app.forwardRpcForUser = async () => ({ ok: true, result: {
            status: "unavailable", reason: "unrecognized_broker_reason", detail: "private broker detail",
        } });
        const invalidCandidate = await post("/v1/teams/credential-resources/test", manager.id, {
            teamId: team.id, resourceId: resource.id,
        }, evidence);
        expect(invalidCandidate.statusCode, invalidCandidate.body).toBe(200);
        expect(invalidCandidate.json()).toMatchObject({
            result: "needs_attention",
            readiness: { kind: "broker_unavailable", reason: "response_invalid" },
        });
        expect(invalidCandidate.body).not.toContain("private broker detail");
        expect(dispatch).toHaveBeenCalledOnce();
        app.forwardRpcForUser = async () => ({ ok: false, error: "RPC transport unavailable" });
        const diagnostics = vi.spyOn(logger, "warn").mockImplementation(() => {});
        const unavailableTransport = await post("/v1/teams/credential-resources/test", manager.id, {
            teamId: team.id, resourceId: resource.id,
        }, evidence);
        expect(unavailableTransport.statusCode, unavailableTransport.body).toBe(200);
        expect(unavailableTransport.json().readiness).toEqual({ kind: "broker_unavailable" });
        expect(diagnostics).toHaveBeenCalledWith({
            module: "team-credential-resource-test", stage: "candidate", code: "candidate_unavailable",
        });
        expect(dispatch).toHaveBeenCalledOnce();
        app.forwardRpcForUser = successfulCandidateRpc;
        for (const [forward, stage, code] of [
            [undefined, "dispatch", "dispatcher_unavailable"],
            [async () => ({ ok: false as const, error: "broker_unavailable" as const }), "dispatch", "broker_unavailable"],
            [async () => { throw new Error("private dispatch payload"); }, "dispatch", "exception"],
            [async () => ({ ok: true as const, statusCode: 200, headers: {},
                body: (async function* () { yield new Uint8Array(); throw new Error("private response payload"); })(),
            }), "response_body", "exception"],
        ] as const) {
            app.forwardTeamCredentialBrokerResourceTest = forward;
            diagnostics.mockClear();
            const failed = await post("/v1/teams/credential-resources/test", manager.id, {
                teamId: team.id, resourceId: resource.id,
            }, evidence);
            expect(failed.statusCode, failed.body).toBe(200);
            expect(failed.json().readiness).toEqual({ kind: "broker_unavailable" });
            expect(diagnostics).toHaveBeenCalledWith({ module: "team-credential-resource-test", stage, code });
            expect(JSON.stringify(diagnostics.mock.calls)).not.toContain("private");
            expect(failed.body).not.toContain("private");
        }
        app.forwardTeamCredentialBrokerResourceTest = async () => ({
            ok: false, error: "broker_unavailable", reason: "incompatible",
        });
        const incompatible = await post("/v1/teams/credential-resources/test", manager.id, {
            teamId: team.id, resourceId: resource.id,
        }, evidence);
        expect(incompatible.json().readiness).toEqual({ kind: "broker_unavailable", reason: "incompatible" });
        for (const error of ["upstream_unavailable", "resource_unavailable", "invalid_request", "request_cancelled",
            "team_credential_usage_limit", "cost_limit_unavailable", "policy_denied"] as const) {
            app.forwardTeamCredentialBrokerResourceTest = async () => ({ ok: false, error });
            diagnostics.mockClear();
            const refused = await post("/v1/teams/credential-resources/test", manager.id, {
                teamId: team.id, resourceId: resource.id,
            }, evidence);
            expect(refused.statusCode, refused.body).toBe(200);
            expect(refused.json()).toHaveProperty("code", error);
            expect(diagnostics).toHaveBeenCalledWith({ module: "team-credential-resource-test", stage: "dispatch", code: error });
        }
        app.forwardTeamCredentialBrokerResourceTest = dispatch;
        await db.teamMembership.delete({ where: {
            teamId_accountId: { teamId: team.id, accountId: custodian.id },
        } });
        const departedSourceOwnerTest = await post(
            "/v1/teams/credential-resources/test",
            custodian.id,
            { teamId: team.id, resourceId: resource.id },
        );
        // Testing is current custodian consent; a departed source owner sees
        // the same opaque refusal as an unrelated Account.
        expect({ status: departedSourceOwnerTest.statusCode, body: departedSourceOwnerTest.json() })
            .toEqual({ status: 404, body: { error: "not_found_or_not_visible" } });
        expect(dispatch).toHaveBeenCalledTimes(1);
        const unrelated = await createAccount();
        const unrelatedTest = await post(
            "/v1/teams/credential-resources/test",
            unrelated.id,
            { teamId: team.id, resourceId: resource.id },
        );
        expect(unrelatedTest.statusCode, unrelatedTest.body).toBe(404);
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it("qualifies every restricted-Team resource administration route before reads or effects", async () => {
        const manager = await createAccount();
        const custodian = await createAccount();
        const recipient = await createAccount();
        const unrelatedMember = await createAccount();
        await enrollEmailPassword(recipient.id);
        const team = await db.team.create({ data: {
            name: "Restricted credential route census",
            authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "email_password" }],
            },
        } });
        const [, recipientMembership] = await Promise.all([
            db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } }),
            db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } }),
            db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } }),
            db.teamMembership.create({ data: { teamId: team.id, accountId: unrelatedMember.id, role: "member" } }),
        ]);
        const service = { pluginId: "route.qualification", localId: "source" };
        const groupId = "qualification-pool";
        const pool = await db.connectedServiceAuthGroup.create({ data: {
            accountId: custodian.id,
            groupId,
            servicePluginId: service.pluginId,
            serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            policyJson: "{}",
        } });
        const source = {
            v: 1,
            kind: "connected_pool",
            target: { kind: "group", service, groupId },
            poolIncarnation: pool.id,
        } as const;
        const privateBrokerMachineId = `private-broker-${custodian.id}`;
        await db.machine.create({ data: {
            id: privateBrokerMachineId,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Protected resource",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            brokerMachineId: privateBrokerMachineId,
            memberGrants: { create: {
                teamMembershipId: recipientMembership.id,
                deliveryMode: "both",
            } },
        } });
        const limit = await db.teamCredentialUsageLimit.create({ data: {
            resourceId: resource.id,
            subjectKind: "resource",
            subjectId: "",
            period: "day",
            metric: "inference_requests",
            maximum: "10",
            enabled: true,
        } });
        const externalKey = await db.teamCredentialExternalApiKey.create({ data: {
            resourceId: resource.id,
            teamMembershipId: recipientMembership.id,
            label: "Existing key",
            displayPrefix: "hapek_v1_existing",
            secretDigest: "sha256:existing",
        } });
        const directPurpose = {
            consumer: { pluginId: "example.agent", localId: "runtime" },
            purpose: "model-request",
        } as const;
        const directSession = await db.session.create({ data: {
            accountId: recipient.id,
            tag: `restricted-direct-${crypto.randomUUID()}`,
            metadata: "{}",
            encryptionMode: "plain",
            currentStorageState: "hosted",
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
            agentState: null,
            active: true,
        } });
        await db.sessionTeamCredentialBinding.create({ data: {
            sessionId: directSession.id,
            slotKind: "connected_service_purpose:direct",
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({
                kind: "connected_service_purpose", purpose: directPurpose,
            })),
            resourceId: resource.id,
            resourceRevision: resource.revision,
        } });
        const directMaterialRequest = {
            resourceId: resource.id,
            consumer: { kind: "session" as const, sessionId: directSession.id },
            slot: { kind: "connected_service_purpose" as const, purpose: directPurpose },
            disclosedMember: { service, accountId: "missing-material" },
        };

        const deniedOperations = [
            ["/v1/teams/credential-resources/list", { teamId: team.id }],
            ["/v1/teams/credential-resources/sources/list", { teamId: team.id }],
            ["/v1/teams/credential-resources/get", { resourceId: resource.id }],
            ["/v1/teams/credential-resources/test", { teamId: team.id, resourceId: resource.id }],
            ["/v1/teams/credential-resources/entitled/list", { teamId: team.id }],
            ["/v1/teams/credential-resources/activity/list", { resourceId: resource.id }],
            ["/v1/teams/credential-resources/limits/list", { resourceId: resource.id }],
            ["/v1/teams/credential-resources/limits/upsert", {
                resourceId: resource.id,
                expectedRevision: resource.revision,
                limit: { id: limit.id, subjectKind: "resource", subjectId: "", period: "day", metric: "inference_requests", maximum: "20", enabled: true },
            }],
            ["/v1/teams/credential-resources/limits/delete", { resourceId: resource.id, expectedRevision: resource.revision, limitId: limit.id }],
            ["/v1/teams/credential-resources/usage/query", { resourceId: resource.id, startMs: 0, endMs: Date.now(), granularity: "day", costMode: "auto" }],
            ["/v1/teams/credential-resources/external-keys/list", { resourceId: resource.id }],
            ["/v1/teams/credential-resources/external-keys/revoke", { resourceId: resource.id, keyId: externalKey.id }],
            ["/v1/teams/credential-resources/external-keys/revoke-all", { resourceId: resource.id }],
            ["/v1/teams/credential-resources/create", {
                teamId: team.id,
                resourceId: "denied-create",
                displayName: plainPrivateLabel("Denied create"),
                source,
                deliveryPolicy: { preferredAllowedModes: ["brokered"] },
                sessionUsePolicy: "personal_allowed",
                brokerPlacement: { kind: "machine", machineId: privateBrokerMachineId },
                requestPolicy: null,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: [],
                usageLimits: [],
            }],
            ["/v1/teams/credential-resources/audience/set", { resourceId: resource.id, expectedRevision: resource.revision, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [] }],
            ["/v1/teams/credential-resources/update", { resourceId: resource.id, expectedRevision: resource.revision, displayName: plainPrivateLabel("Denied update") }],
            ["/v1/teams/credential-resources/delete", { resourceId: resource.id, expectedRevision: resource.revision }],
        ] as const;
        for (const [url, payload] of deniedOperations) {
            const response = await post(url, manager.id, payload);
            expect({ url, status: response.statusCode, body: response.json() }).toEqual({
                url,
                status: 403,
                body: { error: "team_authentication_required" },
            });
        }
        const discovery = await post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, manager.id, { teamIds: [team.id] });
        expect(discovery.statusCode, discovery.body).toBe(200);
        expect(discovery.json()).toEqual({ resources: [], nextCursor: null,
            failures: [{ teamId: team.id, error: "team_authentication_required" }] });
        // The manager must qualify before issuing any assigned key.
        const deniedExternalKeyCreate = await post(
            "/v1/teams/credential-resources/external-keys/create",
            manager.id,
            { resourceId: resource.id, teamMembershipId: recipientMembership.id, keyId: crypto.randomUUID(), label: plainPrivateLabel("Denied key"), expiresAt: null },
        );
        expect({ status: deniedExternalKeyCreate.statusCode, body: deniedExternalKeyCreate.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const deniedDirectMaterial = await post(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
            recipient.id,
            directMaterialRequest,
        );
        expect({ status: deniedDirectMaterial.statusCode, body: deniedDirectMaterial.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const qualifiedDirectMaterial = await post(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
            recipient.id,
            directMaterialRequest,
            [{ kind: "home_method", methodId: "email_password" }],
        );
        expect({ status: qualifiedDirectMaterial.statusCode, body: qualifiedDirectMaterial.json() }).toEqual({
            status: 200,
            body: { status: "unavailable", reason: "source_changed" },
        });

        expect(await db.teamCredentialResource.count({ where: { teamId: team.id } })).toBe(1);
        expect(await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).toMatchObject({
            revision: resource.revision,
            displayName: resource.displayName,
            allMembersDeliveryMode: resource.allMembersDeliveryMode,
        });
        expect(await db.teamCredentialUsageLimit.findUniqueOrThrow({ where: { id: limit.id } })).toMatchObject({ maximum: "10" });
        expect(await db.teamCredentialExternalApiKey.findUnique({ where: { id: externalKey.id } })).not.toBeNull();

        for (const [url, payload] of [
            ["/v1/teams/credential-resources/limits/list", { resourceId: resource.id }],
            ["/v1/teams/credential-resources/usage/query", { resourceId: resource.id, startMs: 0, endMs: Date.now(), granularity: "day", costMode: "auto" }],
        ] as const) {
            const response = await post(url, unrelatedMember.id, payload);
            expect({ url, status: response.statusCode, body: response.json() }).toEqual({
                url,
                status: 404,
                body: { error: "not_found_or_not_visible" },
            });
        }
    });

    it("returns typed operation-scoped unavailability before looking up a resource", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "0" });
        try {
            const response = await post("/v1/teams/credential-resources/get", "missing-actor", {
                resourceId: "missing-resource",
            });
            expect({ status: response.statusCode, body: response.json() }).toEqual({
                status: 503,
                body: { error: "feature_disabled" },
            });
        } finally {
            harness.resetEnv({ HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1" });
        }
    });

    it("answers a disabled external-API gate with the same typed credential refusal its routes declare", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED: "0" });
        try {
            const response = await post("/v1/teams/credential-resources/external-keys/list", "missing-actor", {
                resourceId: "missing-resource",
            });
            // The external-key routes declare the strict Team credential error
            // envelope at every failure status, so the gate's disabled answer must
            // be a member of that same vocabulary — the generic `{ error:
            // "not_found" }` default is not a TeamCredentialErrorCodeV1 and a
            // client decoding the refusal would meet a body its schema rejects.
            expect({ status: response.statusCode, body: response.json() }).toEqual({
                status: 503,
                body: { error: "feature_disabled" },
            });
            expect(TeamCredentialResourceErrorV1Schema.safeParse(response.json()).success).toBe(true);
        } finally {
            harness.resetEnv({ HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED: "1" });
        }
    });

    it("refuses external-key administration when the child bit is on without public HTTPS readiness", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "http://home.example.test",
        });
        try {
            const response = await post("/v1/teams/credential-resources/external-keys/list", "missing-actor", {
                resourceId: "missing-resource",
            });
            expect({ status: response.statusCode, body: response.json() }).toEqual({
                status: 503,
                body: { error: "feature_disabled", externalApiUnavailableReason: "home_not_public_https" },
            });
            expect(TeamCredentialResourceErrorV1Schema.safeParse(response.json()).success).toBe(true);
        } finally {
            harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" });
        }
    });

    it("returns administration and recipient-safe catalog projections from the same current authority", async () => {
        const custodian = await createAccount();
        const manager = await createAccount();
        const recipient = await createAccount();
        const unrelated = await createAccount();
        const exactGuest = await createAccount();
        await enrollEmailPassword(recipient.id);
        const team = await db.team.create({ data: { name: "Credential route authority" } });
        const custodianMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: custodian.id, role: "member" },
        });
        const managerMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: manager.id, role: "admin" },
        });
        const recipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "member" },
        });
        const exactGuestMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: exactGuest.id, role: "guest" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: unrelated.id, role: "member" },
        });
        const groupRecipient = await createAccount();
        const groupRecipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: groupRecipient.id, role: "member" },
        });
        const directGroup = await db.teamGroup.create({ data: {
            teamId: team.id, name: storedPlainPrivateLabel("Direct group"),
        } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id,
            teamGroupId: directGroup.id,
            teamMembershipId: groupRecipientMembership.id,
            nativeContribution: true,
        } });
        const service = { pluginId: "route.catalog", localId: "source" };
        const groupId = "catalog-pool";
        const pool = await db.connectedServiceAuthGroup.create({ data: {
            accountId: custodian.id,
            groupId,
            servicePluginId: service.pluginId,
            serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            policyJson: "{}",
        } });
        const source = {
            v: 1,
            kind: "connected_pool",
            target: { kind: "group", service, groupId },
            poolIncarnation: pool.id,
        } as const;
        const privateBrokerMachineId = `private-broker-${custodian.id}`;
        await db.machine.create({ data: {
            id: privateBrokerMachineId,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        // The daemon RPC is a network boundary; make source eligibility explicit
        // so this privacy test also runs independently of earlier test transports.
        app.forwardRpcForUser = async () => ({ ok: true, result: { status: "eligible" } });
        // This positive catalog/recipient-privacy case uses a genuinely present
        // broker. Persisted Machine content alone no longer proves readiness.
        app.machineDaemonPresence = { in: () => ({ fetchSockets: async () => [{
            data: { clientType: "machine-scoped", userId: custodian.id, machineId: privateBrokerMachineId },
        }] }) };
        const resource = await db.teamCredentialResource.create({ data: {
            id: "catalog-current-resource",
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Current shared source",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            directSourceVersionsJson: "{}",
            brokerMachineId: privateBrokerMachineId,
            groupGrants: { create: { teamGroupId: directGroup.id, deliveryMode: "direct" } },
            memberGrants: { create: [
                { teamMembershipId: custodianMembership.id, deliveryMode: "direct" },
                { teamMembershipId: managerMembership.id, deliveryMode: "direct" },
                { teamMembershipId: recipientMembership.id, deliveryMode: "direct" },
                { teamMembershipId: exactGuestMembership.id, deliveryMode: "direct" },
            ] },
        } });
        await db.teamCredentialResource.create({ data: {
            id: "catalog-corrupt-resource",
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Corrupt sibling",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            memberGrants: { create: {
                teamMembershipId: recipientMembership.id,
                deliveryMode: "not-a-delivery-mode",
            } },
        } });

        const projected = await inTx(tx => projectTeamCredentialResourceSummaryInTx(tx, resource.id, custodian.id));
        if (!projected.ok) throw new Error(JSON.stringify(projected));
        const managerPage = await post("/v1/teams/credential-resources/list", manager.id, { teamId: team.id });
        expect(managerPage.statusCode, managerPage.body).toBe(200);
        expect(managerPage.json().resources.map((item: { id: string }) => item.id)).toContain(resource.id);
        expect(managerPage.json().resources).toContainEqual(expect.objectContaining({
            id: "catalog-corrupt-resource",
            readiness: { kind: "resource_corrupt" },
        }));
        expect(managerPage.json().resources.find((item: { id: string }) => item.id === resource.id)).toMatchObject({
            source: null,
            brokerPlacement: null,
            brokerPresentation: { selectedTarget: null, eligibleTargets: [] },
            sourcePresentation: { kind: "connected_service", service },
            groupGrants: [{ teamGroupId: directGroup.id, allowedRoutes: ["direct"] }],
            memberGrants: expect.arrayContaining([
                { teamMembershipId: custodianMembership.id, allowedRoutes: ["direct"] },
                { teamMembershipId: recipientMembership.id, allowedRoutes: ["direct"] },
                { teamMembershipId: exactGuestMembership.id, allowedRoutes: ["direct"] },
            ]),
        });
        expect(managerPage.body).not.toContain(groupId);
        expect(managerPage.body).not.toContain(pool.id);
        expect(managerPage.body).not.toContain(privateBrokerMachineId);
        const managerCatalog = await post("/v1/teams/credential-resources/entitled/list", manager.id, { teamId: team.id });
        expect(managerCatalog.statusCode, managerCatalog.body).toBe(200);
        expect(managerCatalog.json().resources).toContainEqual(expect.objectContaining({
            id: resource.id,
            readiness: { kind: "available" },
            mayReceiveDirect: true,
        }));

        const custodianPage = await post("/v1/teams/credential-resources/list", custodian.id, { teamId: team.id });
        expect(custodianPage.statusCode, custodianPage.body).toBe(200);
        expect(custodianPage.json().resources.map((item: { id: string }) => item.id)).toContain(resource.id);
        expect(custodianPage.json().resources.find((item: { id: string }) => item.id === resource.id)).toMatchObject({
            source,
            brokerPlacement: { kind: "machine", machineId: privateBrokerMachineId },
            brokerPresentation: {
                selectedTarget: { machineId: privateBrokerMachineId },
            },
            sourcePresentation: { kind: "connected_service", service },
        });
        const custodianCatalog = await post("/v1/teams/credential-resources/entitled/list", custodian.id, { teamId: team.id });
        expect(custodianCatalog.statusCode, custodianCatalog.body).toBe(200);
        // Own sources remain on the administration path, not the recipient catalog.
        expect(custodianCatalog.json().resources).not.toContainEqual(expect.objectContaining({ id: resource.id }));

        const disclosedAccount = { service, accountId: "direct-member" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: custodian.id,
            servicePluginId: service.pluginId,
            serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            connectedAccountId: disclosedAccount.accountId,
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(disclosedAccount),
            authenticationModeId: "api-key",
            token: Buffer.from("source-secret-material-must-not-leak"),
            metadata: {
                v: 4,
                storage: "stored_envelope_v1",
                credentialRevision: "csr_aaaaaaaaaaaaaaaaaaaaaaaa",
                directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
                contributionContractVersion: "resource-routes-fixture-v1",
                values: { scopes: [] },
            },
        } });
        await db.connectedServiceAuthGroupMember.create({ data: {
            groupDbId: pool.id,
            accountId: custodian.id,
            credentialId: credential.id,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(disclosedAccount),
            enabled: true,
        } });
        const brokeredPoolResource = await db.teamCredentialResource.create({ data: {
            id: "catalog-brokered-pool-resource",
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Brokered pool",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify(source),
            brokerMachineId: privateBrokerMachineId,
            memberGrants: { create: {
                teamMembershipId: recipientMembership.id,
                deliveryMode: "brokered",
            } },
        } });
        const brokeredAccountResource = await db.teamCredentialResource.create({ data: {
            id: "catalog-brokered-account-resource",
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Brokered account",
            disclosureCeiling: "brokered_only",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "connected_account",
                target: { kind: "account", account: disclosedAccount },
                credentialIncarnation: credential.id,
            }),
            brokerMachineId: privateBrokerMachineId,
            memberGrants: { create: {
                teamMembershipId: recipientMembership.id,
                deliveryMode: "brokered",
            } },
        } });
        const sourceMember = { kind: "connected_account" as const, service, connectedAccountId: disclosedAccount.accountId };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const currentSource = await inTx((tx) => resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
            deliveryMode: 'direct',
            custodianAccountId: custodian.id,
            source,
            sourceMemberKey,
        }));
        if (currentSource.status !== "current" || currentSource.sourceVersion === null) {
            throw new Error(`expected current direct source, received ${JSON.stringify(currentSource)}`);
        }
        const sourceVersion = currentSource.sourceVersion;
        await db.teamCredentialRecipientMaterial.create({ data: {
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            storedMaterial: Buffer.from("recipient-secret-material-must-not-leak"),
        } });
        // Nothing is published for direct delivery yet, so an entitled
        // recipient with no envelope is genuinely "never delivered". The same
        // recipient becomes "preparing" the moment the custodian publishes the
        // source versions below — that publication, not the envelope, is what
        // makes the material owed.
        const unpublishedGroupRecipientCatalog = await post(
            "/v1/teams/credential-resources/entitled/list",
            groupRecipient.id,
            { teamId: team.id },
        );
        expect(unpublishedGroupRecipientCatalog.statusCode, unpublishedGroupRecipientCatalog.body).toBe(200);
        expect(unpublishedGroupRecipientCatalog.json().resources).toContainEqual(expect.objectContaining({
            id: resource.id,
            mayReceiveDirect: true,
            directMaterialState: "never_delivered",
        }));

        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: sourceVersion }) },
        });

        const pagedRecipientIds: string[] = [];
        let recipientCursor: string | null = null;
        do {
            const page = await post("/v1/teams/credential-resources/entitled/list", recipient.id, {
                teamId: team.id, limit: 1, ...(recipientCursor ? { cursor: recipientCursor } : {}),
            });
            expect(page.statusCode, page.body).toBe(200);
            pagedRecipientIds.push(...page.json().resources.map((item: { id: string }) => item.id));
            recipientCursor = page.json().nextCursor;
        } while (recipientCursor);
        expect(new Set(pagedRecipientIds).size).toBe(pagedRecipientIds.length);
        const recipientPage = await post("/v1/teams/credential-resources/entitled/list", recipient.id, { teamId: team.id });
        expect(recipientPage.statusCode, recipientPage.body).toBe(200);
        for (const brokeredResource of [brokeredAccountResource, brokeredPoolResource]) {
            const projectedBrokeredResource = recipientPage.json().resources.find((item: { id: string }) => (
                item.id === brokeredResource.id
            ));
            expect(projectedBrokeredResource).toMatchObject({
                id: brokeredResource.id,
                readiness: { kind: "available" },
                connectedServiceSelections: [{
                    source: "team_resource",
                    resourceId: brokeredResource.id,
                    deliveryMode: "brokered",
                }],
            });
            expect(projectedBrokeredResource.connectedServiceSelections).toHaveLength(1);
        }
        expect(recipientPage.json().resources).toContainEqual({
            sourceOwnerDisplayName: null,
            id: resource.id,
            teamId: team.id,
            sharedWithTeamScope: "team",
            displayName: projectTeamCredentialResourceDisplayNameForRecipient({ serialized: resource.displayName, recipientAccountId: recipient.id }),
            resourceRevision: resource.revision,
            readiness: { kind: "available" },
            recoveryAction: null,
            mayBroker: false,
            mayReceiveDirect: true,
            directMaterialState: "current",
            sessionUsePolicy: "personal_allowed",
            deliveryPolicy: { preferredAllowedModes: ["brokered", "direct"] },
            allowedRoutes: ["direct"],
            usageCapabilities: {
                costUsd: "unavailable",
                inferenceRequests: "unavailable",
                totalTokens: "unavailable",
                limitCoverage: "unavailable",
            },
            providerModels: [],
            connectedServiceSelections: [{
                source: "team_resource",
                resourceId: resource.id,
                deliveryMode: "direct",
                disclosedMember: disclosedAccount,
            }],
            sourcePresentation: { kind: "connected_service", service },
        });
        expect(recipientPage.json().resources).toContainEqual(expect.objectContaining({
            id: "catalog-corrupt-resource",
            readiness: { kind: "resource_corrupt" },
        }));
        // The recipient catalog bytes never carry the source lifetime, broker
        // placement, or audience internals those projections decide from.
        expect(recipientPage.body).not.toContain(groupId);
        expect(recipientPage.body).not.toContain(pool.id);
        expect(recipientPage.body).not.toContain(privateBrokerMachineId);
        expect(recipientPage.body).not.toContain(custodian.id);
        expect(recipientPage.body).not.toContain(custodianMembership.id);
        expect(recipientPage.body).not.toContain(managerMembership.id);
        expect(recipientPage.body).not.toContain("source-secret-material-must-not-leak");
        expect(recipientPage.body).not.toContain("recipient-secret-material-must-not-leak");
        const custodianPageWithMaterial = await post(
            "/v1/teams/credential-resources/list",
            custodian.id,
            { teamId: team.id },
        );
        expect(custodianPageWithMaterial.statusCode, custodianPageWithMaterial.body).toBe(200);
        expect(custodianPageWithMaterial.body).not.toContain("source-secret-material-must-not-leak");
        expect(custodianPageWithMaterial.body).not.toContain("recipient-secret-material-must-not-leak");
        const beforeSourceChange = await db.account.findUniqueOrThrow({
            where: { id: recipient.id }, select: { seq: true },
        });
        await inTx(tx => recordConnectedServiceAccountProfileChange({ tx, accountId: custodian.id, service }));
        const sourceChanges = await db.accountChange.findMany({
            where: { accountId: recipient.id, kind: "account", cursor: { gt: beforeSourceChange.seq } },
            select: { entityId: true },
        });
        expect(sourceChanges).toEqual([{ entityId: "connected-services-source" }]);


        const groupRecipientCatalog = await post("/v1/teams/credential-resources/entitled/list", groupRecipient.id, { teamId: team.id });
        expect(groupRecipientCatalog.statusCode, groupRecipientCatalog.body).toBe(200);
        expect(groupRecipientCatalog.json().resources).toContainEqual({
            sourceOwnerDisplayName: null,
            id: resource.id,
            teamId: team.id,
            sharedWithTeamScope: "group",
            displayName: projectTeamCredentialResourceDisplayNameForRecipient({ serialized: resource.displayName, recipientAccountId: groupRecipient.id }),
            resourceRevision: resource.revision,
            readiness: { kind: "available" },
            recoveryAction: null,
            mayBroker: false,
            mayReceiveDirect: true,
            // The custodian has already published this resource's direct source
            // versions, so envelopes for a newly entitled recipient are owed and
            // on the way. That is "preparing"; "never delivered" is reserved for
            // a resource whose direct route was never published at all (the
            // unpublished resource below).
            directMaterialState: "preparing",
            sessionUsePolicy: "personal_allowed",
            deliveryPolicy: { preferredAllowedModes: ["brokered", "direct"] },
            allowedRoutes: ["direct"],
            usageCapabilities: {
                costUsd: "unavailable",
                inferenceRequests: "unavailable",
                totalTokens: "unavailable",
                limitCoverage: "unavailable",
            },
            providerModels: [],
            connectedServiceSelections: [],
            sourcePresentation: { kind: "connected_service", service },
        });
        expect(groupRecipientCatalog.body).not.toContain(groupId);
        expect(groupRecipientCatalog.body).not.toContain(pool.id);
        expect(groupRecipientCatalog.body).not.toContain(privateBrokerMachineId);
        expect(groupRecipientCatalog.body).not.toContain(custodian.id);
        expect(groupRecipientCatalog.body).not.toContain(directGroup.id);
        await inTx(tx => recordTeamCredentialDirectDeliveryActivityInTx(tx, {
            teamId: team.id,
            resourceId: resource.id,
            recipientAccountId: groupRecipient.id,
            subjectDisplayName: plainPrivateLabel("Current shared source"),
        }));
        const previouslyDeliveredCatalog = await post(
            "/v1/teams/credential-resources/entitled/list",
            groupRecipient.id,
            { teamId: team.id },
        );
        expect(previouslyDeliveredCatalog.statusCode, previouslyDeliveredCatalog.body).toBe(200);
        expect(previouslyDeliveredCatalog.json().resources).toContainEqual(expect.objectContaining({
            id: resource.id,
            mayReceiveDirect: true,
            directMaterialState: "stale",
            // Readiness and retained delivery history are separate facts: this
            // is what lets a selection skip a disclosure already given.
            directDeliveryRecorded: true,
        }));
        const groupRecipientAdminPage = await post("/v1/teams/credential-resources/list", groupRecipient.id, { teamId: team.id });
        expect(groupRecipientAdminPage.statusCode, groupRecipientAdminPage.body).toBe(200);
        expect(groupRecipientAdminPage.json()).toEqual({
            resources: [],
            nextCursor: null,
            viewer: { manageCredentials: false, offerOwnCredential: true },
        });

        const exactGuestCatalog = await post(
            "/v1/teams/credential-resources/entitled/list",
            exactGuest.id,
            { teamId: team.id },
        );
        expect(exactGuestCatalog.statusCode, exactGuestCatalog.body).toBe(200);
        expect(exactGuestCatalog.json().resources).toContainEqual(expect.objectContaining({
            id: resource.id,
            mayBroker: false,
            mayReceiveDirect: true,
            // Published for direct, no envelope for this exact-grant recipient yet.
            directMaterialState: "preparing",
        }));
        expect(exactGuestCatalog.body).not.toContain(custodian.id);
        expect(exactGuestCatalog.body).not.toContain(directGroup.id);
        expect(exactGuestCatalog.body).not.toContain(privateBrokerMachineId);
        const exactGuestAdminPage = await post(
            "/v1/teams/credential-resources/list",
            exactGuest.id,
            { teamId: team.id },
        );
        expect(exactGuestAdminPage.statusCode, exactGuestAdminPage.body).toBe(200);
        expect(exactGuestAdminPage.json()).toEqual({
            resources: [],
            nextCursor: null,
            viewer: { manageCredentials: false, offerOwnCredential: false },
        });

        const unrelatedPage = await post("/v1/teams/credential-resources/entitled/list", unrelated.id, { teamId: team.id });
        expect(unrelatedPage.statusCode, unrelatedPage.body).toBe(200);
        expect(unrelatedPage.json()).toEqual({ resources: [], nextCursor: null });

        const readiness = await get(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=readiness`, custodian.id,
        );
        expect(readiness.statusCode, readiness.body).toBe(200);
        const census = await get(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=census`, custodian.id,
        );
        expect(census.statusCode, census.body).toBe(200);
        const rows = census.json().recipients as ReadonlyArray<{ readiness: string }>;
        const pending = rows.filter(row => row.readiness !== 'ready').length;
        expect(pending).toBeGreaterThan(0);
        expect(readiness.json()).toEqual({ status: 'not_ready', reason: 'preparation_pending', counts: { pending } });

        // Cross the existing census page boundary: the observation must count
        // every entitled recipient, not just the first transport page.
        for (let index = 0; index < 101; index += 1) {
            const account = await createAccount();
            const membership = await db.teamMembership.create({ data: {
                id: `zz-parity-page-${index.toString().padStart(3, '0')}`,
                teamId: team.id, accountId: account.id, role: 'member',
            } });
            await db.teamCredentialMemberGrant.create({ data: {
                resourceId: resource.id, teamMembershipId: membership.id, deliveryMode: 'direct',
            } });
        }
        const pagedReadiness = await get(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=readiness`, custodian.id,
        );
        expect(pagedReadiness.statusCode, pagedReadiness.body).toBe(200);
        expect(pagedReadiness.json()).toEqual({
            status: 'not_ready', reason: 'preparation_pending', counts: { pending: pending + 101 },
        });
        const emptyAudience = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: 'No direct recipients',
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify(source), directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: sourceVersion }),
        } });
        const emptyReadiness = await get(
            `/v2/teams/${team.id}/credential-resources/${emptyAudience.id}/direct-material?view=readiness`, custodian.id,
        );
        expect(emptyReadiness.statusCode, emptyReadiness.body).toBe(200);
        expect(emptyReadiness.json()).toEqual({ status: 'ready', reason: null, counts: { pending: 0 } });

        await db.team.update({
            where: { id: team.id },
            data: { authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "email_password" }],
            } },
        });
        const unqualifiedPreparation = await get(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=census`,
            custodian.id,
        );
        expect({ status: unqualifiedPreparation.statusCode, body: unqualifiedPreparation.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const unqualifiedReadiness = await get(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=readiness`, custodian.id,
        );
        expect({ status: unqualifiedReadiness.statusCode, body: unqualifiedReadiness.json() }).toEqual({
            status: 403, body: { error: 'team_authentication_required' },
        });
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: null } });

        await db.teamMembership.delete({ where: { id: custodianMembership.id } });
        await db.accountChange.deleteMany({
            where: { accountId: custodian.id, kind: "account", entityId: TEAM_CHANGE_ENTITY_ID },
        });
        const beforeDepartedSourceChange = await db.account.findUniqueOrThrow({
            where: { id: custodian.id }, select: { seq: true },
        });
        await inTx(tx => recordConnectedServiceAccountProfileChange({ tx, accountId: custodian.id, service }));
        const departedSourceChanges = await db.accountChange.findMany({
            where: { accountId: custodian.id, kind: "account", cursor: { gt: beforeDepartedSourceChange.seq } },
            select: { entityId: true },
        });
        expect(departedSourceChanges).toEqual([{ entityId: `connected-service-source:${service.pluginId}/${service.localId}` }]);
        const departedCustodianPage = await post(
            "/v1/teams/credential-resources/list",
            custodian.id,
            { teamId: team.id },
        );
        expect({ status: departedCustodianPage.statusCode, body: departedCustodianPage.json() }).toEqual({
            status: 404,
            body: { error: "not_found_or_not_visible" },
        });
        const departedSourcePage = await post(
            "/v1/teams/credential-resources/source-resources/list",
            custodian.id,
            { source: { v: 1, kind: "connected_pool", target: source.target } },
        );
        expect(departedSourcePage.statusCode, departedSourcePage.body).toBe(200);
        expect(departedSourcePage.json().resources.find((item: { id: string }) => item.id === resource.id)).toMatchObject({
            id: resource.id,
            capabilities: {
                manageAudience: false,
                managePolicy: false,
                manageLimits: false,
                updateBrokerPlacement: false,
                narrowDisclosure: true,
                refreshDirectMaterial: false,
                disable: true,
                enable: false,
                delete: true,
            },
        });
        expect(departedSourcePage.body).not.toContain(team.id);
        expect(departedSourcePage.body).not.toContain(source.poolIncarnation);
        const departedPreparation = await get(
            `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=census`,
            custodian.id,
        );
        expect({ status: departedPreparation.statusCode, body: departedPreparation.json() }).toEqual({
            status: 400,
            body: { error: "source_owner_required" },
        });
        const unavailableAfterCustodianDeparture = await post(
            "/v1/teams/credential-resources/entitled/list",
            recipient.id,
            { teamId: team.id },
        );
        expect(unavailableAfterCustodianDeparture.statusCode, unavailableAfterCustodianDeparture.body).toBe(200);
        expect(unavailableAfterCustodianDeparture.json().resources).toContainEqual(expect.objectContaining({
            id: resource.id,
            readiness: { kind: "source_unavailable" },
        }));
        await db.team.update({
            where: { id: team.id },
            data: { authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "email_password" }],
            } },
        });
        const evidence = [{ kind: "home_method", methodId: "email_password" }] as const;
        const deniedList = await post("/v1/teams/credential-resources/list", manager.id, { teamId: team.id });
        expect({ status: deniedList.statusCode, body: deniedList.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const qualifiedCatalog = await post(
            "/v1/teams/credential-resources/entitled/list",
            recipient.id,
            { teamId: team.id },
            evidence,
        );
        expect(qualifiedCatalog.statusCode, qualifiedCatalog.body).toBe(200);
        expect(qualifiedCatalog.json().resources).toContainEqual(expect.objectContaining({ id: resource.id }));

        // Revoking this one resource removes exactly that row. Independent
        // brokered grants and the still-granted corrupt sibling remain visible;
        // one resource's audience mutation cannot revoke sibling resources.
        await db.teamCredentialMemberGrant.delete({
            where: { resourceId_teamMembershipId: { resourceId: resource.id, teamMembershipId: recipientMembership.id } },
        });
        const revokedCatalog = await post(
            "/v1/teams/credential-resources/entitled/list",
            recipient.id,
            { teamId: team.id },
            evidence,
        );
        expect(revokedCatalog.statusCode, revokedCatalog.body).toBe(200);
        const revokedResourceIds = revokedCatalog.json().resources.map((item: { id: string }) => item.id);
        expect(revokedResourceIds).toHaveLength(3);
        expect(revokedResourceIds).toEqual(expect.arrayContaining([
            "catalog-brokered-account-resource",
            "catalog-brokered-pool-resource",
            "catalog-corrupt-resource",
        ]));

        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 99 } } });
        const unavailable = await post("/v1/teams/credential-resources/list", manager.id, { teamId: team.id }, evidence);
        expect({ status: unavailable.statusCode, body: unavailable.json() }).toEqual({
            status: 503,
            body: { error: "team_authentication_policy_unavailable" },
        });
        const unavailableMutation = await post("/v1/teams/credential-resources/update", manager.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            displayName: plainPrivateLabel("Must remain unchanged while policy is unavailable"),
        }, evidence);
        expect({ status: unavailableMutation.statusCode, body: unavailableMutation.json() }).toEqual({
            status: 503,
            body: { error: "team_authentication_policy_unavailable" },
        });
        expect(await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } }))
            .toMatchObject({ displayName: "Current shared source", revision: resource.revision });

        await db.team.update({
            where: { id: team.id },
            data: { authenticationPolicy: {
                v: 1,
                mode: "restricted",
                accepted: [{ kind: "home_method", methodId: "email_password" }],
            } },
        });
        const detail = await post("/v1/teams/credential-resources/get", custodian.id, { resourceId: resource.id }, evidence);
        expect({ status: detail.statusCode, body: detail.json() }).toEqual({
            status: 404, body: { error: "not_found_or_not_visible" },
        });
        const seqBeforeWithdrawal = (await db.account.findUniqueOrThrow({ where: { id: custodian.id } })).seq;
        const deniedUpdate = await post("/v1/teams/credential-resources/update", manager.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            displayName: plainPrivateLabel("Must not change"),
        });
        expect({ status: deniedUpdate.statusCode, body: deniedUpdate.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const deniedActivity = await post("/v1/teams/credential-resources/activity/list", manager.id, {
            resourceId: resource.id,
        });
        expect({ status: deniedActivity.statusCode, body: deniedActivity.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        const deniedLimitUpsert = await post("/v1/teams/credential-resources/limits/upsert", manager.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
            limit: {
                subjectKind: "resource",
                subjectId: "",
                period: "day",
                metric: "inference_requests",
                maximum: "1",
                enabled: true,
            },
        });
        expect({ status: deniedLimitUpsert.statusCode, body: deniedLimitUpsert.json() }).toEqual({
            status: 403,
            body: { error: "team_authentication_required" },
        });
        expect(await db.teamCredentialUsageLimit.count({ where: { resourceId: resource.id } })).toBe(0);
        expect(await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } }))
            .toMatchObject({ displayName: "Current shared source", revision: resource.revision });
        const withdrawn = await post("/v1/teams/credential-resources/delete", custodian.id, {
            resourceId: resource.id,
            expectedRevision: resource.revision,
        });
        expect({ status: withdrawn.statusCode, body: withdrawn.json() }).toEqual({
            status: 200,
            body: { resourceId: resource.id, revision: resource.revision },
        });
        expect((await db.account.findUniqueOrThrow({ where: { id: custodian.id } })).seq)
            .toBeGreaterThan(seqBeforeWithdrawal);
    });

    // Child 06 L10D-R13 and row invariants (:94, :372): preparation is a
    // missing/stale census and an upsert of the same logical tuple is
    // idempotent. Delivery changes refresh material readers without asking
    // the source custodian to census its already-known mutation again.
    it("publishes changed direct material to its readers without creating source-authority census demand", async () => {
        const custodian = await createAccount();
        const recipient = await createAccount();
        const team = await db.team.create({ data: { name: "Direct publication" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const recipientMembership = await db.teamMembership.create({ data: {
            teamId: team.id, accountId: recipient.id, role: "member",
        } });
        const service = { pluginId: "example.accounts", localId: "direct-publication" };
        const sourceAccount = { service, accountId: "direct-publication-source" };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: custodian.id,
            servicePluginId: service.pluginId,
            serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            connectedAccountId: sourceAccount.accountId,
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(sourceAccount),
            authenticationModeId: "api-key",
            token: Buffer.from("direct-publication-source-secret"),
            metadata: {
                v: 4,
                storage: "stored_envelope_v1",
                credentialRevision: "csr_bbbbbbbbbbbbbbbbbbbbbbbb",
                directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
                contributionContractVersion: "resource-routes-fixture-v1",
                values: { scopes: [] },
            },
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Direct publication",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "connected_account",
                target: { kind: "account", account: sourceAccount },
                credentialIncarnation: credential.id,
            }),
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: "direct" } },
        } });
        const sourceMember = { kind: "connected_account" as const, service, connectedAccountId: sourceAccount.accountId };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const currentness = await inTx(tx => resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
            deliveryMode: 'direct',
            custodianAccountId: custodian.id,
            source: JSON.parse((resource.sourceBindingJson)),
            sourceMemberKey,
        }));
        if (currentness.status !== "current" || currentness.sourceVersion === null) {
            throw new Error(`expected a current direct source, received ${JSON.stringify(currentness)}`);
        }
        const sourceVersion = currentness.sourceVersion;
        const directMaterialPath = `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`;
        const preparation = async () => {
            const response = await get(
                `${directMaterialPath}?view=preparation&sourceMemberKey=${encodeURIComponent(sourceMemberKey)}`,
                custodian.id,
            );
            expect(response.statusCode, response.body).toBe(200);
            return response.json() as { recipients: Array<Record<string, unknown>> };
        };
        const upload = async (token: string, expectedStoredSourceVersion: string | null) => {
            const stored = createTeamCredentialDirectMaterialStoredV1({
                recipientMode: "plain",
                payload: {
                    v: 1,
                    domain: "happier.team-credential-direct-material",
                    homeServerIdentityId: "home",
                    teamId: team.id,
                    resourceId: resource.id,
                    resourceRevision: resource.revision,
                    recipientAccountId: recipient.id,
                    sourceMember,
                    sourceVersion,
                    material: {
                        kind: "qualified_connected_account",
                        credential: { v: 1, values: { token } },
                        configuration: null,
                        authenticationModeId: "api-key",
                    },
                },
            });
            return await app.inject({
                method: "PUT",
                url: directMaterialPath,
                headers: { "x-test-user-id": custodian.id },
                payload: { items: [{
                    recipientAccountId: recipient.id,
                    sourceMemberKey,
                    sourceVersion,
                    expectedPublishedSourceVersion: expectedStoredSourceVersion,
                    recipientMode: "plain",
                    recipientContentPublicKeyFingerprint: null,
                    stored,
                    expectedResourceRevision: resource.revision,
                    expectedStoredSourceVersion,
                }] },
            });
        };
        const materialWakes = () => db.accountChange.findMany({
            where: { accountId: { in: [custodian.id, recipient.id] }, kind: "account", entityId: "team-credential-material" },
            select: { accountId: true },
        });
        const authorityWakeCount = () => db.accountChange.count({
            where: { accountId: custodian.id, kind: "account", entityId: TEAM_CHANGE_ENTITY_ID },
        });
        const clearWakes = () => db.accountChange.deleteMany({
            where: { accountId: { in: [custodian.id, recipient.id] } },
        });

        expect((await preparation()).recipients).toEqual([expect.objectContaining({
            recipientAccountId: recipient.id,
            expectedStoredSourceVersion: null,
            storedTupleCurrent: false,
        })]);
        await clearWakes();
        const first = await upload("first-token", null);
        expect(first.statusCode, first.body).toBe(200);
        expect(first.json().results).toEqual([expect.objectContaining({ status: "stored", sourceVersion })]);
        await expect(authorityWakeCount()).resolves.toBe(0);
        expect((await materialWakes()).map(row => row.accountId).sort()).toEqual([custodian.id, recipient.id].sort());
        const storedAfterFirst = await db.teamCredentialRecipientMaterial.findFirstOrThrow({
            where: { resourceId: resource.id, recipientAccountId: recipient.id },
        });
        expect((await preparation()).recipients).toEqual([expect.objectContaining({
            recipientAccountId: recipient.id,
            expectedStoredSourceVersion: sourceVersion,
            storedTupleCurrent: true,
        })]);

        await clearWakes();
        const repeated = await upload("repeated-token", sourceVersion);
        expect(repeated.statusCode, repeated.body).toBe(200);
        expect(repeated.json().results).toEqual([expect.objectContaining({ status: "stored", sourceVersion })]);
        await expect(materialWakes()).resolves.toEqual([]);
        await expect(authorityWakeCount()).resolves.toBe(0);
        const storedAfterRepeat = await db.teamCredentialRecipientMaterial.findFirstOrThrow({
            where: { resourceId: resource.id, recipientAccountId: recipient.id },
        });
        expect(Buffer.from(storedAfterRepeat.storedMaterial).equals(Buffer.from(storedAfterFirst.storedMaterial))).toBe(true);
        const withdraw = () => app.inject({
            method: "DELETE", url: directMaterialPath, headers: { "x-test-user-id": custodian.id },
            payload: { sourceMemberKey, expectedResourceRevision: resource.revision, expectedPublishedSourceVersion: sourceVersion },
        });
        const withdrawn = await withdraw();
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        await expect(authorityWakeCount()).resolves.toBe(0);
        expect((await materialWakes()).map(row => row.accountId).sort()).toEqual([custodian.id, recipient.id].sort());
        await expect(db.teamCredentialRecipientMaterial.count({ where: { resourceId: resource.id } })).resolves.toBe(0);
        expect((await preparation()).recipients).toEqual([expect.objectContaining({ storedTupleCurrent: false })]);
        await clearWakes();
        expect((await withdraw()).statusCode).toBe(200);
        await expect(materialWakes()).resolves.toEqual([]);
        await expect(authorityWakeCount()).resolves.toBe(0);
        // A subsequent delivery must not replace a pending authority fact.
        await inTx(tx => publishTeamChangedInTx(tx, { teamId: team.id }));
        expect((await upload("restored-token", null)).statusCode).toBe(200);
        const feed = await get('/v2/changes?after=0', recipient.id);
        expect(feed.statusCode, feed.body).toBe(200);
        const page = ChangesResponseSchema.parse(feed.json());
        expect(page.changes.map(change => change.entityId).sort()).toEqual(["team-credential-material", TEAM_CHANGE_ENTITY_ID].sort());
        expect(page.nextCursor).toBe((await db.account.findUniqueOrThrow({ where: { id: recipient.id } })).seq);

        for (const url of ["https://api.happier.dev", "https://api-alpha.happier.dev"]) {
            // Withdraw on the own Home first so both Cloud addresses see an unpublished source.
            expect((await withdraw()).statusCode).toBe(200);
            await clearWakes();
            const before = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
            vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", url);
            try {
                const refused = await upload("synthetic-cloud-token", null);
                expect.soft(refused.statusCode, url).toBe(200);
                expect.soft(refused.json(), url).toEqual({ results: [{
                    status: "unavailable", recipientAccountId: recipient.id, sourceMemberKey, reason: "broker_operation_unavailable",
                }] });
                await expect.soft(db.teamCredentialRecipientMaterial.count({ where: { resourceId: resource.id } })).resolves.toBe(0);
                await expect.soft(db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } }))
                    .resolves.toEqual(before);
                await expect.soft(materialWakes()).resolves.toEqual([]);
            } finally {
                vi.unstubAllEnvs();
            }
        }
    });
});
