import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it, beforeEach, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import tweetnacl from "tweetnacl";
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { PAIRING_CONTENT_RELINK_REQUIRED } from "@happier-dev/protocol/crypto/pairingProvisioning";
import { createConnectedAccountEstablishedRuntimeOwner, type QualifiedConnectedAccountMaterialSnapshot,
    type ConnectedAccountEstablishedRuntimeRegistry, type ConnectedAccountEstablishedReadScope } from "@happier-dev/cli-common/connectedAccounts";
import { PluginConnectedAccountDescriptorContributionV2Schema } from "@happier-dev/protocol/connect/plugin-connected-account-authentication-v2";
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupResponseV4Schema, QualifiedConnectedAccountListResponseV4Schema } from "@happier-dev/protocol/connect/qualified-connected-account-projections";
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from "@happier-dev/protocol/connect/qualifiedConnectedAccountsV4";
import { openQualifiedConnectedAccountContentEnvelope, sealQualifiedConnectedAccountContentEnvelope } from "@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope";
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from "@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4";
import {
    TeamCredentialDirectMaterialPreparationResponseV1Schema,
    TeamCredentialDirectMaterialUpsertResponseV1Schema,
    TeamCredentialDirectMaterialCensusOutputV1Schema,
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    teamCredentialDirectMaterialPathV1,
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
import { DaemonExecutionRunBrokerAuthorityRequestV1Schema } from "@happier-dev/protocol/daemon/executionRuns";
import type { ProviderConnectionId } from "@happier-dev/protocol/providers/ids";
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from "@happier-dev/protocol";
import { teamCredentialErrorHttpStatusV1 } from "@happier-dev/protocol/teams/credentials/resourceV1";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { deleteMachinePool } from "@/app/machines/pools/machinePoolService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { auth } from '@/app/auth/auth';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { prepareCurrentE2eePrivateLabelForAccount, prepareE2eePrivateLabelForAccount, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { executeAdmittedHomeDomainAction } from '@/app/api/routes/actions/executeAdmittedHomeDomainAction';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { registerTeamCredentialResourceRoutes } from "./registerTeamCredentialResourceRoutes";
import { upsertTeamCredentialRecipientMaterialInTx } from "./recipientMaterial";
import { createTeamDirectActionMaterialFixture } from "./directActionMaterial.testkit";
import * as installationStore from '../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

type DirectMaterialOpen = (input: Readonly<{
    teamId?: string | null;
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
                HAPPIER_FEATURE_MACHINES_POOLS__ENABLED: "1",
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
        const signingKey = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: author.id, metadata: 'encrypted-test-metadata', active: true,
            installationId, installationMlDsa65PublicKey: new Uint8Array(signingKey.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(signingKey.publicKey),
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
            const deps = createAccountServerActionDeps({
                token, credentials, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl,
                externalActionMachineRequestPrivateKey: signingKey.secretKey,
                externalActionMachineInstallationId: installationId,
            });
            const executor = createActionExecutor(deps);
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
            const execute = async (actionId: ActionId, input: unknown) => {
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
            const create = (resourceId: string, displayName: unknown) =>
                execute('teams.credentials.create', { ...draft, resourceId, displayName });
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
            const pool = await db.machinePool.create({ data: {
                id: crypto.randomUUID(), accountId: author.id, name: storedPlainPrivateLabel('Broker Pool'),
            } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Broker users') } });
            const mixedId = crypto.randomUUID();
            const mixed = await execute('teams.credentials.create', {
                ...draft, resourceId: mixedId, displayName: label,
                brokerPlacement: { kind: 'machine_pool', poolId: pool.id },
                deliveryPolicy: { preferredAllowedModes: ['direct', 'brokered'] },
                allMembersAllowedRoutes: ['direct'],
                groupGrants: [{ teamGroupId: group.id, allowedRoutes: ['brokered'] }],
                memberGrants: [],
            });
            expect(mixed).toMatchObject({ ok: true, result: { id: mixedId } });
            const readResource = () => db.teamCredentialResource.findUniqueOrThrow({
                where: { id: mixedId },
                select: { revision: true, brokerMachineId: true, brokerPoolId: true, disclosureCeiling: true,
                    allMembersDeliveryMode: true, groupGrants: true },
            });
            const setCopies = (expectedRevision: number, unencryptedRecipients: boolean) =>
                execute('teams.credentials.update', { resourceId: mixedId, expectedRevision,
                    share: { teamId: team.id, unencryptedRecipients } });
            const readCopies = async () => {
                const record = await deps.teamCredentialShareRecord?.({ actionId: 'teams.credentials.update' }, { surface: 'cli' });
                if (record?.mode !== 'e2ee') throw new Error('Expected the encrypted share record');
                return (await record.store.read()).shares.find(entry => entry.resourceId === mixedId)?.unencryptedRecipients;
            };

            expect(await readCopies()).toBe(false);
            expect(await setCopies((await readResource()).revision, true)).toMatchObject({ ok: true });
            expect(await readCopies()).toBe(true);
            expect(await deleteMachinePool({
                accountId: author.id, input: { poolId: pool.id, expectedRevision: pool.revision },
                io: { in: () => ({ fetchSockets: async () => [] }) },
            })).toMatchObject({ ok: true });

            const saved = await readResource();
            expect(saved).toMatchObject({
                brokerPoolId: null, allMembersDeliveryMode: JSON.stringify(['direct']),
                groupGrants: [{ teamGroupId: group.id, deliveryMode: JSON.stringify(['brokered']) }],
            });
            expect(await setCopies(saved.revision, false)).toMatchObject({
                ok: true, result: { resourceId: mixedId, revision: saved.revision },
            });
            expect(await readCopies()).toBe(false);
            expect(await readResource()).toEqual(saved);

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
            installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey),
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
                let plainMemberId: string | null = null;
                if (value === "rotated") {
                    await writeSource(value);
                    const plainMember = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
                    plainMemberId = plainMember.id;
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: plainMemberId, role: "member" } });
                    vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", "https://api.happier.dev");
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
                expect(result).toEqual(plainMemberId
                    ? { ok: false, reason: "broker_operation_unavailable", prepared: 2 }
                    : { ok: true, prepared: 2 });
                expect(writes).toBe(1);
                if (plainMemberId) {
                    await expect(db.teamCredentialRecipientMaterial.count({ where: {
                        resourceId: resource.id, recipientAccountId: plainMemberId,
                    } })).resolves.toBe(0);
                }
                // A fresh process/reloaded registry has its own occurrence, but the persisted declaration contract is unchanged.
                occurrence += ":next";
                registry = { connectedAccountContributions: createRegistry() };
                await established.refreshExportProjection({ account });
                const census = TeamCredentialDirectMaterialCensusOutputV1Schema.parse(
                    await (await fetch(`${url}?view=census`, { headers })).json());
                expect(census.recipients.filter(row => row.recipientAccountId !== plainMemberId).map(row => row.readiness))
                    .toEqual(["ready", "ready"]);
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
                    disclosedMember: account })).rejects.toMatchObject({ code: PAIRING_CONTENT_RELINK_REQUIRED });
            }
            const startBeforeRemoval = await signedStart(session.id);
            const sessionOpen = { ...selection.use, consumer: { kind: "session" as const, sessionId: session.id } };
            const wrongMember = { teamId: team.id, ...sessionOpen, disclosedMember: { ...account, accountId: "another-account" } };
            const healthyWrongMember = await client.open(wrongMember);
            expect(healthyWrongMember).toEqual({ ok: false, reason: "source_changed" });
            const publication = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(
                await (await fetch(`${url}?view=preparation&sourceMemberKey=${sourceMemberKey}`, { headers })).json());
            const health = await app.inject({
                method: "PATCH", url: "/v4/connect/qualified/credential/health", headers,
                payload: {
                    ref: account, expectedCredentialRevision: revision, expectedConfigurationRevision: null,
                    health: { v: 1, status: "needs_reauth", reconnectRequired: true, providerErrorCode: "invalid_grant" },
                },
            });
            expect(health.statusCode).toBe(200);
            const openOverHttp = () => app.inject({
                method: "POST", url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                headers: { authorization: "Bearer recipient" }, payload: sessionOpen,
            });
            const reconnect = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
            const stopped = await openOverHttp();
            expect.soft({ status: stopped.statusCode, body: stopped.json() }).toEqual({
                status: teamCredentialErrorHttpStatusV1(reconnect), body: { error: reconnect },
            });
            for (const use of [{ teamId: team.id, ...sessionOpen }, startBeforeRemoval]) {
                await expect.soft(client.open(use)).resolves.toEqual({ ok: false, operationError: { error: reconnect } });
            }
            const wrongCaller = createRequesterTeamCredentialDirectMaterialClient({
                credentials: { token: "other-computer", encryption: identities[1]!.encryption }, serverHttpBaseUrl: serverUrl,
                readAccountEncryptionMode: async () => "e2ee",
            });
            await expect(wrongCaller.open(startBeforeRemoval)).resolves.toEqual({ ok: false, reason: "access_removed" });
            await expect.soft(client.open(wrongMember)).resolves.toEqual(healthyWrongMember);

            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: recipient.id } });
            await expect(client.open(startBeforeRemoval)).resolves.toEqual({ ok: false, reason: "access_removed" });
            const removed = await openOverHttp();
            expect({ status: removed.statusCode, body: removed.json() }).toEqual({
                status: 200, body: { status: "unavailable", reason: "access_removed" },
            });

            // Restore the all-members entitlement before deleting the share so grant loss cannot mask deletion.
            await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
            await expect.soft(client.open({ teamId: team.id, ...sessionOpen })).resolves.toEqual({
                ok: false, operationError: { error: reconnect },
            });
            const unpublished = await fetch(url, {
                method: "DELETE", headers,
                body: JSON.stringify({ sourceMemberKey, expectedResourceRevision: resource.revision,
                    expectedPublishedSourceVersion: publication.publishedSourceVersion }),
            });
            expect(unpublished.status).toBe(200);
            expect(await unpublished.json()).toEqual({ status: "withdrawn" });
            await expect.soft(client.open({ teamId: team.id, ...sessionOpen })).resolves.toEqual({
                ok: false, operationError: { error: reconnect },
            });

            const deleted = await app.inject({
                method: "POST", url: "/v1/teams/credential-resources/delete", headers,
                payload: { resourceId: resource.id, expectedRevision: resource.revision },
            });
            expect(deleted.statusCode).toBe(200);
            await expect(client.open({ teamId: team.id, ...sessionOpen })).resolves.toEqual({ ok: false, reason: "access_removed" });
            const deletedMaterial = await openOverHttp();
            expect({ status: deletedMaterial.statusCode, body: deletedMaterial.json() }).toEqual({
                status: 200, body: { status: "unavailable", reason: "access_removed" },
            });
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it.each(["Team", "personal"] as const)("opens the %s model an encrypted guest signed for one background start, and for nothing else", async loan => {
        const guest = await createEnrolledE2eeFixtureAccount();
        const requester = await db.account.findUniqueOrThrow({ where: { id: guest.id } });
        const lender = await db.account.create({ data: { encryptionMode: "plain" } });
        const thirdPerson = await db.account.create({ data: { encryptionMode: "plain" } });
        // The lender's own computer, or the computer of somebody who has nothing to do with the loan.
        const host = loan === "Team" ? lender : thirdPerson;
        const team = await db.team.create({ data: { name: "Lent model" } });
        const members = await Promise.all([lender, requester].map((account, index) => db.teamMembership.create({ data: {
            teamId: team.id, accountId: account.id, role: index === 0 ? "owner" : "member" } })));
        const sourceMember = { kind: "provider_credential_slot" as const, connectionId: "connection" as ProviderConnectionId, credentialSlotId: "apiKey" };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const createLoan = () => db.teamCredentialResource.create({ data: {
            ...(loan === "Team" ? { teamId: team.id, memberGrants: { create: { teamMembershipId: members[1]!.id, deliveryMode: "direct" } } }
                : { accountGrants: { create: { accountId: requester.id, deliveryMode: "direct" } } }),
            custodianAccountId: lender.id, displayName: storedPlainPrivateLabel("Lent model"),
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: sourceMember.connectionId,
                connectionSecurityFingerprint: "connection-security:v1:test", credentialSlotId: sourceMember.credentialSlotId }),
        } });
        const resource = await createLoan();
        const otherLoan = await createLoan();
        const createComputer = (accountId: string) => db.machine.create({ data: { id: crypto.randomUUID(), accountId, metadata: "{}",
            active: true, accessClass: "full", installationId: crypto.randomUUID(),
            installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey) } });
        const worker = await createComputer(host.id);
        await db.machineGrant.create({ data: { principalKind: "account", machineId: worker.id, accountId: requester.id,
            accessLevel: "view", accessClass: "full", createdByAccountId: host.id } });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);

        const callers = { guest: requester, lender, thirdPerson, "other-computer": requester } as const;
        const app = createAuthenticatedTestApp();
        app.addHook("onRequest", async (request: FastifyRequest) => {
            const name = String(request.headers.authorization).slice("Bearer ".length) as keyof typeof callers;
            request.headers["x-test-user-id"] = callers[name].id;
            request.authTokenEpoch = callers[name].tokenEpoch;
            if (name === "other-computer") request.authOtherComputer = { v: 1, machineId: worker.id };
        });
        registerTeamCredentialResourceRoutes(app);
        await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const address = app.server.address();
            if (!address || typeof address === "string") throw new Error("expected TCP test address");
            const serverUrl = `http://127.0.0.1:${address.port}`;
            const headers = { Authorization: "Bearer lender", "Content-Type": "application/json" };
            const { plainShareAdmission } = await importTestModule<{ plainShareAdmission(): unknown }>(
                "../../../../../cli/src/providers/broker/teamCredentialShareAdmission.testkit");
            const { reconcileTeamCredentialDirectMaterial } = await importTestModule<{
                reconcileTeamCredentialDirectMaterial(input: Readonly<Record<string, unknown>>): Promise<Readonly<{ ok: boolean }>>;
            }>("../../../../../cli/src/daemon/connectedServices/directMaterial/reconcileTeamCredentialDirectMaterial");
            for (const lent of [resource, otherLoan]) {
                const url = `${serverUrl}${teamCredentialDirectMaterialPathV1({ teamId: lent.teamId, resourceId: lent.id })}`;
                expect(await reconcileTeamCredentialDirectMaterial({
                    shareAdmission: plainShareAdmission(), teamId: lent.teamId, resourceId: lent.id, sourceMemberKey,
                    fetchPreparation: async () => TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(
                        await (await fetch(`${url}?view=preparation&sourceMemberKey=${sourceMemberKey}`, { headers })).json()),
                    resolveSourceSnapshot: async () => ({
                        currentness: { sourceMember, sourceVersion: "lent-model-v1", readCurrentness: async () => "current" as const },
                        material: { kind: "provider_api_key", value: `key-of-${lent.id}`, runtimeBinding: {
                            provider: { identity: { pluginId: "happier.provider.test", localId: "test" }, definitionRevision: 1 },
                            endpoints: [{ endpointTemplateId: "responses", normalizedUrl: "https://api.example.test/v1",
                                protocol: "openai-responses", publicHeaders: {}, credentialTransport: {
                                    id: "api-key", protocols: ["openai-responses"], uses: ["runtime"],
                                    destination: { kind: "httpHeader", name: "Authorization", format: "bearer" } } }] } },
                    }),
                    upsert: async (body: TeamCredentialDirectMaterialUpsertRequestV1) => TeamCredentialDirectMaterialUpsertResponseV1Schema.parse(
                        await (await fetch(url, { method: "PUT", headers, body: JSON.stringify(body) })).json()),
                    withdrawPublication: async (body: unknown) => ({ ok: (await fetch(url, { method: "DELETE", headers,
                        body: JSON.stringify(body) })).ok }),
                })).toMatchObject({ ok: true });
            }
            const { createRequesterTeamCredentialDirectMaterialClient } = await importTestModule<{
                createRequesterTeamCredentialDirectMaterialClient(input: Readonly<{
                    credentials: Readonly<{ token: string; encryption: typeof guest.cliEncryption }>;
                    serverHttpBaseUrl: string; readAccountEncryptionMode(): Promise<"e2ee">;
                }>): DirectMaterialClient;
            }>("../../../../../cli/src/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient");
            const clientOf = (token: keyof typeof callers) => createRequesterTeamCredentialDirectMaterialClient({
                credentials: { token, encryption: guest.cliEncryption }, serverHttpBaseUrl: serverUrl, readAccountEncryptionMode: async () => "e2ee" });
            const client = clientOf("guest");
            const selection = { kind: "team_credential_provider_model" as const, resourceId: resource.id, teamId: resource.teamId,
                expectedResourceRevision: resource.revision, agentTargetKey: "agent:happier.agent.codex/codex",
                modelId: "model-1", deliveryMode: "direct" as const };
            async function signedStart(options: Readonly<{ actionId?: ActionId; expiresAt?: number;
                chosen?: Partial<typeof selection>; account?: typeof requester }> = {}) {
                const requestId = crypto.randomUUID();
                const account = options.account ?? requester;
                const chosen = { ...selection, ...options.chosen };
                const authorization = await auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId, accountId: account.id, authentication: { kind: "account", tokenEpoch: account.tokenEpoch },
                    actionId: options.actionId ?? EXECUTION_RUN_START_ACTION_ID_V1, machineId: worker.id,
                    target: { kind: "machine", machineId: worker.id }, requestId, requestEnvelopeDigest: "a".repeat(43),
                    requesterRunTeamModel: { selection: chosen, expiresAt: options.expiresAt ?? Date.now() + 60_000 },
                });
                return { teamId: chosen.teamId, resourceId: chosen.resourceId, slot: { kind: "provider_model" as const },
                    consumer: { kind: "execution_run" as const, executionRunId: deriveExecutionRunIdFromActionRequestId(requestId),
                        workerMachineId: worker.id },
                    requesterRunStart: { token: authorization.token, installationId: authorization.binding.installationId } };
            }
            // A Run, a Review and its next round each open what this one start chose.
            for (const actionId of [EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1]) {
                const opened = await client.open(await signedStart({ actionId }));
                expect(opened.ok, JSON.stringify(opened)).toBe(true);
                expect(opened).toMatchObject({ payload: { resourceId: resource.id, recipientAccountId: requester.id,
                    material: { value: `key-of-${resource.id}` } } });
            }
            // Only a guest's start carries it, and only a start that opens one background Run.
            for (const impossible of [{ account: host }, { actionId: "session.spawn_new" as ActionId }]) {
                await expect(signedStart(impossible)).rejects.toMatchObject({ code: expect.any(String) });
            }

            const refused = { ok: false, reason: "access_removed" };
            // The lender's limits apply as they do to a Session: the answer names them, and a model outside them stays closed.
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { requestPolicyJson: JSON.stringify({
                allowedModelIds: [selection.modelId], allowedProtocolKinds: ["openai_responses"],
                reasoningEffort: { allowedValues: ["low", "high"], defaultValue: "low" } }) } });
            expect(await client.open(await signedStart({ actionId: REVIEW_START_ACTION_ID_V1 }))).toMatchObject({ ok: true,
                admittedResource: { teamId: resource.teamId, directAdmission: { allowedProtocols: ["openai-responses"],
                    reasoningEffort: { allowedValues: ["low", "high"], value: "low" } } } });
            for (const actionId of [EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1]) {
                expect(await client.open(await signedStart({ actionId, chosen: { modelId: "model-2" } })), actionId).toEqual(refused);
            }
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { requestPolicyJson: null } });

            const start = await signedStart();
            const elsewhere = await createComputer(host.id);
            for (const [what, wrong] of [
                ["another loan of the same lender", { ...start, resourceId: otherLoan.id }],
                ["another Team", { ...start, teamId: loan === "Team" ? null : team.id }],
                ["another Run", { ...start, consumer: { ...start.consumer, executionRunId: (await signedStart()).consumer.executionRunId } }],
                ["another computer", { ...start, consumer: { ...start.consumer, workerMachineId: elsewhere.id } }],
                ["another installation", { ...start, requesterRunStart: { ...start.requesterRunStart, installationId: crypto.randomUUID() } }],
                ["a start that waited too long", await signedStart({ expiresAt: Date.now() - 1 })],
                ["a revision that is not current", await signedStart({ chosen: { expectedResourceRevision: resource.revision + 1 } })],
            ] as const) {
                expect(await client.open(wrong), what).toEqual(refused);
            }
            // The signed model opens no sign-in, and nobody else may present it.
            expect(await client.open({ ...start, slot: { kind: "connected_service_purpose",
                purpose: { consumer: { pluginId: "example.agent", localId: "runtime" }, purpose: "model-request" } },
                disclosedMember: { service: { pluginId: "example.accounts", localId: "service" }, accountId: "source" } })).toEqual(refused);
            for (const caller of ["lender", "thirdPerson", "other-computer"] as const) {
                expect(await clientOf(caller).open(start), caller).toEqual(refused);
            }

            const chosenBeforeWithdrawal = await signedStart();
            const withdrawn = await app.inject({ method: "POST", url: "/v1/teams/credential-resources/audience/set", headers,
                payload: { resourceId: resource.id, expectedRevision: resource.revision, allMembersAllowedRoutes: null,
                    groupGrants: [], memberGrants: [], ...(loan === "personal" ? { accountGrants: [] } : {}) } });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            for (const late of [chosenBeforeWithdrawal, await signedStart()]) {
                await expect(client.open(late)).resolves.toEqual(refused);
            }
        } finally {
            await app.close();
        }
    });

    it("opens a personally lent model on the background Run its borrower starts, never for a Workflow or for somebody else", async () => {
        const [borrower, lender, host] = await Promise.all([0, 1, 2].map(() =>
            db.account.create({ data: { encryptionMode: "plain" } })));
        const sourceMember = { kind: "provider_credential_slot" as const, connectionId: "connection" as ProviderConnectionId, credentialSlotId: "apiKey" };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const resource = await db.teamCredentialResource.create({ data: {
            custodianAccountId: lender!.id, displayName: storedPlainPrivateLabel("Lent model"),
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: sourceMember.connectionId,
                connectionSecurityFingerprint: "connection-security:v1:test", credentialSlotId: sourceMember.credentialSlotId }),
            accountGrants: { create: { accountId: borrower!.id, deliveryMode: "direct" } },
        } });
        const stored = createTeamCredentialDirectMaterialStoredV1({ recipientMode: "plain", payload: {
            v: 1, domain: "happier.team-credential-direct-material", homeServerIdentityId: await getOrCreateServerIdentityId(process.env),
            teamId: null, resourceId: resource.id, resourceRevision: resource.revision, recipientAccountId: borrower!.id,
            sourceMember, sourceVersion: "lent-model-v1", material: { kind: "provider_api_key", value: "lent-model-key", runtimeBinding: {
                provider: { identity: { pluginId: "happier.provider.test", localId: "test" }, definitionRevision: 1 },
                endpoints: [{ endpointTemplateId: "responses", normalizedUrl: "https://api.example.test/v1", protocol: "openai-responses",
                    publicHeaders: {}, credentialTransport: { id: "api-key", protocols: ["openai-responses"], uses: ["runtime"],
                        destination: { kind: "httpHeader", name: "Authorization", format: "bearer" } } }] } },
        } });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, { actorAccountId: lender!.id, resourceId: resource.id,
            recipientAccountId: borrower!.id, sourceMemberKey, sourceVersion: "lent-model-v1", recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null, stored, expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null }))).resolves.toMatchObject({ ok: true });
        const installationId = crypto.randomUUID();
        const worker = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: host!.id, metadata: "{}", active: true, installationId } });
        const workflow = await db.automationRun.create({ data: {
            id: crypto.randomUUID(), accountId: borrower!.id, linkedAccountId: borrower!.id, originKind: "direct", causeKind: null,
            claimedByMachineId: worker.id, state: "running", scheduledAt: new Date(0), dueAt: new Date(0),
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "{}",
            assignments: { create: { machineId: worker.id, admittedMachineInstallationId: installationId } },
        } });
        const workflowOf = new Map([["run-of-a-workflow", workflow.id], ["run-of-an-unknown-workflow", crypto.randomUUID()]]);
        const app = createAuthenticatedTestApp();
        app.decorate("forwardRpcForUser", async request => {
            const { requestNonce, serverIdentityId, requestingAccountId, workerMachineId, executionRunId } =
                DaemonExecutionRunBrokerAuthorityRequestV1Schema.parse(request.params);
            const workflowRunId = workflowOf.get(executionRunId);
            return { ok: true, verifiedMachineInstallationId: installationId, result: { status: "current", requestNonce, serverIdentityId,
                requestingAccountId, workerMachineId, executionRunId, occurrenceId: "one", parentSessionId: null,
                ...(workflowRunId ? { workflowRunId } : {}), intent: "agent", runtimeState: "idle",
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: "direct" } } };
        });
        registerTeamCredentialResourceRoutes(app);
        try {
            const open = async (accountId: string, executionRunId = "own-run") => (await app.inject({ method: "POST",
                url: teamCredentialDirectMaterialPathV1({ teamId: null, resourceId: resource.id }), headers: { "x-test-user-id": accountId },
                payload: { resourceId: resource.id, slot: { kind: "provider_model" }, sourceMemberKey,
                    consumer: { kind: "execution_run", executionRunId, workerMachineId: worker.id } } })).json();
            const refused = { status: "unavailable", reason: "access_removed" };
            expect(await open(borrower!.id)).toMatchObject({ status: "ready" });
            expect(await open(borrower!.id, "run-of-a-workflow")).toEqual(refused);
            expect(await open(borrower!.id, "run-of-an-unknown-workflow")).toEqual(refused);
            for (const other of [host!, await db.account.create({ data: { encryptionMode: "plain" } })]) {
                expect(await open(other.id)).toEqual(refused);
            }
            const withdrawn = await app.inject({ method: "POST", url: "/v1/teams/credential-resources/audience/set",
                headers: { "x-test-user-id": lender!.id }, payload: { resourceId: resource.id, expectedRevision: resource.revision,
                    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] } });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            // The same Run reconnects or is resumed: what was lent is gone.
            expect(await open(borrower!.id)).toEqual(refused);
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

            const legacyCopies = () => db.teamCredentialRecipientMaterial.findMany({ where: { resourceId: resource.id } });
            const deliveryActivity = () => db.teamCredentialActivityEvent.findMany({ where: { resourceId: resource.id } });
            const copiesBeforeCloud = await legacyCopies();
            await db.teamCredentialActivityEvent.deleteMany({ where: { resourceId: resource.id, kind: "direct_delivered" } });
            const activityBeforeCloud = await deliveryActivity();
            for (const url of ["https://api.happier.dev", "https://api-alpha.happier.dev"]) {
                vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", url);
                try {
                    const refused = await openMaterial();
                    expect.soft(refused.statusCode, url).toBe(503);
                    expect.soft(refused.json(), url).toEqual({ error: "broker_operation_unavailable" });
                    await expect.soft(legacyCopies()).resolves.toEqual(copiesBeforeCloud);
                    await expect.soft(deliveryActivity()).resolves.toEqual(activityBeforeCloud);
                } finally {
                    vi.unstubAllEnvs();
                }
            }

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

    it.each(["Team", "friend"] as const)("reports sign-out on a %s share with stale and withdrawn Direct material", async audience => {
        const fixture = await createTeamDirectActionMaterialFixture({
            homeServerIdentityId: await getOrCreateServerIdentityId(process.env),
            personalShare: audience === "friend",
        });
        const { custodian, recipient, resource, sourceAccount, sourceMemberKey } = fixture;
        if (audience === "friend") await db.teamMembership.delete({ where: { id: fixture.membership.id } });
        const session = await db.session.create({ data: {
            accountId: recipient.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain",
        } });
        const slot = { kind: "connected_service_purpose", purpose: fixture.purpose } as const;
        await db.sessionTeamCredentialBinding.create({ data: {
            sessionId: session.id, slotKind: "connected_service_purpose:direct",
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1(slot)),
            resourceId: resource.id, resourceRevision: resource.revision,
        } });
        const { createRequesterTeamCredentialDirectMaterialClient } = await importTestModule<{
            createRequesterTeamCredentialDirectMaterialClient(input: Readonly<{
                credentials: Readonly<{ token: string; encryption: null }>;
                serverHttpBaseUrl: string; readAccountEncryptionMode(): Promise<"plain">;
            }>): DirectMaterialClient;
        }>("../../../../../cli/src/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient");
        const app = createAuthenticatedTestApp();
        app.addHook("onRequest", async request => {
            const account = request.headers.authorization === "Bearer borrower" ? recipient : custodian;
            request.headers["x-test-user-id"] = account.id;
            request.authTokenEpoch = account.tokenEpoch;
        });
        registerTeamCredentialResourceRoutes(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const address = app.server.address();
            if (!address || typeof address === "string") throw new Error("expected TCP test address");
            const createClient = (token: string) => createRequesterTeamCredentialDirectMaterialClient({
                credentials: { token, encryption: null }, serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
                readAccountEncryptionMode: async () => "plain",
            });
            const client = createClient("borrower");
            const sessionOpen = { teamId: resource.teamId, resourceId: resource.id, slot, disclosedMember: sourceAccount,
                consumer: { kind: "session" as const, sessionId: session.id } };
            const path = teamCredentialDirectMaterialPathV1(sessionOpen);
            const headers = { authorization: "Bearer custodian" };
            await expect(client.open(sessionOpen)).resolves.toMatchObject({
                ok: true, payload: { material: { credential: { values: { token: fixture.primary.token } } } },
            });

            const credentialPath = "/v4/connect/qualified/credential";
            const authenticationModeId = "api-key";
            const nextCredential = { v: 1 as const, values: { token: "replacement-fixture-token" } };
            const updated = await app.inject({ method: "POST", url: credentialPath, headers, payload: {
                ref: sourceAccount, authenticationModeId, content: { t: "plain", v: nextCredential }, metadata: { scopes: [] },
                expectedCredentialRevision: fixture.primary.credentialRevision, expectedConfigurationRevision: null,
            } });
            expect(updated.statusCode).toBe(200);
            const { credentialRevision } = QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(updated.json());
            expect(credentialRevision).not.toBe(fixture.primary.credentialRevision);
            const movedSource = await client.open(sessionOpen);
            expect(movedSource).toEqual({ ok: false, reason: "source_changed" });

            const updateHealth = async (needsReauth: boolean) => {
                const response = await app.inject({ method: "PATCH", url: `${credentialPath}/health`, headers, payload: {
                    ref: sourceAccount, expectedCredentialRevision: credentialRevision, expectedConfigurationRevision: null,
                    health: needsReauth
                        ? { v: 1, status: "needs_reauth", reconnectRequired: true, providerErrorCode: "invalid_grant" }
                        : { v: 1, status: "connected", reconnectRequired: false },
                } });
                expect(response.statusCode).toBe(200);
            };
            await updateHealth(true);
            const reconnect = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
            const { teamId: _teamId, ...openBody } = sessionOpen;
            const expectReconnect = async () => {
                const unavailable = await app.inject({ method: "POST", url: path,
                    headers: { authorization: "Bearer borrower" }, payload: openBody });
                expect.soft({ status: unavailable.statusCode, body: unavailable.json() }).toEqual({
                    status: teamCredentialErrorHttpStatusV1(reconnect), body: { error: reconnect },
                });
                await expect.soft(client.open(sessionOpen)).resolves.toEqual({ ok: false, operationError: { error: reconnect } });
            };
            await expectReconnect();
            await expect(createClient("custodian").open(sessionOpen)).resolves.toEqual({ ok: false, reason: "access_removed" });
            await expect(client.open({ ...sessionOpen, disclosedMember: { ...sourceAccount, accountId: "unpublished" } }))
                .resolves.toEqual({ ok: false, reason: "source_changed" });

            await updateHealth(false);
            await expect(client.open(sessionOpen)).resolves.toEqual({ ok: false, reason: "source_changed" });
            const prepared = await app.inject({
                method: "GET", url: `${path}?view=preparation&sourceMemberKey=${sourceMemberKey}`, headers,
            });
            expect(prepared.statusCode).toBe(200);
            const preparation = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(prepared.json());
            const { projectTeamCredentialDirectSourceCurrentnesses, resolveTeamCredentialResourceSourceInTx } = await import("./resourceSourceResolver");
            const resolution = await inTx(tx => resolveTeamCredentialResourceSourceInTx(tx, {
                custodianAccountId: custodian.id, source: preparation.source,
            }));
            const [member] = projectTeamCredentialDirectSourceCurrentnesses(preparation.source, resolution);
            if (!member?.sourceVersion) throw new Error("Expected a current Connected Account version");
            const stored = createTeamCredentialDirectMaterialStoredV1({ recipientMode: "plain", payload: {
                ...fixture.payload, sourceVersion: member.sourceVersion,
                material: { kind: "qualified_connected_account", authenticationModeId, credential: nextCredential, configuration: null },
            } });
            const published = await app.inject({ method: "PUT", url: path, headers, payload: { items: [{
                recipientAccountId: recipient.id, sourceMemberKey, sourceVersion: member.sourceVersion, recipientMode: "plain",
                recipientContentPublicKeyFingerprint: null, stored, expectedResourceRevision: preparation.resourceRevision,
                expectedStoredSourceVersion: fixture.sourceVersion, expectedPublishedSourceVersion: preparation.publishedSourceVersion,
            }] } });
            expect(published.statusCode).toBe(200);
            expect(TeamCredentialDirectMaterialUpsertResponseV1Schema.parse(published.json()).results)
                .toEqual([expect.objectContaining({ status: "stored" })]);
            await expect(client.open(sessionOpen)).resolves.toMatchObject({
                ok: true, payload: { material: { credential: nextCredential } },
            });

            await updateHealth(true);
            const { plainShareAdmission } = await importTestModule<{ plainShareAdmission(): unknown }>(
                "../../../../../cli/src/providers/broker/teamCredentialShareAdmission.testkit");
            const { createDaemonTeamCredentialDirectMaterialReconciler } = await importTestModule<{
                createDaemonTeamCredentialDirectMaterialReconciler(input: Readonly<{
                    token: string; accountId: string; serverUrl: string; shareAdmission: unknown;
                    homeDomainAction: NonNullable<ActionExecutorDeps["homeDomainAction"]>;
                    listAccounts(): Promise<ReturnType<typeof QualifiedConnectedAccountListResponseV4Schema.parse>>;
                    establishedRuntimeOwner: Readonly<{ readMaterialSnapshot(): never }>;
                    readGroup(): never; resolveProviderSource(): never;
                }>): Readonly<{ reconcile(reason: "account-changes"): Promise<unknown> }>;
            }>("../../../../../cli/src/daemon/connectedServices/directMaterial/daemonTeamCredentialDirectMaterialReconciler");
            const daemon = createDaemonTeamCredentialDirectMaterialReconciler({
                token: "custodian", accountId: custodian.id, serverUrl: `http://127.0.0.1:${address.port}`,
                shareAdmission: plainShareAdmission(),
                homeDomainAction: async ({ input }) => {
                    const response = await app.inject({ method: "POST", url: "/v1/teams/credential-resources/list",
                        headers: { ...headers, "content-type": "application/json" }, payload: JSON.stringify(input) });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
                listAccounts: async () => {
                    const query = new URLSearchParams({ service: JSON.stringify(sourceAccount.service) });
                    const response = await app.inject({ url: `/v4/connect/qualified/accounts?${query}`, headers });
                    expect(response.statusCode).toBe(200);
                    return QualifiedConnectedAccountListResponseV4Schema.parse(response.json());
                },
                establishedRuntimeOwner: { readMaterialSnapshot: () => { throw new Error("Signed-out material must not be read"); } },
                readGroup: () => { throw new Error("The share pins a Connected Account"); },
                resolveProviderSource: () => { throw new Error("The share pins a Connected Account"); },
            });
            await expect(daemon.reconcile("account-changes")).resolves.toMatchObject({
                failures: [{ sourceMemberKey, reason: "source_unavailable" }],
            });
            const cleared = await app.inject({
                method: "GET", url: `${path}?view=preparation&sourceMemberKey=${sourceMemberKey}`, headers,
            });
            expect(cleared.statusCode).toBe(200);
            const withdrawnPreparation = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse(cleared.json());
            expect(withdrawnPreparation.publishedSourceVersion).toBeNull();
            expect(withdrawnPreparation.recipients.find(item => item.recipientAccountId === recipient.id))
                .toMatchObject({ expectedStoredSourceVersion: null });
            await expectReconnect();
            await expect(createClient("custodian").open(sessionOpen)).resolves.toEqual({ ok: false, reason: "access_removed" });
            await expect(client.open({ ...sessionOpen, disclosedMember: { ...sourceAccount, accountId: "unpublished" } }))
                .resolves.toEqual({ ok: false, reason: "source_changed" });

            await updateHealth(false);
            await expect(client.open(sessionOpen)).resolves.toEqual({ ok: false, reason: "source_changed" });
            await updateHealth(true);
            const withdrawn = await app.inject({
                method: "POST", url: "/v1/teams/credential-resources/audience/set", headers,
                payload: { resourceId: resource.id, expectedRevision: resource.revision, allMembersAllowedRoutes: null,
                    groupGrants: [], memberGrants: [], ...(audience === "friend" ? { accountGrants: [] } : {}) },
            });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            await expect(client.open(sessionOpen)).resolves.toEqual({ ok: false, reason: "access_removed" });
        } finally {
            await app.close();
        }
    });

    it("reports Pool member health only while that exact member is published", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Rotated Direct Pool" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const service = { pluginId: "example.accounts", localId: "service" };
        const selected = { service, accountId: "selected" };
        const replacement = { service, accountId: "replacement" };
        const credential = { v: 1 as const, values: { token: "fixture-pool-member-token" } };
        const mode = "api-key";
        const groupRef = { service, groupId: "shared-pool" };
        const headers = { "x-test-user-id": owner.id };
        const app = createAuthenticatedTestApp();
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        registerTeamCredentialResourceRoutes(app);
        try {
            const writeSource = async (ref: typeof selected) => {
                const result = await mutateQualifiedConnectedServiceCredential({
                    accountId: owner.id, ref, authenticationModeId: mode,
                    content: { t: "plain", v: credential }, metadata: { kind: "token", scopes: [] },
                    expectedCredentialRevision: null, directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
                    contributionContractVersion: "test-contribution",
                });
                if (result.status !== "written") throw new Error(`Pool source write failed: ${result.status}`);
                return result.credentialRevision;
            };
            const selectedRevision = await writeSource(selected);
            const replacementRevision = await writeSource(replacement);
            const groupMutation = async (url: string, payload: object) => {
                const response = await app.inject({ method: "POST", url, headers, payload });
                expect(response.statusCode).toBe(200);
                return QualifiedConnectedAccountGroupResponseV4Schema.parse(response.json()).group;
            };
            let group = await groupMutation("/v4/connect/qualified/groups", { service, group: { groupId: groupRef.groupId } });
            const groupMemberInput = (connectedAccountId: string) => ({
                group: groupRef, connectedAccountId, expectedGeneration: group.generation,
                expectedIncarnation: group.incarnation, expectedRuntimeStateRevision: group.runtimeStateRevision,
            });
            for (const member of [selected, replacement]) {
                group = await groupMutation("/v4/connect/qualified/group/members", groupMemberInput(member.accountId));
            }
            group = await groupMutation("/v4/connect/qualified/group/active-account", groupMemberInput(selected.accountId));
            expect(group.activeConnectedAccountId).toBe(selected.accountId);

            const source = { v: 1, kind: "connected_pool", target: { kind: "group", ...groupRef }, poolIncarnation: group.incarnation };
            const resource = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: owner.id, displayName: storedPlainPrivateLabel("Shared Pool"),
                disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: "direct", sourceBindingJson: JSON.stringify(source),
            } });
            const { projectTeamCredentialDirectSourceCurrentnesses, resolveTeamCredentialResourceSourceInTx } = await import("./resourceSourceResolver");
            const resolution = await inTx(tx => resolveTeamCredentialResourceSourceInTx(tx, { custodianAccountId: owner.id, source }));
            const members = projectTeamCredentialDirectSourceCurrentnesses(source, resolution);
            expect(members.map(({ sourceMember }) => sourceMember)).toEqual(expect.arrayContaining(
                [selected, replacement].map(ref => ({ kind: "connected_account", service, connectedAccountId: ref.accountId })),
            ));
            const homeServerIdentityId = await getOrCreateServerIdentityId(process.env);
            for (const { sourceMember, sourceVersion } of members) {
                if (!sourceVersion) throw new Error("Missing published Pool source version");
                const stored = createTeamCredentialDirectMaterialStoredV1({ recipientMode: "plain", payload: {
                    v: 1, domain: "happier.team-credential-direct-material", homeServerIdentityId,
                    teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision, recipientAccountId: recipient.id,
                    sourceMember, sourceVersion,
                    material: { kind: "qualified_connected_account", authenticationModeId: mode, credential, configuration: null },
                } });
                await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
                    actorAccountId: owner.id, resourceId: resource.id, recipientAccountId: recipient.id,
                    sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(sourceMember), sourceVersion, recipientMode: "plain",
                    recipientContentPublicKeyFingerprint: null, stored, expectedResourceRevision: resource.revision,
                    expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null,
                }))).resolves.toMatchObject({ ok: true });
            }
            const purpose = { consumer: { pluginId: "example.agent", localId: "runtime" }, purpose: "model-request" };
            const slot = { kind: "connected_service_purpose", purpose } as const;
            const session = await db.session.create({ data: { accountId: recipient.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" } });
            await db.sessionTeamCredentialBinding.create({ data: {
                sessionId: session.id, slotKind: "connected_service_purpose:direct", slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1(slot)),
                resourceId: resource.id, resourceRevision: resource.revision,
            } });
            const openSelected = async () => {
                const response = await app.inject({
                    method: "POST", url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                    headers: { "x-test-user-id": recipient.id }, payload: {
                        resourceId: resource.id, slot, disclosedMember: selected, consumer: { kind: "session", sessionId: session.id },
                    },
                });
                return { status: response.statusCode, body: response.json() };
            };
            expect(await openSelected()).toMatchObject({ status: 200, body: { status: "ready" } });
            group = await groupMutation("/v4/connect/qualified/group/active-account", groupMemberInput(replacement.accountId));
            expect(group.activeConnectedAccountId).toBe(replacement.accountId);
            const updateHealth = async (ref: typeof selected, expectedCredentialRevision: string, needsReauth: boolean) => {
                const response = await app.inject({
                    method: "PATCH", url: "/v4/connect/qualified/credential/health", headers,
                    payload: {
                        ref, expectedCredentialRevision, expectedConfigurationRevision: null,
                        health: needsReauth
                            ? { v: 1, status: "needs_reauth", reconnectRequired: true, providerErrorCode: "invalid_grant" }
                            : { v: 1, status: "connected", reconnectRequired: false },
                    },
                });
                expect(response.statusCode).toBe(200);
            };

            await updateHealth(selected, selectedRevision, true);
            const reconnect = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
            expect.soft(await openSelected()).toEqual({ status: teamCredentialErrorHttpStatusV1(reconnect), body: { error: reconnect } });

            await updateHealth(selected, selectedRevision, false);
            await updateHealth(replacement, replacementRevision, true);
            expect.soft(await openSelected()).toMatchObject({ status: 200, body: { status: "ready" } });

            await updateHealth(selected, selectedRevision, true);
            const published = members.find(({ sourceMember }) => sourceMember.kind === "connected_account"
                && sourceMember.connectedAccountId === selected.accountId);
            if (!published?.sourceVersion) throw new Error("Missing selected Pool member version");
            const withdrawn = await app.inject({
                method: "DELETE", url: teamCredentialDirectMaterialPathV1({ teamId: team.id, resourceId: resource.id }), headers,
                payload: { sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(published.sourceMember),
                    expectedResourceRevision: resource.revision, expectedPublishedSourceVersion: published.sourceVersion },
            });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(await openSelected()).toEqual({ status: 200, body: { status: "unavailable", reason: "source_changed" } });
        } finally {
            await app.close();
        }
    });

    it('refuses Connected Account material for the Provider catalog consumer', async () => {
        const [owner, recipient] = await Promise.all(['plain', 'plain'].map(() =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Connected Account share' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner!.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient!.id, role: 'member' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: recipient!.id, metadata: '{}', active: true } });
        const account = { service: { pluginId: 'example.accounts', localId: 'service' }, accountId: 'source' };
        const mode = 'api-key';
        const credential = { v: 1 as const, values: { token: 'fixture-connected-account-token' } };
        expect(await mutateQualifiedConnectedServiceCredential({
            accountId: owner!.id, ref: account, authenticationModeId: mode,
            content: { t: 'plain', v: credential }, metadata: { kind: 'token', scopes: [] }, expectedCredentialRevision: null,
            directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1, contributionContractVersion: 'test-contribution',
        })).toMatchObject({ status: 'written' });
        const incarnation = await db.serviceAccountToken.findFirstOrThrow({ where: {
            accountId: owner!.id, ...createServiceAccountTokenIdentityFields({ ref: account, authenticationModeId: mode }),
        } });
        const source = { v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: incarnation.id };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner!.id, displayName: storedPlainPrivateLabel('Connected Account'),
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
            allMembersDeliveryMode: 'direct', sourceBindingJson: JSON.stringify(source),
        } });
        const { projectTeamCredentialDirectSourceCurrentnesses, resolveTeamCredentialResourceSourceInTx } = await import('./resourceSourceResolver');
        const resolution = await inTx(tx => resolveTeamCredentialResourceSourceInTx(tx, { custodianAccountId: owner!.id, source }));
        const current = projectTeamCredentialDirectSourceCurrentnesses(source, resolution)[0]!;
        const sourceVersion = current.sourceVersion!;
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(current.sourceMember);
        const stored = createTeamCredentialDirectMaterialStoredV1({ recipientMode: 'plain', payload: {
            v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: await getOrCreateServerIdentityId(process.env),
            teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision, recipientAccountId: recipient!.id,
            sourceMember: current.sourceMember, sourceVersion,
            material: { kind: 'qualified_connected_account', authenticationModeId: mode, credential, configuration: null },
        } });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: owner!.id, resourceId: resource.id, recipientAccountId: recipient!.id,
            sourceMemberKey, sourceVersion, recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, stored,
            expectedResourceRevision: resource.revision, expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null,
        }))).resolves.toMatchObject({ ok: true });
        const app = createAuthenticatedTestApp();
        registerTeamCredentialResourceRoutes(app);
        try {
            const open = (slot: TeamCredentialDirectMaterialOpenRequestV1['slot'], consumer: TeamCredentialDirectMaterialOpenRequestV1['consumer']) =>
                app.inject({ method: 'POST', url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`,
                    headers: { 'x-test-user-id': recipient!.id }, payload: { resourceId: resource.id, slot,
                        ...(slot.kind === 'connected_service_purpose' ? { disclosedMember: account } : { sourceMemberKey }), consumer } });
            const purpose = { consumer: { pluginId: 'example.agent', localId: 'runtime' }, purpose: 'model-request' };
            const slot = { kind: 'connected_service_purpose', purpose } as const;
            const session = await db.session.create({ data: { accountId: recipient!.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
            await db.sessionTeamCredentialBinding.create({ data: { sessionId: session.id,
                slotKind: 'connected_service_purpose:direct', slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1(slot)),
                resourceId: resource.id, resourceRevision: resource.revision } });
            expect((await open(slot, { kind: 'session', sessionId: session.id })).json()).toMatchObject({ status: 'ready' });
            expect((await open({ kind: 'provider_model' },
                { kind: 'provider_model_catalog', machineId: machine.id, expectedResourceRevision: resource.revision })).json())
                .toEqual({ status: 'unavailable', reason: 'access_removed' });
        } finally {
            await app.close();
        }
    });

    it.each([
        { custom: false, policy: 'team_context_required' },
        { custom: true, policy: 'team_visibility_required' },
        { custom: true, policy: 'personal_allowed' },
    ] as const)("discovers a direct Provider share with its owner offline (custom: $custom, policy: $policy)", async ({ custom, policy }) => {
        const { mkdtemp, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
        const { sessionModelSelectionV2TeamBindingIntent } = await import('@happier-dev/protocol/providers/selection/v2');
        const { grantRequiredTeamVisibilityAndValidateBindingInTx, readAcceptedSessionTeamCredentialProviderModelBindingInTx,
            writeSessionTeamCredentialBindingsInTx } = await import('./sessionBinding');
        const { TEST_AUTHENTICATION } = await import('./sessionBinding.testkit');
        const { createServerRpcForwarder } = await import('@/app/api/socket/serverRpcForwarder');
        const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
        const { RpcHandlerManager } = await importTestModule<{
            RpcHandlerManager: typeof import('../../../../../cli/src/api/rpc/RpcHandlerManager').RpcHandlerManager;
        }>('../../../../../cli/src/api/rpc/RpcHandlerManager');
        const { authorizeMachineRpcRequest } = await importTestModule<{
            authorizeMachineRpcRequest: typeof import('../../../../../cli/src/api/machine/machineRpcAuthorization').authorizeMachineRpcRequest;
        }>('../../../../../cli/src/api/machine/machineRpcAuthorization');
        const { registerMachineProviderRpcHandlers } = await importTestModule<{
            registerMachineProviderRpcHandlers: typeof import('../../../../../cli/src/api/machine/rpcHandlers.providers').registerMachineProviderRpcHandlers;
        }>('../../../../../cli/src/api/machine/rpcHandlers.providers');
        const { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema } = await import('@happier-dev/protocol/teams/credentials/resourceV1');
        const { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderContributionV1Schema, ProviderSettingsV1Schema,
            formatSharedSavedSecretRefV1, sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol');
        const { mergeTeamCredentialCatalogResourcesV1 } = await import('@happier-dev/protocol/teams');
        const { createTeamCredentialDirectMaterialClient } = await import('@happier-dev/protocol/teams/credentials/directMaterialOpenerV1');
        const { OPENAI_PROVIDER_CONTRIBUTION } = await importTestModule<{
            OPENAI_PROVIDER_CONTRIBUTION: unknown;
        }>('../../../../../../packages/plugins/openai-models/src/provider/contribution');
        const { PLUGIN_MANIFEST, CODEX_PROVIDER_BINDING_ADAPTER_V1 } = {
            ...await importTestModule<{ PLUGIN_MANIFEST: { contributes: { agents: readonly unknown[] }; id: string } }>(
                '../../../../../../packages/plugins/codex/src/manifest'),
            ...await importTestModule<{ CODEX_PROVIDER_BINDING_ADAPTER_V1: unknown }>(
                '../../../../../../packages/plugins/codex/src/agent/providerBinding/adapter'),
        };
        const { resolveProviderConnectionForMachine } = await importTestModule<
            typeof import('../../../../../cli/src/providers/registry')
        >('../../../../../cli/src/providers/registry/index');
        const { resolveProviderConnectionDirectSourceSnapshot } = await importTestModule<
            typeof import('../../../../../cli/src/providers/broker/providerConnectionSource')
        >('../../../../../cli/src/providers/broker/providerConnectionSource');
        const { createProviderConnectionTeamCredentialSourceSnapshot } = await importTestModule<
            typeof import('../../../../../cli/src/providers/broker/teamCredentialSourceSnapshot')
        >('../../../../../cli/src/providers/broker/teamCredentialSourceSnapshot');
        const { createSavedSecretMaterializerFromSnapshotV1 } = await importTestModule<
            typeof import('../../../../../cli/src/settings/secrets/savedSecretCatalog')
        >('../../../../../cli/src/settings/secrets/savedSecretCatalog');
        const { PLUGIN_MANIFEST: openCodeManifest } = await importTestModule<
            typeof import('../../../../../../packages/plugins/opencode/src/manifest')
        >('../../../../../../packages/plugins/opencode/src/manifest');
        const { OPENCODE_CONFIG_CONTENT_ENV_KEY, OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } = await importTestModule<
            typeof import('../../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter')
        >('../../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter');
        type RuntimeFactory = typeof import('../../../../../cli/src/providers/modelManagement/runtimeServices').createRuntimeProviderModelManagementServices;
        const { createRuntimeProviderModelManagementServices } = await importTestModule<{
            createRuntimeProviderModelManagementServices: RuntimeFactory;
        }>('../../../../../cli/src/providers/modelManagement/runtimeServices');
        const { createProviderProbeHttpClient } = await importTestModule<{
            createProviderProbeHttpClient: typeof import('../../../../../cli/src/providers/probe/client').createProviderProbeHttpClient;
        }>('../../../../../cli/src/providers/probe/client');
        const { readSessionTeamCredentialProviderModels, readSessionTeamCredentialApplications } = await importTestModule<
            typeof import('../../../../../cli/src/session/services/sessionTeamCredentialProviderCatalog')
        >('../../../../../cli/src/session/services/sessionTeamCredentialProviderCatalog');
        const { openSessionTeamCredentialProviderBinding } = await importTestModule<{
            openSessionTeamCredentialProviderBinding: typeof import('../../../../../cli/src/providers/broker/sessionTeamCredentialProviderBinding').openSessionTeamCredentialProviderBinding;
        }>('../../../../../cli/src/providers/broker/sessionTeamCredentialProviderBinding');
        const { createDaemonTeamCredentialDirectMaterialOpen } = await importTestModule<{
            createDaemonTeamCredentialDirectMaterialOpen: typeof import('../../../../../cli/src/daemon/providers/teamCredentialDirectMaterialComposition').createDaemonTeamCredentialDirectMaterialOpen;
        }>('../../../../../cli/src/daemon/providers/teamCredentialDirectMaterialComposition');
        const [owner, recipient, outsider] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Shared Provider catalog' } });
        const otherTeam = await db.team.create({ data: { name: 'Other Team' } });
        await db.teamMembership.create({ data: { teamId: otherTeam.id, accountId: recipient!.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner!.id, role: 'owner' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient!.id, role: 'member' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: recipient!.id,
            metadata: '{}', kind: 'persistent', active: true } });
        const outsiderMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: outsider!.id,
            metadata: '{}', kind: 'persistent', active: true } });
        const definition = ProviderContributionV1Schema.parse(OPENAI_PROVIDER_CONTRIBUTION);
        const identity = { pluginId: 'happier.provider.openai', localId: definition.id };
        const application = { agentTargetKey: 'agent:happier.agent.codex/codex', implementationIdentity: identity,
            endpointTemplateId: 'openai-responses', protocol: 'openai-responses' } as const;
        const allowed = 'gpt-5.1';
        const anotherAllowed = 'gpt-5.1-mini';
        const excluded = 'gpt-5.2';
        const connectionId = 'pc_direct_catalog' as ProviderConnectionId;
        const key = 'fixture-provider-catalog-secret';
        const privateTemplateName = 'Private template fixture';
        const privateConnectionName = 'Private connection fixture';
        const providerUrl = 'http://127.0.0.1:8080/v1';
        const ownerMachineId = 'source-machine';
        const providersByContributionKey = new Map(custom ? [] : [[`${identity.pluginId}/${identity.localId}`,
            { pluginId: identity.pluginId, identity, definition, provenance: 'first_party' as const, source: { kind: 'bundled' as const } }]]);
        const customProbe = custom && policy === 'personal_allowed';
        const customSource = () => {
            const secretId = 'provider-key';
            const unconfirmed = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
                connections: [{ v: 1, id: connectionId, role: 'named', displayName: privateConnectionName, displayNameMode: 'custom',
                    revision: 1, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: { v: 1, name: privateTemplateName,
                        endpointTemplates: [{ id: 'chat', protocol: 'openai-chat', baseUrl: providerUrl,
                            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
                        credential: { kind: 'apiKey', slotId: 'apiKey', required: true,
                            transports: [{ id: 'bearer', protocols: ['openai-chat'], uses: customProbe ? ['runtime', 'probe'] : ['runtime'],
                                destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
                        catalog: customProbe ? { source: 'probe', manualModelPolicy: 'catalog-only',
                            probes: [{ endpointTemplateId: 'chat', path: '/v1/models', parser: 'openai-models' }] }
                            : { source: 'manual', manualModelPolicy: 'allowed' },
                    } } }],
                manualModelsByConnectionId: customProbe ? {} : { [connectionId]: [{ id: allowed, addedAt: 1 }, { id: excluded, addedAt: 1 }] },
                secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: formatSharedSavedSecretRefV1(secretId) } } },
            });
            const registry = { providersByContributionKey };
            const dnsEvidenceByEndpointUrl = new Map([[providerUrl, ['127.0.0.1']]]);
            const facts = { connectionId, machineId: ownerMachineId, registry, dnsEvidenceByEndpointUrl };
            const resolved = resolveProviderConnectionForMachine({ ...facts, providerSettings: unconfirmed });
            if (resolved.status !== 'resolved') throw new Error('Expected a resolved Provider connection');
            const { connectionSecurityFingerprint, endpointSetFingerprint } = resolved.record;
            const source = { v: 1 as const, kind: 'provider_connection' as const, connectionId, credentialSlotId: 'apiKey', connectionSecurityFingerprint };
            const providerSettings = ProviderSettingsV1Schema.parse({ ...unconfirmed, machineGrants: [{
                v: 1, connectionId, machineId: ownerMachineId, connectionSecurityFingerprint, endpointSetFingerprint, confirmedAt: 1,
            }] });
            const accountSettings = AccountSettingsSchema.parse({});
            const savedSecretMaterializer = createSavedSecretMaterializerFromSnapshotV1({
                source: 'cache', scopeKey: owner!.id, settings: accountSettings, settingsVersion: 1, loadedAtMs: 1,
                settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready',
                savedSecretResources: [{ resourceId: secretId, ownerAccountId: owner!.id, displayName: 'Gateway key', kind: 'apiKey',
                    encryptionMode: 'plain', revision: 1, materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({
                        resourceId: secretId, mode: 'plain', content: { v: 1, name: 'Gateway key', kind: 'apiKey', value: key },
                    }) }],
            });
            const admitted = resolveProviderConnectionDirectSourceSnapshot({ ...facts, source, accountSettings, providerSettings, savedSecretMaterializer });
            if (!admitted.ok) throw new Error(admitted.error.code);
            const published = createProviderConnectionTeamCredentialSourceSnapshot({
                sourceAccountId: owner!.id, expected: admitted.snapshot, resolvedCredential: { kind: 'apiKey', value: key },
                isPersistedSourceCurrent: () => true, isProviderSourceCurrent: () => true,
            });
            if (!published) throw new Error('Expected publishable Direct material');
            return { source, ...published };
        };
        const published = custom ? customSource() : null;
        const source = published?.source ?? { v: 1, kind: 'provider_connection', connectionId,
            connectionSecurityFingerprint: 'connection-security:v1:' + 'a'.repeat(43), credentialSlotId: 'apiKey' };
        const sourceMember = { kind: 'provider_credential_slot' as const, connectionId: source.connectionId, credentialSlotId: source.credentialSlotId };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = published?.currentness.sourceVersion ?? 'direct-provider-catalog-v1';
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner!.id, displayName: storedPlainPrivateLabel('Shared Provider'),
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: policy,
            sourceBindingJson: JSON.stringify(source),
            requestPolicyJson: JSON.stringify({ allowedModelIds: [allowed, anotherAllowed], allowedProtocolKinds: [custom ? 'openai_chat_completions' : 'openai_responses'], reasoningEffort: null }),
            memberGrants: { create: { teamMembershipId: member.id, deliveryMode: 'direct' } },
        } });
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const stored = createTeamCredentialDirectMaterialStoredV1({ recipientMode: 'plain', payload: {
            v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: serverIdentityId,
            teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision, recipientAccountId: recipient!.id,
            sourceMember, sourceVersion, material: published?.material ?? { kind: 'provider_api_key', value: key, runtimeBinding: {
                provider: { identity, definitionRevision: 1 },
                endpoints: [{ endpointTemplateId: application.endpointTemplateId, protocol: application.protocol,
                    normalizedUrl: 'http://127.0.0.1:8080/v1', publicHeaders: {}, credentialTransport: definition.credential!.transports[0]! }],
            } },
        } });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: owner!.id, resourceId: resource.id, recipientAccountId: recipient!.id,
            sourceMemberKey, sourceVersion, recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, stored,
            expectedResourceRevision: resource.revision, expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null,
        }))).resolves.toMatchObject({ ok: true });
        const app = createAuthenticatedTestApp();
        const post = (url: string, payload: object, accountId = recipient!.id) =>
            app.inject({ method: 'POST', url, payload, headers: { 'x-test-user-id': accountId } });
        const openPath = `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material`;
        const catalogPath = '/v1/teams/credential-resources/entitled/list';
        const materialClient = createTeamCredentialDirectMaterialClient({
            readRecipientEncryptionMaterial: async () => ({ mode: 'plain' }),
            fetchCurrent: async request => {
                const response = await post(openPath, { resourceId: request.resourceId, slot: request.slot,
                    ...('sourceMemberKey' in request ? { sourceMemberKey: request.sourceMemberKey } : {}), consumer: request.consumer });
                const raw = response.json();
                return raw.status === 'ready' ? { ...raw, ok: true }
                    : raw.status === 'unavailable' ? { ok: false, reason: raw.reason } : { ok: false, operationError: { error: raw.error } };
            },
        });
        const agent = custom
            ? { id: 'opencode', manifest: openCodeManifest, adapter: OPENCODE_PROVIDER_BINDING_ADAPTER_V1 }
            : { id: 'codex', manifest: PLUGIN_MANIFEST, adapter: CODEX_PROVIDER_BINDING_ADAPTER_V1 };
        type Lease = NonNullable<Parameters<RuntimeFactory>[0]['acquireRuntimeLease']> extends () => Promise<infer T> ? T : never;
        const lease = { source: 'active', durableRevision: 1, release: async () => {}, registry: { generation: 1,
            contributes: { providersByContributionKey, agentDefinitionsById: new Map([[agent.id, {
                definition: agent.manifest.contributes.agents[0], identity: { pluginId: agent.manifest.id, localId: agent.id },
            }]]) }, readPluginOccurrenceId: () => 'provider-occurrence',
            agentRuntimesByAgentId: new Map([[agent.id, { pluginId: agent.manifest.id, providerBinding: agent.adapter,
                isCurrent: () => true, retirementSignal: new AbortController().signal }]]),
        } } as unknown as Lease;
        const vendor = vi.fn(async (request: { headers: Readonly<Record<string, string>>; url: string; validatedAddresses: readonly string[] }) => {
            expect(request.url).toBe('http://127.0.0.1:8080/v1/models');
            expect(request.validatedAddresses).toEqual(['127.0.0.1']);
            if (request.headers.authorization !== `Bearer ${key}`) {
                return { status: 401, headers: {}, body: Buffer.from('{}') };
            }
            return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ data: [{ id: allowed }, { id: excluded }] })) };
        });
        const workingDir = await mkdtemp(join(tmpdir(), 'shared-provider-catalog-'));
        const models = createRuntimeProviderModelManagementServices({
            openDirectCatalogMaterial: materialClient.open,
            happyHomeDir: workingDir, machineId: machine.id, featureGate: { isEnabled: () => true },
            registry: lease.registry.contributes, getAccountSettingsSnapshot: () => null, acquireRuntimeLease: async () => lease,
            client: createProviderProbeHttpClient({ transport: vendor }),
            modelSettingsMutation: async () => { throw new Error('Unexpected settings mutation'); },
        });
        const unexpectedMutation = async () => { throw new Error('Unexpected Provider mutation'); };
        const rpc = new RpcHandlerManager({ scopePrefix: machine.id, localMachineId: machine.id,
            encryptionKey: new Uint8Array(32).fill(43), encryptionVariant: 'dataKey', logger: () => {},
            authorizeRequest: request => authorizeMachineRpcRequest(request, {
                machineId: machine.id, resolveCustodianAccountId: async () => recipient!.id,
                resolveInstallationId: () => 'recipient-installation', verifyMachineAdmission: async () => true,
            }),
        });
        registerMachineProviderRpcHandlers({
            rpcHandlerManager: rpc, machineId: machine.id, featureGate: { isEnabled: () => true },
            services: { ...models, prepareProfileMigrationSource: unexpectedMutation, describeConnections: unexpectedMutation,
                mutateConnection: unexpectedMutation, previewProfileMigration: unexpectedMutation,
                confirmProfileMigration: unexpectedMutation, confirmProfileMigrationConflict: unexpectedMutation },
        });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`;
        const socket = { id: 'recipient-daemon', timeout: () => ({ emitWithAck: async (
            event: string, request: Parameters<typeof rpc.handleRequest>[0],
        ) => {
            expect(event).toBe(SOCKET_RPC_EVENTS.REQUEST);
            expect(request.method).toBe(method);
            return rpc.handleRequest(request);
        } }) };
        type ForwarderIo = Parameters<typeof createServerRpcForwarder>[0]['io'];
        const io = { sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
            in: (room: string) => ({ timeout: () => ({ fetchSockets: async () =>
                room.startsWith(`rpc:${recipient!.id}:${machine.id}:`) ? [socket] : [] }) }) } as unknown as ForwarderIo;
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => [] }) });
        const forward = createServerRpcForwarder({ io });
        const homeCatalogResponses: string[] = [];
        app.decorate('forwardRpcForUser', async params => {
            const outcome = await forward(params);
            if (custom && outcome.ok) homeCatalogResponses.push(JSON.stringify(outcome.result));
            return outcome;
        });
        registerTeamCredentialResourceRoutes(app);
        const applications = custom ? readSessionTeamCredentialApplications({
            lease, agentId: agent.id, agentTargetKey: `agent:${agent.manifest.id}/${agent.id}`,
        }) : [];
        if (custom) expect(applications).toContainEqual(expect.objectContaining({ protocol: 'openai-chat' }));
        const pick = (executionMachineId?: string, primaryTeamId: string | null = team.id, useCustomAgent = custom) => post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, {
            teamIds: [team.id], resourceIds: [resource.id], ...(useCustomAgent ? { applications } : { application }),
            ...(executionMachineId ? { executionMachineId, plannedSession: {
                primaryTeamId, teamVisibilityTeamIds: primaryTeamId === team.id ? [team.id] : [],
            } } : {}) });
        try {
            const noMachine = await pick();
            expect(noMachine.statusCode, noMachine.body).toBe(200);
            expect(noMachine.json().resources[0]).toMatchObject({ readiness: { kind: 'available' }, providerModels: [] });
            const picker = await pick(machine.id);
            expect(picker.statusCode, picker.body).toBe(200);
            if (custom) {
                expect(homeCatalogResponses.length).toBeGreaterThan(0);
                for (const privateValue of [key, providerUrl, privateTemplateName, privateConnectionName]) {
                    expect(homeCatalogResponses.join('\n')).not.toContain(privateValue);
                }
            }
            const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(picker.json());
            const merge = (response: typeof page) => mergeTeamCredentialCatalogResourcesV1(
                [response.resources, ...(response.applicationPages ?? []).map(page => page.resources)], null,
                { requireProviderModels: true, providerApplications: applications },
            ).get(`${team.id}:${resource.id}`);
            const expectedApplication = custom ? { kind: 'custom_direct',
                agentTargetKey: `agent:${agent.manifest.id}/${agent.id}`, endpointTemplateId: 'chat', protocol: 'openai-chat' } : application;
            const offer = merge(page);
            expect(offer?.readiness).toEqual({ kind: 'available' });
            const rows = offer?.providerModels;
            expect(rows).toEqual([expect.objectContaining({ selection: expect.objectContaining({ modelId: allowed, deliveryMode: 'direct' }),
                application: expectedApplication, availability: 'available', direct: { sourceMemberKey, sourceVersion } })]);
            expect(picker.body).not.toContain(key);
            expect(picker.body).not.toContain(providerUrl);
            if (custom) {
                const incompatible = await pick(machine.id, team.id, false);
                expect(incompatible.statusCode, incompatible.body).toBe(200);
                expect(merge(TeamCredentialResourceDiscoveryPageV1Schema.parse(incompatible.json()))).toMatchObject({
                    readiness: { kind: 'broker_unavailable', reason: 'incompatible' },
                    deliveryUnavailableReason: 'provider_incompatible_with_agent', providerModels: [],
                });
            } else {
                expect(vendor).toHaveBeenCalled();
            }
            const personal = await pick(machine.id, custom ? null : otherTeam.id);
            expect(personal.statusCode, personal.body).toBe(200);
            expect(merge(TeamCredentialResourceDiscoveryPageV1Schema.parse(personal.json()))).toMatchObject(
                policy === 'personal_allowed' ? { readiness: { kind: 'available' }, providerModels: rows }
                    : { readiness: { kind: 'policy_denied', reason: policy }, providerModels: [] },
            );
            const { kind: _catalogDiscriminator, ...selection } = rows![0]!.selection;
            const session = await db.session.create({ data: { accountId: recipient!.id, primaryTeamId: team.id,
                tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
            const binding = sessionModelSelectionV2TeamBindingIntent({ v: 2, updatedAt: 1, ref: { source: 'team_resource', ...selection } },
                { application: rows![0]!.application, executionMachineId: machine.id });
            const sessionScope = { sessionId: session.id, accountId: recipient!.id, authentication: TEST_AUTHENTICATION };
            if (policy === 'team_visibility_required') {
                await expect(inTx(tx => grantRequiredTeamVisibilityAndValidateBindingInTx(tx, {
                    ...sessionScope, intent: binding, consentTeamId: team.id,
                }))).resolves.toEqual({ ok: true });
            }
            const changeModel = (modelId: string) => sessionModelSelectionV2TeamBindingIntent({
                v: 2, updatedAt: 2, ref: { source: 'team_resource', ...selection, modelId },
            });
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                ...sessionScope, intents: [binding],
            }))).resolves.toEqual({ ok: true });
            const readAcceptedBinding = () => inTx(tx => readAcceptedSessionTeamCredentialProviderModelBindingInTx(tx, session.id));
            const { providerModelSelection: _model, ...restatedBinding } = binding;
            const acceptedBinding = {
                ...restatedBinding,
                providerModelSelection: {
                    agentTargetKey: selection.agentTargetKey,
                    modelId: allowed,
                    application: rows![0]!.application,
                    executionMachineId: machine.id,
                },
            };
            await expect(readAcceptedBinding()).resolves.toEqual(acceptedBinding);
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                ...sessionScope, intents: [restatedBinding],
            }))).resolves.toEqual({ ok: true });
            await expect(readAcceptedBinding()).resolves.toEqual(acceptedBinding);
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                ...sessionScope, intents: [changeModel(excluded)],
            }))).resolves.toEqual({ ok: false, reason: 'model_not_allowed' });
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                ...sessionScope, intents: [{ ...restatedBinding, expectedResourceRevision: restatedBinding.expectedResourceRevision + 1 }],
            }))).resolves.toMatchObject({ ok: false, reason: 'resource_changed' });
            await expect(readAcceptedBinding()).resolves.toEqual(acceptedBinding);
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                ...sessionScope, intents: [changeModel(anotherAllowed)],
            }))).resolves.toEqual({ ok: true });
            const signal = new AbortController().signal;
            const start = (modelId: string) => openSessionTeamCredentialProviderBinding({
                sessionId: session.id, machineId: machine.id, agentId: agent.id, agentTargetKey: selection.agentTargetKey,
                modelId, binding,
                lease, materializationBaseDir: workingDir, signal,
                readCatalog: () => readSessionTeamCredentialProviderModels({
                    homeDomainAction: async request => (await post(catalogPath, request.input as object)).json(),
                    lease, agentId: agent.id, agentTargetKey: selection.agentTargetKey, resourceId: selection.resourceId,
                    teamId: selection.teamId, deliveryMode: 'direct', executionMachineId: machine.id, sessionId: session.id, signal,
                    application: rows![0]!.application,
                }),
                openTeamDirect: createDaemonTeamCredentialDirectMaterialOpen({ clientOpen: materialClient.open,
                    workerMachineId: machine.id, signal }),
            });
            const opened = await start(selection.modelId);
            expect(opened?.providerBinding).toMatchObject({ model: { id: allowed },
                upstream: { protocol: expectedApplication.protocol, normalizedUrl: providerUrl } });
            if (custom) {
                const env = opened!.environmentOverlay;
                expect(env.map(entry => entry.value)).toContain(key);
                const config = env.find(entry => entry.name === OPENCODE_CONFIG_CONTENT_ENV_KEY)?.value;
                expect(typeof config).toBe('string');
                const parsed = JSON.parse(typeof config === 'string' ? config : '') as {
                    model: string; provider: Record<string, unknown>;
                };
                const [providerId] = Object.keys(parsed.provider);
                expect(parsed.provider[providerId!]).toMatchObject({
                    options: { baseURL: providerUrl }, models: { [allowed]: {} },
                });
                expect(parsed.model).toBe(`${providerId}/${allowed}`);
                if (customProbe) expect(vendor).toHaveBeenCalled();
                else expect(vendor).not.toHaveBeenCalled();
            }
            await opened?.cleanup();
            await expect(start(excluded)).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
            const catalogOpen = (machineId: string, accountId = recipient!.id) => post(openPath, {
                resourceId: resource.id, slot: { kind: 'provider_model' }, sourceMemberKey,
                consumer: { kind: 'provider_model_catalog', machineId, expectedResourceRevision: resource.revision },
            }, accountId);
            expect((await catalogOpen(outsiderMachine.id)).json()).toEqual({ status: 'unavailable', reason: 'access_removed' });
            expect((await catalogOpen(outsiderMachine.id, outsider!.id)).json()).toEqual({ status: 'unavailable', reason: 'access_removed' });
            if (policy !== 'personal_allowed') expect((await catalogOpen(machine.id)).json()).toEqual({
                error: policy === 'team_visibility_required' ? 'team_visibility_required' : 'team_context_required',
            });
            await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: resource.id } });
            expect((await catalogOpen(machine.id)).json()).toEqual({ status: 'unavailable', reason: 'access_removed' });
            await expect(start(allowed)).rejects.toMatchObject({
                code: 'session_team_credential_binding_rejected',
                failureCause: { providerErrorCode: 'access_removed' },
            });
        } finally {
            await app.close();
            await rm(workingDir, { recursive: true, force: true });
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
            const rejoined = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "guest" } });
            const expired = await openSessionMaterial();
            expect({ status: expired.statusCode, body: expired.json() }).toEqual({
                status: 200, body: { status: "unavailable", reason: "access_removed" },
            });

            await db.team.update({ where: { id: team.id }, data: { paidSeats: team.paidSeats } });
            await db.teamCredentialMemberGrant.create({ data: {
                resourceId: resource.id, teamMembershipId: rejoined.id, deliveryMode: "direct",
            } });
            expect((await openSessionMaterial()).json().status).toBe("ready");
            const deleted = await app.inject({
                method: "POST", url: "/v1/teams/credential-resources/delete",
                headers: { "x-test-user-id": custodian.id },
                payload: { resourceId: resource.id, expectedRevision: resource.revision },
            });
            expect(deleted.statusCode).toBe(200);
            const deletedMaterial = await openSessionMaterial();
            expect({ status: deletedMaterial.statusCode, body: deletedMaterial.json() }).toEqual({
                status: 200, body: { status: "unavailable", reason: "access_removed" },
            });
            await expect(directClient.open({
                teamId: team.id, ...attachedRequest, consumer: { kind: "session", sessionId: session.id },
            })).resolves.toEqual({ ok: false, reason: "access_removed" });
        } finally {
            await app.close();
        }
    });
});
