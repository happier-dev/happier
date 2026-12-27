import { installationXWingPublicKeyFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it, beforeEach, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import tweetnacl from "tweetnacl";
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createConnectedAccountEstablishedRuntimeOwner, type QualifiedConnectedAccountMaterialSnapshot,
    type ConnectedAccountEstablishedRuntimeRegistry, type ConnectedAccountEstablishedReadScope } from "@happier-dev/cli-common/connectedAccounts";
import { PluginConnectedAccountDescriptorContributionV2Schema } from "@happier-dev/protocol/connect/plugin-connected-account-authentication-v2";
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from "@happier-dev/protocol/connect/qualified-connected-account-projections";
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from "@happier-dev/protocol/connect/qualifiedConnectedAccountsV4";
import { openQualifiedConnectedAccountContentEnvelope, sealQualifiedConnectedAccountContentEnvelope } from "@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope";
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from "@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4";
import {
    TeamCredentialDirectMaterialPreparationResponseV1Schema,
    TeamCredentialDirectMaterialUpsertResponseV1Schema,
    TeamCredentialDirectMaterialCensusOutputV1Schema,
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    type TeamCredentialSourceBindingV1,
    type TeamCredentialSourceMemberV1,
    type TeamCredentialDirectMaterialPreparationResponseV1,
    type TeamCredentialDirectMaterialUpsertRequestV1,
} from "@happier-dev/protocol/teams";
import { mutateQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { createServiceAccountTokenIdentityFields } from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";

import {
    computeTeamCredentialSourceMemberKeyV1,
    createTeamCredentialDirectMaterialStoredV1,
    encodeSessionTeamCredentialSlotKeyV1,
} from "@happier-dev/protocol/teams";
import type {
    TeamCredentialDirectMaterialOpenRequestV1,
    TeamCredentialDirectMaterialPayloadV1,
} from "@happier-dev/protocol/teams";
import type { ProviderConnectionId } from "@happier-dev/protocol/providers/ids";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { auth } from '@/app/auth/auth';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { prepareCurrentE2eePrivateLabelForAccount, prepareE2eePrivateLabelForAccount, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { EXECUTION_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { executeAdmittedHomeDomainAction } from '@/app/api/routes/actions/executeAdmittedHomeDomainAction';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { registerTeamCredentialResourceRoutes } from "./registerTeamCredentialResourceRoutes";
import { upsertTeamCredentialRecipientMaterialInTx } from "./recipientMaterial";
import * as installationStore from '../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

type DirectMaterialOpen = (input: Readonly<{
    teamId?: string;
    signal?: AbortSignal;
}> & TeamCredentialDirectMaterialOpenRequestV1) => Promise<
    | Readonly<{ ok: true; payload: TeamCredentialDirectMaterialPayloadV1 }>
    | Readonly<{ ok: false; reason: string }>
>;

type DirectMaterialClient = Readonly<{ open: DirectMaterialOpen }>;

async function importTestModule<T>(specifier: string): Promise<T> {
    // This composed integration deliberately crosses workspace source roots at
    // runtime. Keep the server typecheck rooted locally while Vitest exercises
    // the real CLI consumer, matching the existing SDK integration harness.
    return import(specifier) as Promise<T>;
}

describe("Team credential direct material consumed boundary (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "team-credential-direct-consumer-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
    }, 180_000);

    afterAll(async () => harness.close());

    it('creates a Direct Provider apiKey offer for Plain and E2EE members from authored and pre-sealed labels', async () => {
        const authorSecret = tweetnacl.randomBytes(32);
        const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
        const { id: authorId } = await db.account.create({ data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(authorSecret)) } });
        await enrollE2eeFixtureAccount(authorId, authorSecret);
        const author = await db.account.findUniqueOrThrow({ where: { id: authorId } });
        const plain = await db.account.create({ data: { encryptionMode: 'plain' } });
        const encrypted = await createEnrolledE2eeFixtureAccount();
        const team = await db.team.create({ data: { name: 'Mixed-mode Direct offer' } });
        const [, plainMember, encryptedMember] = await Promise.all([author, plain, encrypted].map((account, index) =>
            db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: index === 0 ? 'owner' : 'member' } })));
        const token = await auth.createToken(author.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const signingKey = tweetnacl.sign.keyPair();
        const installationId = crypto.randomUUID();
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: author.id, metadata: 'encrypted-test-metadata', active: true,
            installationId, installationPublicKey: new Uint8Array(signingKey.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(signingKey.publicKey),
        } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const requests: string[] = [];
        const signedRequests: string[] = [];
        app.addHook('onResponse', async (request, reply) => {
            const route = `${request.routeOptions.url}:${reply.statusCode}`;
            requests.push(route);
            if (request.externalActionExecutionAuthorized) signedRequests.push(route);
        });
        registerAccountEncryptionRoutes(app);
        registerPrivateLabelRecipientCensusRoute(app);
        registerTeamCredentialResourceRoutes(app);
        kvRoutes(app);
        // The Home carries an Action out itself for a remote MCP client; this is that step after its admission.
        app.post<{ Body: { actionId: ActionId; input: unknown } }>('/test/home-action', { preHandler: app.authenticate }, async (request, reply) =>
            await reply.send(await executeAdmittedHomeDomainAction(app, request, request.body.actionId, request.body.input,
                { encryptionMode: 'e2ee', signal: new AbortController().signal })));
        const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            const { createAccountServerActionDeps } = await importTestModule<{
                createAccountServerActionDeps(input: Readonly<{
                    token: string;
                    credentials: { token: string; encryption: { type: 'dataKey'; machineKey: Uint8Array; publicKey: Uint8Array; contentRoot: Uint8Array } };
                    serverId: string;
                    serverHttpBaseUrl: string;
                    serverIdentityId: string;
                    externalActionMachineRequestPrivateKey: Uint8Array;
                    externalActionMachineInstallationId: string;
                }>): ActionExecutorDeps;
            }>('../../../../../cli/src/api/accountServerActionDeps');
            const { requesterActionContext } = await importTestModule<{ requesterActionContext: symbol }>(
                '../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext');
            const serverIdentityId = await getOrCreateServerIdentityId(process.env);
            const credentials = { token, encryption: { type: 'dataKey' as const, machineKey, publicKey, contentRoot: deriveAccountContentRootV2(authorSecret) } };
            const executor = createActionExecutor(createAccountServerActionDeps({
                token, credentials, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl,
                externalActionMachineRequestPrivateKey: signingKey.secretKey,
                externalActionMachineInstallationId: installationId,
            }));
            const authoredId = crypto.randomUUID();
            const sealedId = crypto.randomUUID();
            const label = 'Direct Provider credential';
            const draft = {
                teamId: team.id, source: { v: 1, kind: 'provider_connection', connectionId: 'connection',
                    connectionSecurityFingerprint: 'connection-security:v1:test', credentialSlotId: 'apiKey' },
                deliveryPolicy: { preferredAllowedModes: ['direct'] }, sessionUsePolicy: 'team_context_required',
                brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: null,
                groupGrants: [], usageLimits: [], memberGrants: [plainMember!, encryptedMember!]
                    .map(member => ({ teamMembershipId: member.id, allowedRoutes: ['direct'] })),
            };
            const create = async (resourceId: string, displayName: unknown) => {
                const actionId = 'teams.credentials.create';
                const input = { ...draft, resourceId, displayName };
                const target = { kind: 'machine' as const, machineId: machine.id };
                const requestId = crypto.randomUUID();
                const root = await auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId, accountId: author.id, authentication: { kind: 'account', tokenEpoch: author.tokenEpoch },
                    actionId, machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
                }, { input });
                // Supply the admitted requester's in-process custody at the daemon ingress boundary.
                const requesterAccountProjection = {
                    accountId: author.id, serverId: serverIdentityId, accountEncryptionMode: 'e2ee' as const, isCurrent: async () => true,
                };
                Object.defineProperty(requesterAccountProjection, requesterActionContext, {
                    value: { accountSettingsContext: {}, savedSecretOperationContext: { credentials, serverHttpBaseUrl } },
                });
                return await executor.execute(actionId, input, { surface: 'agent', bypassApprovals: true,
                    actionRequestId: requestId, externalActionTarget: target, externalActionContinuation: true,
                    externalActionExecutionAuthorization: { ...root, requesterAccountProjection },
                });
            };
            const authored = await create(authoredId, label);
            const sealed = await create(sealedId, await prepareCurrentE2eePrivateLabelForAccount(author.id,
                teamCredentialDisplayNamePrivateLabelBindingV1(sealedId), label, { teamIds: [team.id] }));
            // Every request above carried the sharer's own signed Action, including those that kept their record.
            // Only the daemon's own check of the Account's current keys goes out under its sign-in.
            const withoutKeyChecks = (routes: readonly string[]) => routes.filter(route => !route.startsWith('/v1/account/encryption/currentness'));
            expect(withoutKeyChecks(signedRequests)).toEqual(withoutKeyChecks(requests));
            const withoutRecord = (routes: readonly string[]) => routes.filter(route => !route.startsWith('/v1/kv')
                && !route.startsWith('/v1/account/encryption/currentness'));
            const record = await db.userKVStore.findFirst({ where: { accountId: author.id, key: TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } });
            expect(record?.value, JSON.stringify({ authored, requests })).toBeTruthy();
            expect(Buffer.from(record!.value!).toString('utf8')).not.toContain('apiKey');
            expect({ authored, sealed, requests: withoutRecord(requests) }, JSON.stringify(authored)).toMatchObject({
                authored: { ok: true, result: { id: authoredId, memberGrants: expect.arrayContaining(draft.memberGrants) } },
                sealed: { ok: true, result: { id: sealedId, memberGrants: expect.arrayContaining(draft.memberGrants) } },
                requests: ['/v1/account/private-labels/recipient-census:200',
                    '/v1/teams/credential-resources/create:200', '/v1/teams/credential-resources/create:200'],
            });
            const homeOnlyId = crypto.randomUUID();
            const homeOnly = await app.inject({ method: 'POST', url: '/test/home-action', headers: { authorization: `Bearer ${token}` },
                payload: { actionId: 'teams.credentials.create', input: { ...draft, resourceId: homeOnlyId,
                    displayName: await prepareCurrentE2eePrivateLabelForAccount(author.id,
                        teamCredentialDisplayNamePrivateLabelBindingV1(homeOnlyId), label, { teamIds: [team.id] }) } } });
            expect(homeOnly.json()).toMatchObject({ ok: false, errorCode: 'share_again_required',
                details: { resourceId: homeOnlyId, actionId: 'teams.credentials.update' } });
            expect(await db.teamCredentialResource.count({ where: { id: homeOnlyId } })).toBe(1);
            requests.length = 0;
            signedRequests.length = 0;
            const unready = await db.account.create({ data: { encryptionMode: 'e2ee' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: unready.id, role: 'member' } });
            const refusedAuthoredId = crypto.randomUUID();
            const refusedSealedId = crypto.randomUUID();
            const refusedAuthored = await create(refusedAuthoredId, label);
            const refusedSealed = await create(refusedSealedId, await prepareE2eePrivateLabelForAccount(author.id,
                teamCredentialDisplayNamePrivateLabelBindingV1(refusedSealedId), label, { teamIds: [team.id] }));
            expect({ refusedAuthored, refusedSealed, requests: withoutRecord(requests) }).toMatchObject({
                refusedAuthored: { ok: false, errorCode: 'recipient_key_unavailable' },
                refusedSealed: { ok: false, errorCode: 'invalid_resource_input' },
                requests: ['/v1/account/private-labels/recipient-census:200', '/v1/teams/credential-resources/create:400'],
            });
            expect(withoutKeyChecks(signedRequests)).toEqual(withoutKeyChecks(requests));
            expect(await db.teamCredentialResource.count({ where: { id: { in: [refusedAuthoredId, refusedSealedId] } } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it.each(["legacy", "dataKey"] as const)("keeps two %s E2EE recipients ready across runtime occurrences and opens rotated Connected Account material", async credentialKind => {
        const identities = (credentialKind === "legacy" ? [7, 9] : [17, 19]).map(value => {
            const seed = new Uint8Array(32).fill(value);
            const signing = tweetnacl.sign.keyPair.fromSeed(seed);
            const machineKey = credentialKind === "legacy" ? deriveAccountMachineKeyFromRecoverySecret(seed) : seed;
            const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
            const encryption = credentialKind === "legacy" ? { type: "legacy" as const, secret: seed }
                : { type: "dataKey" as const, machineKey, publicKey: contentPublicKey, contentRoot: deriveAccountContentRootV2(seed) };
            return { seed, encryption, signing, contentPublicKey, signature: signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey,
            }) };
        });
        const accounts = await Promise.all(identities.map(identity => db.account.create({ data: {
            encryptionMode: "e2ee", publicKey: Buffer.from(identity.signing.publicKey).toString("hex"),
            contentPublicKey: Buffer.from(identity.contentPublicKey), contentPublicKeySig: Buffer.from(identity.signature),
        } })));
        // A member receives a copy only for the current key its Account enrolled.
        for (const [index, account] of accounts.entries()) await enrollE2eeFixtureAccount(account.id, identities[index]!.seed);
        const custodian = await db.account.findUniqueOrThrow({ where: { id: accounts[0]!.id } });
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: custodian.accountScopedWriteV2At?.getTime() ?? null });
        const recipient = accounts[1]!;
        const team = await db.team.create({ data: { name: "Reconciled direct team" } });
        await Promise.all(accounts.map((account, index) => db.teamMembership.create({ data: {
            teamId: team.id, accountId: account.id, role: index === 0 ? "owner" : "member",
        } })));
        const account = { service: { pluginId: "example.accounts", localId: "service" }, accountId: "source" };
        let revision: string | null = null;
        const cryptoMaterial = { ...identities[0]!.encryption, contentRoot: deriveAccountContentRootV2(identities[0]!.seed) };
        async function writeSource(value: string) {
            const content = sealQualifiedConnectedAccountContentEnvelope({ writePolicy, kind: "credential", accountMode: "e2ee",
                material: cryptoMaterial, payload: { v: 1, values: { token: value } },
                randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) });
            const result = await mutateQualifiedConnectedServiceCredential({ accountId: custodian.id, ref: account,
                authenticationModeId: "api-key", content, metadata: { scopes: [], kind: "token" },
                expectedCredentialRevision: revision, ...(revision ? { expectedConfigurationRevision: null } : {}) });
            if (result.status !== "written") throw new Error(`Source fixture write failed: ${result.status}`);
            revision = result.credentialRevision;
        }
        await writeSource("initial");
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: {
            accountId: custodian.id, ...createServiceAccountTokenIdentityFields({ ref: account, authenticationModeId: "api-key" }),
        } });
        const source = { v: 1 as const, kind: "connected_account" as const,
            target: { kind: "account" as const, account }, credentialIncarnation: credential.id };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: "Reconciled Connected Account",
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed",
            allMembersDeliveryMode: "direct", sourceBindingJson: JSON.stringify(source),
        } });
        const sourceMember = { kind: "connected_account" as const, service: account.service, connectedAccountId: account.accountId };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        type Snapshot = Readonly<{ currentness: Readonly<{ sourceMember: TeamCredentialSourceMemberV1;
            sourceVersion: string; isCurrent(): Promise<boolean> }>; material: TeamCredentialDirectMaterialPayloadV1["material"] }>;
        const { createConnectedAccountTeamCredentialSourceSnapshot } = await importTestModule<{
            createConnectedAccountTeamCredentialSourceSnapshot(input: Readonly<{
                source: Extract<TeamCredentialSourceBindingV1, { kind: "connected_account" }>;
                material: QualifiedConnectedAccountMaterialSnapshot; authenticationKind: "manual";
                isPersistedSourceCurrent(): boolean;
            }>): Snapshot | null;
        }>("../../../../../cli/src/providers/broker/teamCredentialSourceSnapshot");
        const { plainShareAdmission } = await importTestModule<{ plainShareAdmission(): unknown }>(
            "../../../../../cli/src/providers/broker/teamCredentialShareAdmission.testkit");
        const { reconcileTeamCredentialDirectMaterial } = await importTestModule<{
            reconcileTeamCredentialDirectMaterial(input: Readonly<{
                shareAdmission: unknown;
                teamId: string; resourceId: string; sourceMemberKey: string;
                fetchPreparation(): Promise<TeamCredentialDirectMaterialPreparationResponseV1>;
                resolveSourceSnapshot(): Promise<Snapshot | null>;
                upsert(body: TeamCredentialDirectMaterialUpsertRequestV1): Promise<
                    ReturnType<typeof TeamCredentialDirectMaterialUpsertResponseV1Schema.parse>>;
                withdrawPublication(body: unknown): Promise<Readonly<{ ok: boolean }>>;
            }>): Promise<Readonly<{ ok: boolean; prepared: number; reason?: string }>>;
        }>("../../../../../cli/src/daemon/connectedServices/directMaterial/reconcileTeamCredentialDirectMaterial");
        const session = await db.session.create({ data: {
            accountId: recipient.id, tag: `reconciled-direct-${crypto.randomUUID()}`, metadata: "{}", encryptionMode: "e2ee",
            currentStorageState: "hosted", metadataLayoutVersion: 1, agentState: null, active: true,
        } });
        const purpose = { consumer: { pluginId: "example.agent", localId: "runtime" }, purpose: "model-request" };
        await db.sessionTeamCredentialBinding.create({ data: {
            sessionId: session.id, slotKind: "connected_service_purpose:direct",
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: "connected_service_purpose", purpose })),
            resourceId: resource.id, resourceRevision: resource.revision,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team', sessionId: session.id, teamId: team.id, accessLevel: "edit",
            canApprovePermissions: false, effectiveAt: new Date() } });
        const worker = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            metadata: "{}", active: true, accessClass: "full", installationId: crypto.randomUUID(),
            installationPublicKey: Uint8Array.from(tweetnacl.sign.keyPair().publicKey),
        } });
        await db.machineGrant.create({ data: { principalKind: "account", machineId: worker.id, accountId: recipient.id,
            accessLevel: "view", accessClass: "full", createdByAccountId: custodian.id } });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const slot = { kind: "connected_service_purpose", purpose } as const;
        const selection = { teamId: team.id, resourceRevision: resource.revision,
            use: { resourceId: resource.id, slot, disclosedMember: account } };
        const app = createAuthenticatedTestApp();
        app.addHook("onRequest", async (request: FastifyRequest) => {
            request.headers["x-test-user-id"] = request.headers.authorization === "Bearer custodian" ? custodian.id : recipient.id;
            request.authTokenEpoch = request.headers.authorization === "Bearer custodian" ? custodian.tokenEpoch : recipient.tokenEpoch;
            if (request.headers.authorization === "Bearer other-computer") {
                request.authOtherComputer = { v: 1, machineId: worker.id };
            }
        });
        registerTeamCredentialResourceRoutes(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const address = app.server.address();
            if (!address || typeof address === "string") throw new Error("expected TCP test address");
            const serverUrl = `http://127.0.0.1:${address.port}`;
            const url = `${serverUrl}/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`;
            const headers = { Authorization: "Bearer custodian", "Content-Type": "application/json" };
            const { createRequesterTeamCredentialDirectMaterialClient } = await importTestModule<{
                createRequesterTeamCredentialDirectMaterialClient(input: Readonly<{
                    credentials: Readonly<{ token: string; encryption: typeof identities[number]["encryption"] | null }>;
                    serverHttpBaseUrl: string; readAccountEncryptionMode(): Promise<"e2ee" | "plain" | "unknown">;
                }>): DirectMaterialClient;
            }>("../../../../../cli/src/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient");
            const client = createRequesterTeamCredentialDirectMaterialClient({
                credentials: { token: "recipient", encryption: identities[1]!.encryption }, serverHttpBaseUrl: serverUrl,
                readAccountEncryptionMode: async () => "e2ee" });
            async function signedStart(parentSessionId?: string, expiresAt = Date.now() + 60_000, requester = recipient) {
                const requestId = crypto.randomUUID();
                const machineId = worker.id;
                const target = parentSessionId ? { kind: "session" as const, sessionId: parentSessionId } : { kind: "machine" as const, machineId };
                const authorization = await auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId, accountId: requester.id, authentication: { kind: "account", tokenEpoch: requester.tokenEpoch },
                    actionId: EXECUTION_RUN_START_ACTION_ID_V1, machineId, target, requestId, requestEnvelopeDigest: "a".repeat(43),
                    requesterRunTeamCredential: { selection, expiresAt },
                });
                return {
                    teamId: team.id, ...selection.use,
                    consumer: { kind: "execution_run" as const, executionRunId: deriveExecutionRunIdFromActionRequestId(requestId),
                        workerMachineId: machineId },
                    requesterRunStart: { token: authorization.token, installationId: authorization.binding.installationId },
                };
            }
            await expect(signedStart(undefined, undefined, custodian)).rejects.toMatchObject({ code: "credential_scope_denied" });
            const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse({ id: account.service.localId, title: "Source",
                authentication: { defaultModeId: "api-key", modes: [{ id: "api-key", kind: "manual", fields: [],
                    outcomeReconciliation: "none", directExport: { contractVersion: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1 } }] } });
            type Registry = NonNullable<ConnectedAccountEstablishedRuntimeRegistry["connectedAccountContributions"]>;
            const { createConnectedAccountContributionRegistry } = await importTestModule<{
                createConnectedAccountContributionRegistry(input: Readonly<{
                    descriptors: readonly Readonly<{ pluginId: string; definition: typeof descriptor }>[];
                    activateOnDemand(): Promise<void>; readRegistrations(): readonly never[];
                    readPluginOccurrenceId(): string; readPluginSourceCustody(): Readonly<{ kind: "bundled_first_party";
                        packagedRuntime: Readonly<{ kind: "source_declaration"; packageName: string }> }>;
                    isPluginOccurrenceCurrent(pluginId: string, occurrenceId: string): boolean;
                }>): Registry;
            }>("../../../../../cli/src/plugins/runtime/connectedAccounts/contributionRegistry");
            const { createEstablishedAccountReadScope } = await importTestModule<{
                createEstablishedAccountReadScope(input: Readonly<Record<string, never>>): ConnectedAccountEstablishedReadScope;
            }>("../../../../../cli/src/daemon/connectedServices/establishedAccountRead");
            let occurrence = "source:1";
            const createRegistry = () => createConnectedAccountContributionRegistry({
                descriptors: [{ pluginId: account.service.pluginId, definition: descriptor }],
                activateOnDemand: async () => { throw new Error("Direct export does not activate a plugin runtime"); },
                readRegistrations: () => [], readPluginOccurrenceId: () => occurrence,
                readPluginSourceCustody: () => ({ kind: "bundled_first_party", packagedRuntime: { kind: "source_declaration", packageName: "example.accounts" } }),
                isPluginOccurrenceCurrent: (_pluginId, captured) => captured === occurrence,
            });
            let registry = { connectedAccountContributions: createRegistry() };
            const established = createConnectedAccountEstablishedRuntimeOwner({
                reloadController: { acquireRuntimeRegistry: async () => ({ registry, release: async () => {} }),
                    isRuntimeRegistryCurrent: captured => captured === registry },
                readScope: createEstablishedAccountReadScope({}), getAccountEncryptionMode: async () => "e2ee",
                readCredential: async () => {
                    const response = await fetch(`${serverUrl}/v4/connect/qualified/credential?ref=${encodeURIComponent(JSON.stringify(account))}`, { headers });
                    const body = await response.json();
                    expect(response.status, JSON.stringify(body)).toBe(200);
                    return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(body);
                },
                readConfiguration: async () => null,
                publishCredentialHealth: async ({ patch }) => {
                    const response = await fetch(`${serverUrl}/v4/connect/qualified/credential/health`, {
                        method: "PATCH", headers, body: JSON.stringify(patch),
                    });
                    expect(response.status).toBe(200);
                    return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await response.json());
                },
                configuration: { read: async () => null, secrets: { admit: async () => {}, has: async () => false, read: async () => null } },
                openContent: ({ kind, envelope }) => openQualifiedConnectedAccountContentEnvelope({ kind, envelope, accountMode: "e2ee", material: cryptoMaterial }),
                sealCredentialContent: (_mode, payload) => sealQualifiedConnectedAccountContentEnvelope({ writePolicy, kind: "credential", accountMode: "e2ee",
                    material: cryptoMaterial, payload, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) }),
            });
            for (const value of ["initial", "rotated"]) {
                if (value === "rotated") {
                    await writeSource(value);
                }
                const snapshot = createConnectedAccountTeamCredentialSourceSnapshot({ source, authenticationKind: "manual",
                    material: await established.readMaterialSnapshot({ account }), isPersistedSourceCurrent: () => true });
                let writes = 0;
                const result = await reconcileTeamCredentialDirectMaterial({ shareAdmission: plainShareAdmission(), teamId: team.id, resourceId: resource.id, sourceMemberKey,
                    fetchPreparation: async () => TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(
                        await (await fetch(`${url}?view=preparation&sourceMemberKey=${sourceMemberKey}`, { headers })).json()),
                    resolveSourceSnapshot: async () => snapshot,
                    upsert: async body => {
                        writes++;
                        return TeamCredentialDirectMaterialUpsertResponseV1Schema.parse(await (await fetch(url, {
                            method: "PUT", headers, body: JSON.stringify(body),
                        })).json());
                    },
                    withdrawPublication: async body => ({ ok: (await fetch(url, { method: "DELETE", headers,
                        body: JSON.stringify(body) })).ok }),
                });
                expect(result).toEqual({ ok: true, prepared: 2 });
                expect(writes).toBe(1);
                // A fresh process/reloaded registry has its own occurrence, but the persisted declaration contract is unchanged.
                occurrence += ":next";
                registry = { connectedAccountContributions: createRegistry() };
                await established.refreshExportProjection({ account });
                const census = TeamCredentialDirectMaterialCensusOutputV1Schema.parse(
                    await (await fetch(`${url}?view=census`, { headers })).json());
                expect(census.recipients.map(row => row.readiness)).toEqual(["ready", "ready"]);
                const opened = await client.open({ teamId: team.id, resourceId: resource.id,
                    consumer: { kind: "session", sessionId: session.id }, slot: { kind: "connected_service_purpose", purpose },
                    disclosedMember: account });
                expect(opened.ok, JSON.stringify(opened)).toBe(true);
                expect(opened).toMatchObject({ payload: { material: { credential: { values: { token: value } } } } });
                const detached = await signedStart();
                const attached = await signedStart(session.id);
                for (const start of [detached, attached, detached]) {
                    const material = await client.open(start);
                    expect(material.ok, material.ok ? undefined : JSON.stringify(material)).toBe(true);
                    expect(material).toMatchObject({ payload: { material: { credential: { values: { token: value } } } } });
                }
                for (const wrong of [
                    { ...attached, resourceId: crypto.randomUUID() },
                    { ...attached, slot: { ...slot, purpose: { ...purpose, purpose: "another-purpose" } } },
                    { ...attached, disclosedMember: { ...account, accountId: "another-account" } },
                    { ...attached, consumer: { ...attached.consumer, workerMachineId: crypto.randomUUID() } },
                    { ...attached, consumer: { ...attached.consumer, executionRunId: detached.consumer.executionRunId } },
                    { ...attached, requesterRunStart: { ...attached.requesterRunStart, installationId: crypto.randomUUID() } },
                    await signedStart(session.id, Date.now() - 1),
                ]) {
                    await expect(client.open(wrong)).resolves.toEqual({ ok: false, reason: "access_removed" });
                }
                for (const token of ["custodian", "other-computer"]) {
                    const caller = createRequesterTeamCredentialDirectMaterialClient({
                        credentials: { token, encryption: identities[1]!.encryption }, serverHttpBaseUrl: serverUrl,
                        readAccountEncryptionMode: async () => "e2ee" });
                    await expect(caller.open(attached)).resolves.toEqual({ ok: false, reason: "access_removed" });
                }
            }
            for (const unavailable of [
                { encryption: null, mode: "e2ee" as const },
                { encryption: identities[1]!.encryption, mode: "unknown" as const },
            ]) {
                const unavailableClient = createRequesterTeamCredentialDirectMaterialClient({
                    credentials: { token: "recipient", encryption: unavailable.encryption }, serverHttpBaseUrl: serverUrl,
                    readAccountEncryptionMode: async () => unavailable.mode });
                await expect(unavailableClient.open({ teamId: team.id, resourceId: resource.id,
                    consumer: { kind: "session", sessionId: session.id }, slot: { kind: "connected_service_purpose", purpose },
                    disclosedMember: account })).resolves.toEqual({ ok: false, reason: "recipient_binding_changed" });
            }
            const startBeforeRemoval = await signedStart(session.id);
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: recipient.id } });
            await expect(client.open(startBeforeRemoval)).resolves.toMatchObject({ ok: false });
        } finally {
            await app.close();
        }
    });

    it("withdraws Direct consent through a replacement that retains an unavailable broker", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Credential consent" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "member" },
        });
        const broker = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: custodian.id, kind: "persistent", metadata: "{}",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1, revokedAt: new Date(),
        } });
        const source = {
            v: 1 as const, kind: "provider_connection" as const, connectionId: "consent-connection" as ProviderConnectionId,
            connectionSecurityFingerprint: "connection-security:v1:test", credentialSlotId: "apiKey",
        };
        const sourceMember = {
            kind: "provider_credential_slot" as const, connectionId: source.connectionId, credentialSlotId: source.credentialSlotId,
        };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = "initial-source";
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: storedPlainPrivateLabel("Shared provider"),
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed", sourceBindingJson: JSON.stringify(source),
            directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: sourceVersion }), brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "both" } },
        } });
        const stored = createTeamCredentialDirectMaterialStoredV1({ recipientMode: "plain", payload: {
            v: 1, domain: "happier.team-credential-direct-material",
            homeServerIdentityId: await getOrCreateServerIdentityId(process.env),
            teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision,
            recipientAccountId: recipient.id, sourceMember, sourceVersion,
            material: { kind: "provider_api_key", value: "test-provider-key", runtimeBinding: {
                provider: { identity: { pluginId: "happier.provider.test", localId: "test" }, definitionRevision: 1 },
                endpoints: [{
                    endpointTemplateId: "responses", normalizedUrl: "https://api.example.test/v1",
                    protocol: "openai-responses", publicHeaders: {},
                    credentialTransport: {
                        id: "api-key", protocols: ["openai-responses"], uses: ["runtime"],
                        destination: { kind: "httpHeader", name: "Authorization", format: "bearer" },
                    },
                }],
            } },
        } });
        await db.teamCredentialRecipientMaterial.create({ data: {
            resourceId: resource.id, recipientAccountId: recipient.id, recipientMode: "plain",
            sourceMemberKey, sourceVersion, storedMaterial: Buffer.from(JSON.stringify(stored)),
        } });
        const session = await db.session.create({ data: {
            accountId: recipient.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain",
            teamCredentialBindings: { create: {
                slotKind: "provider_model:direct", slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: "provider_model" })),
                resourceId: resource.id, resourceRevision: resource.revision,
            } },
        } });
        const app = createAuthenticatedTestApp();
        registerTeamCredentialResourceRoutes(app);
        try {
            const openMaterial = () => app.inject({
                method: "POST", url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                headers: { "x-test-user-id": recipient.id },
                payload: { resourceId: resource.id, consumer: { kind: "session", sessionId: session.id },
                    slot: { kind: "provider_model" }, sourceMemberKey },
            });
            const before = await openMaterial();
            expect(before.statusCode, before.body).toBe(200);
            expect(before.json()).toMatchObject({ status: "ready" });

            const replacement = {
                enabled: true, sessionUsePolicy: "personal_allowed", requestPolicy: null,
                allMembersAllowedRoutes: null as string[] | null, groupGrants: [],
                memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: ["brokered"] }],
                usageLimitDelta: { upserts: [], deleteIds: [] },
                custodian: { source, deliveryPolicy: { preferredAllowedModes: ["brokered"] },
                    brokerPlacement: { kind: "machine", machineId: broker.id } },
            };
            const save = (draft: typeof replacement, expectedRevision = resource.revision) => app.inject({
                method: "POST", url: "/v1/teams/credential-resources/update",
                headers: { "x-test-user-id": custodian.id },
                payload: { resourceId: resource.id, expectedRevision, replacement: draft },
            });
            const changedPlacement = await save({ ...replacement, custodian: {
                ...replacement.custodian, brokerPlacement: { kind: "machine", machineId: crypto.randomUUID() },
            } });
            expect(changedPlacement.json()).toEqual({ error: "broker_unavailable" });
            const addedBrokerGrant = await save({ ...replacement, allMembersAllowedRoutes: ["brokered"] });
            expect(addedBrokerGrant.json()).toEqual({ error: "broker_unavailable" });

            const withdrawn = await save(replacement);
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(withdrawn.json()).toEqual({ resourceId: resource.id, revision: resource.revision + 1 });
            const after = await openMaterial();
            expect(after.statusCode, after.body).toBe(200);
            expect(after.json()).toEqual({ status: "unavailable", reason: "access_removed" });
            await expect(db.teamCredentialMemberGrant.findFirst({ where: { resourceId: resource.id } }))
                .resolves.toMatchObject({ teamMembershipId: membership.id, deliveryMode: JSON.stringify(["brokered"]) });
            await expect(db.teamCredentialResource.findUnique({ where: { id: resource.id } }))
                .resolves.toMatchObject({ brokerMachineId: broker.id });

            const disabled = await save({ ...replacement, enabled: false }, resource.revision + 1);
            expect(disabled.statusCode, disabled.body).toBe(200);
            const reenabled = await save(replacement, resource.revision + 2);
            expect(reenabled.json()).toEqual({ error: "broker_unavailable" });
        } finally {
            await app.close();
        }
    });

    it("fetches recipient material over authenticated HTTP and feeds the real Provider credential consumer", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Direct consumer team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const recipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "guest" },
        });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: storedPlainPrivateLabel("Direct Provider credential"),
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "team_visibility_required",
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: "provider_connection",
                connectionId: "connection",
                connectionSecurityFingerprint: "connection-security:v1:test",
                credentialSlotId: "apiKey",
            }),
            memberGrants: { create: { teamMembershipId: recipientMembership.id, deliveryMode: "direct" } },
        } });
        const sourceMember = {
            kind: "provider_credential_slot" as const,
            connectionId: "connection" as ProviderConnectionId,
            credentialSlotId: "apiKey",
        };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = "provider-source-v1";
        const homeServerIdentityId = await getOrCreateServerIdentityId(process.env);
        const stored = createTeamCredentialDirectMaterialStoredV1({
            recipientMode: "plain",
            payload: {
                v: 1,
                domain: "happier.team-credential-direct-material",
                homeServerIdentityId,
                teamId: team.id,
                resourceId: resource.id,
                resourceRevision: resource.revision,
                recipientAccountId: recipient.id,
                sourceMember,
                sourceVersion,
                material: {
                    kind: "provider_api_key",
                    value: "direct-provider-secret",
                    runtimeBinding: {
                        provider: { identity: { pluginId: "happier.provider.test", localId: "test" }, definitionRevision: 1 },
                        endpoints: [{
                            endpointTemplateId: "responses", normalizedUrl: "https://api.example.test/v1",
                            protocol: "openai-responses", publicHeaders: {},
                            credentialTransport: {
                                id: "api-key", protocols: ["openai-responses"], uses: ["runtime"],
                                destination: { kind: "httpHeader", name: "Authorization", format: "bearer" },
                            },
                        }],
                    },
                },
            },
        });
        await expect(inTx((tx) => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
        }))).resolves.toMatchObject({ ok: true });
        const session = await db.session.create({ data: {
            accountId: recipient.id,
            tag: `direct-provider-${crypto.randomUUID()}`,
            metadata: "{}",
            encryptionMode: "plain",
            currentStorageState: "hosted",
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
            agentState: null,
            active: true,
        } });
        await db.sessionTeamCredentialBinding.create({ data: {
            sessionId: session.id,
            slotKind: "provider_model:direct",
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: "provider_model" })),
            resourceId: resource.id,
            resourceRevision: resource.revision,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id,
            teamId: team.id,
            accessLevel: "edit",
            canApprovePermissions: false,
            effectiveAt: new Date(),
        } });
        // The worker's custodian owns its RPC registration; the recipient
        // remains the consumer principal on this shared worker.
        const installationId = crypto.randomUUID();
        const worker = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: custodian.id, metadata: "{}", active: true, installationId,
        } });
        const unrelatedSession = await db.session.create({ data: {
            accountId: recipient.id, tag: 'direct-review-unrelated', metadata: '{}', encryptionMode: 'plain',
        } });
        const createWorkflow = (originSessionId: string | null, visibleTeamId: string | null = null) => db.automationRun.create({ data: {
            id: crypto.randomUUID(), accountId: recipient.id, linkedAccountId: recipient.id, originKind: 'direct', causeKind: null,
            originSessionId, visibleTeamId, claimedByMachineId: worker.id, state: 'running',
            scheduledAt: new Date(0), dueAt: new Date(0),
            workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: '{}',
            assignments: { create: { machineId: worker.id, admittedMachineInstallationId: installationId } },
        } });
        const reviewWorkflow = await createWorkflow(session.id);
        const unrelatedWorkflow = await createWorkflow(unrelatedSession.id);
        const workflowIdByRun = new Map([
            ['detached-reviewer', reviewWorkflow.id],
            ['unrelated-reviewer', unrelatedWorkflow.id],
            ['detached-team-workflow', (await createWorkflow(null, team.id)).id],
        ]);

        const app = createAuthenticatedTestApp();
        app.decorate("forwardRpcForUser", async (request: Readonly<{
            userId: string;
            params: Readonly<{
                requestNonce: string;
                serverIdentityId: string;
                requestingAccountId: string;
                workerMachineId: string;
                executionRunId: string;
            }>;
        }>) => {
            expect(request.userId).toBe(custodian.id);
            expect(request.params.requestingAccountId).toBe(recipient.id);
            return {
                ok: true,
                verifiedMachineInstallationId: installationId,
                result: {
                    status: "current",
                    requestNonce: request.params.requestNonce,
                    serverIdentityId: request.params.serverIdentityId,
                    requestingAccountId: request.params.requestingAccountId,
                    workerMachineId: request.params.workerMachineId,
                    executionRunId: request.params.executionRunId,
                    occurrenceId: `occurrence-${request.params.executionRunId}`,
                    parentSessionId: request.params.executionRunId === "attached-run" ? session.id : null,
                    workflowRunId: workflowIdByRun.get(request.params.executionRunId),
                    intent: "agent",
                    runtimeState: "idle",
                    // The Run owner's own accepted selection: this resource, direct.
                    teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: "direct" },
                },
            };
        });
        app.addHook("onRequest", async (request: FastifyRequest) => {
            // The recipient is the default caller; the custodian names itself to manage the audience.
            if (!request.headers["x-test-user-id"]) request.headers["x-test-user-id"] = recipient.id;
        });
        registerTeamCredentialResourceRoutes(app);
        await app.listen({ host: "127.0.0.1", port: 0 });

        try {
            const { createRequesterTeamCredentialDirectMaterialClient } = await importTestModule<{
                createRequesterTeamCredentialDirectMaterialClient(params: Readonly<{
                    credentials: Readonly<{ token: string; encryption: null }>;
                    serverHttpBaseUrl: string;
                    readAccountEncryptionMode(signal?: AbortSignal): Promise<"plain">;
                }>): DirectMaterialClient;
            }>("../../../../../cli/src/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient");
            const { resolveProviderCredentialPlaintextAsync } = await importTestModule<{
                resolveProviderCredentialPlaintextAsync(input: Readonly<{
                    reference: Readonly<{
                        kind: "team_direct";
                        teamId: string;
                        resourceId: string;
                        expectedResourceRevision: number;
                        sourceMemberKey: string;
                        sourceVersion: string;
                    }>;
                    accountSettings: unknown;
                    settingsSecretsReadKeys: ReadonlyArray<Uint8Array | null | undefined>;
                    connectionId: ProviderConnectionId | string;
                    machineId: string;
                    openTeamDirect: DirectMaterialOpen;
                }>): Promise<
                    | Readonly<{ ok: true; credential: Readonly<{ kind: "apiKey"; value: string }> }>
                    | Readonly<{ ok: false; error: unknown }>
                >;
            }>("../../../../../cli/src/providers/spawn/credentials");
            const address = app.server.address();
            if (!address || typeof address === "string") throw new Error("expected TCP test address");
            const directClient = createRequesterTeamCredentialDirectMaterialClient({
                credentials: { token: "test-token", get encryption(): never {
                    throw new Error("Plain Account delivery must not read retained encryption material");
                } },
                serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
                readAccountEncryptionMode: async () => "plain",
            });
            const openedDirect = await directClient.open({
                teamId: team.id,
                resourceId: resource.id,
                consumer: { kind: "session", sessionId: session.id },
                slot: { kind: "provider_model" },
                sourceMemberKey,
            });
            expect(openedDirect.ok, JSON.stringify(openedDirect)).toBe(true);
            expect(openedDirect).toHaveProperty("admittedResource", { teamId: team.id });
            const summary = await app.inject({
                method: "POST",
                url: "/v1/teams/credential-resources/get",
                headers: { "x-test-user-id": custodian.id },
                payload: { resourceId: resource.id },
            });
            expect(summary.statusCode, summary.body).toBe(200);
            expect(summary.json()).toMatchObject({
                displayName: { content: { t: "plain", v: "Direct Provider credential" }, recipientEnvelope: null },
            });
            expect(summary.json().displayName).not.toHaveProperty("legacyPlaintext");
            const attachedRequest = {
                resourceId: resource.id,
                consumer: { kind: "execution_run" as const, executionRunId: "attached-run", workerMachineId: worker.id },
                slot: { kind: "provider_model" as const },
                sourceMemberKey,
            };
            // A device that starts a Session on another person's Machine names no account: one stands behind this credential.
            const { sourceMemberKey: _named, ...unnamedRequest } = attachedRequest;
            await expect(directClient.open({ teamId: team.id, ...unnamedRequest, consumer: { kind: "session", sessionId: session.id } }))
                .resolves.toEqual(openedDirect);
            const attached = await directClient.open({
                teamId: team.id,
                ...attachedRequest,
            });
            expect(attached, JSON.stringify(attached)).toMatchObject({ ok: true });
            await expect(directClient.open({
                teamId: team.id,
                ...attachedRequest,
                consumer: { ...attachedRequest.consumer, workerMachineId: "missing-worker" },
            })).resolves.toEqual({ ok: false, reason: "access_removed" });
            await expect(directClient.open({
                teamId: team.id,
                resourceId: resource.id,
                consumer: { kind: "execution_run", executionRunId: "detached-run", workerMachineId: worker.id },
                slot: { kind: "provider_model" },
                sourceMemberKey,
            })).resolves.toEqual({ ok: false, operationError: { error: "team_visibility_required" } });
            const openReviewer = (executionRunId: string) => directClient.open({
                teamId: team.id,
                ...attachedRequest,
                consumer: { ...attachedRequest.consumer, executionRunId },
            });
            await expect(openReviewer("detached-reviewer")).resolves.toMatchObject({ ok: true });
            await expect(openReviewer("unrelated-reviewer")).resolves.toEqual({
                ok: false, operationError: { error: "team_visibility_required" },
            });
            // An unverified platform operation receives the opaque authority refusal.
            const standalone = await app.inject({
                method: "POST",
                url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                payload: { resourceId: resource.id,
                    consumer: { kind: "platform_operation", deploymentId: "receipt-1", environmentId: "environment-1", operationId: "deploy-1" },
                    slot: { kind: "provider_model" }, sourceMemberKey },
            });
            expect(standalone.statusCode).toBe(200);
            expect(standalone.json()).toEqual({ status: 'unavailable', reason: 'access_removed' });
            const resolved = await resolveProviderCredentialPlaintextAsync({
                reference: {
                    kind: "team_direct",
                    teamId: team.id,
                    resourceId: resource.id,
                    expectedResourceRevision: resource.revision,
                    sourceMemberKey,
                    sourceVersion,
                },
                accountSettings: {},
                settingsSecretsReadKeys: [],
                connectionId: "connection",
                machineId: "recipient-machine",
                openTeamDirect: (input) => {
                    if (!("sourceMemberKey" in input)) throw new Error("expected Provider-model direct material");
                    return directClient.open({
                        teamId: input.teamId,
                        resourceId: input.resourceId,
                        consumer: { kind: "session", sessionId: session.id },
                        slot: { kind: "provider_model" },
                        sourceMemberKey: input.sourceMemberKey,
                    });
                },
            });

            expect(resolved).toEqual({
                ok: true,
                credential: { kind: "apiKey", value: "direct-provider-secret" },
            });

            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { sessionUsePolicy: 'team_context_required' } });
            await expect(openReviewer('detached-team-workflow')).resolves.toMatchObject({ ok: true });
            await expect(openReviewer('detached-run')).resolves.toEqual({
                ok: false, operationError: { error: 'team_context_required' },
            });

            // Each fresh material open applies the current grant. Regranting
            // restores access through the same owners.
            await db.teamCredentialMemberGrant.deleteMany({ where: {
                resourceId: resource.id, teamMembershipId: recipientMembership.id,
            } });
            for (const consumer of [{ kind: "session" as const, sessionId: session.id }, attachedRequest.consumer]) {
                await expect(directClient.open({
                    teamId: team.id, ...attachedRequest, consumer,
                })).resolves.toEqual({ ok: false, reason: "access_removed" });
            }
            await expect(openReviewer("detached-reviewer")).resolves.toEqual({ ok: false, reason: "access_removed" });
            await expect(openReviewer('detached-run')).resolves.toEqual({ ok: false, reason: 'access_removed' });
            await db.teamCredentialMemberGrant.create({ data: {
                resourceId: resource.id, teamMembershipId: recipientMembership.id, deliveryMode: "direct",
            } });
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { sessionUsePolicy: 'team_visibility_required' } });
            await expect(directClient.open({ teamId: team.id, ...attachedRequest }))
                .resolves.toMatchObject({ ok: true });

            const openSessionMaterial = () => app.inject({
                method: "POST",
                url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                payload: { resourceId: resource.id, consumer: { kind: "session", sessionId: session.id },
                    slot: { kind: "provider_model" }, sourceMemberKey },
            });
            await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
            const unseated = await openSessionMaterial();
            expect({ status: unseated.statusCode, body: unseated.json() }).toEqual({
                status: 403, body: { error: "team_seat_required" },
            });

            // Rejoining does not inherit the exact grant from the old membership.
            await db.teamMembership.delete({ where: { id: recipientMembership.id } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "guest" } });
            const expired = await openSessionMaterial();
            expect({ status: expired.statusCode, body: expired.json() }).toEqual({
                status: 200, body: { status: "unavailable", reason: "access_removed" },
            });
        } finally {
            await app.close();
        }
    });
});
