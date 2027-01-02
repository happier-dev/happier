import { readTeamCredentialActionDeclaration } from './actionDeclarationAdmission';
import { PluginManifestV2Schema, type ParsedPluginManifestV2, type PluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { computeCanonicalDomainSeparatedDigest, encodePlainMachineStoredContent, decodeBase64,
    MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1, computeTeamCredentialConnectedAccountSourceVersionV1,
    computeTeamCredentialPoolMemberSourceVersionV1, computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialStoredV1 } from '@happier-dev/protocol/teams';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { prepareCurrentE2eePrivateLabelForAccount } from '@/testkit/privateLabelFixture';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { createServiceAccountTokenIdentityFields } from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { deleteQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createQualifiedConnectedAccountGroup, deleteQualifiedConnectedAccountGroupMember } from '@/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository';
import { readCurrentTeamCredentialRecipientMaterialInTx, upsertTeamCredentialRecipientMaterialInTx } from './recipientMaterial';
import { createTeamCredentialResourceInTx } from './resourceCreate';
import { readTeamOperationAuthenticationFromRequest, type TeamOperationAuthenticationContext } from '../actorContext';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';

/** Real two-Account sharing fixture; the containing SQLite harness owns cleanup. */
export async function createTeamDirectActionMaterialFixture(options: Readonly<{
    manifest?: PluginManifestV2 | ParsedPluginManifestV2;
    actionId?: string;
    purposeId?: string;
    serviceId?: string;
    servicePluginId?: string;
    authenticationModeId?: string;
    deliveryMode?: 'direct' | 'brokered';
    homeServerIdentityId?: string;
    seedRecipientDeclaration?: boolean;
    pool?: boolean;
    personalShare?: boolean;
    /** An existing member Account. Its material stays unpublished: an encrypted member's copy is sealed by their own devices. */
    recipientAccountId?: string;
    /** An existing encrypted Account that lends its connection. It seals its own credential, as its device does. */
    encryptedCustodian?: Readonly<{ accountId: string;
        sealCredential(payload: unknown): Promise<Parameters<typeof mutateQualifiedConnectedServiceCredential>[0]['content']> }>;
}> = {}) {
    const { encryptedCustodian } = options;
    const custodian = encryptedCustodian
        ? await db.account.findUniqueOrThrow({ where: { id: encryptedCustodian.accountId } })
        : await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
    const recipient = options.recipientAccountId
        ? await db.account.findUniqueOrThrow({ where: { id: options.recipientAccountId } })
        : await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
    const team = await db.team.create({ data: { name: 'Finite Action sharing' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
    const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
    const teamId = options.personalShare ? null : team.id;
    if (options.personalShare) await makeShareEligibleForTest(custodian.id, recipient.id);
    const machineContent = { host: 'controller', platform: 'linux', happyCliVersion: '0.3.0',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' };
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: recipient.id,
        metadata: encodePlainMachineStoredContent(machineContent), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), active: true,
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) } } } });
    const declareManifest = (serviceRef: string) => PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.cloud', version: '1.0.0',
        displayName: 'Cloud', engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
        hostAccess: { required: [{ id: 'cloud-api', capability: 'connectedAccounts', reason: 'Provision Machines',
            scope: { serviceRefs: [serviceRef], operations: ['use'] } }], optional: [] },
        contributes: { actions: [{ id: 'options', title: 'Options', scopes: ['machine'], surfaces: ['plugin'],
            dangerLevel: 'safe', execution: { target: 'daemon' }, hostAccess: ['cloud-api'],
            inputSchema: { type: 'object' }, resultSchema: { type: 'object' } }] } });
    const manifest = PluginManifestV2Schema.parse(options.manifest ?? declareManifest('cloud'));
    const deliveryMode = options.deliveryMode ?? 'direct';
    const authenticationModeId = options.authenticationModeId ?? 'api-key';
    const setDeclaredService = async (serviceRef: string) => await db.accountPluginIntent.update({
        where: { accountId_pluginId: { accountId: recipient.id, pluginId: manifest.id } },
        data: { releaseLessDeclaration: createReleaseLessDeclarationV1(declareManifest(serviceRef)) } });
    if (options.seedRecipientDeclaration !== false) {
        await db.accountPluginIntent.create({ data: { accountId: recipient.id, pluginId: manifest.id, enabled: true, writableCollections: [],
            desiredVersion: null, releaseLessDeclaration: createReleaseLessDeclarationV1(manifest) } });
    }
    const sourceAccount = { service: { pluginId: options.servicePluginId ?? manifest.id, localId: options.serviceId ?? 'cloud' },
        accountId: 'custodian-cloud' };
    const contributionContractVersion = 'artifact-example-1';
    const writeCredential = async (ref: typeof sourceAccount, token: string, previousRevision: string | null = null) => {
        const payload = { v: 1 as const, values: { token } };
        const written = await mutateQualifiedConnectedServiceCredential({ accountId: custodian.id,
            ref, authenticationModeId,
            ...(previousRevision === null
                ? { expectedCredentialRevision: null }
                : { expectedCredentialRevision: previousRevision, expectedConfigurationRevision: null }),
            content: encryptedCustodian ? await encryptedCustodian.sealCredential(payload) : { t: 'plain', v: payload }, metadata: { scopes: [] },
            directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
            contributionContractVersion });
        if (written.status !== 'written') throw new Error(`Fixture credential write refused: ${written.status}`);
        const credential = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: custodian.id,
            ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId }) } });
        return { ref, token, credentialRevision: written.credentialRevision, incarnation: credential.id };
    };
    const primary = await writeCredential(sourceAccount, 'shared-token');
    const backup = options.pool ? await writeCredential({ ...sourceAccount, accountId: 'backup-cloud' }, 'backup-token') : null;
    const groupId = 'cloud-pool';
    if (backup) {
        const group = await createQualifiedConnectedAccountGroup({ accountId: custodian.id, service: sourceAccount.service,
            group: { groupId }, activeConnectedAccountId: primary.ref.accountId,
            initialMembers: [primary, backup].map(({ ref }) => ({ connectedAccountId: ref.accountId })) });
        if (group.status !== 'written') throw new Error(`Fixture pool creation refused: ${group.status}`);
    }
    const pool = backup ? await db.connectedServiceAuthGroup.findFirstOrThrow({ where: { accountId: custodian.id, groupId } }) : null;
    const broker = deliveryMode === 'brokered' ? await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: custodian.id, metadata: encodePlainMachineStoredContent(machineContent),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), active: true,
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 3] },
            irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) } },
    } }) : null;
    const sharedResourceId = crypto.randomUUID();
    const displayName = encryptedCustodian
        ? await prepareCurrentE2eePrivateLabelForAccount(custodian.id,
            { entity: 'team_credential_resource', field: 'displayName', id: sharedResourceId }, 'Shared cloud', { teamIds: [team.id] })
        : { content: { t: 'plain' as const, v: 'Shared cloud' }, recipients: [] };
    const shared = await inTx(tx => createTeamCredentialResourceInTx(tx, {
        actorAccountId: custodian.id, authentication: readTeamOperationAuthenticationFromRequest({
            authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
        resourceId: sharedResourceId, teamId, displayName,
        source: pool
            ? { v: 1, kind: 'connected_pool', target: { kind: 'group', service: sourceAccount.service, groupId }, poolIncarnation: pool.id }
            : { v: 1, kind: 'connected_account', target: { kind: 'account', account: sourceAccount }, credentialIncarnation: primary.incarnation },
        deliveryPolicy: { preferredAllowedModes: [deliveryMode] },
        brokerPlacement: broker ? { kind: 'machine', machineId: broker.id } : null,
        sessionUsePolicy: 'personal_allowed', requestPolicy: null, allMembersAllowedRoutes: null,
        groupGrants: [], usageLimits: [],
        ...(teamId === null
            ? { memberGrants: [], accountGrants: [{ accountId: recipient.id, allowedRoutes: [deliveryMode] }] }
            : { memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: [deliveryMode] }] }),
    }));
    if (!shared.ok) throw new Error(`Fixture sharing refused: ${shared.error}`);
    const resource = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: shared.resourceId } });
    const publishMember = async ({ ref, token, credentialRevision, incarnation }: typeof primary) => {
        const sourceMember = { kind: 'connected_account' as const, service: ref.service, connectedAccountId: ref.accountId };
        const connectedAccountSourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({ sourceAccountId: ref.accountId,
            credentialIncarnation: incarnation, sourceMember, credentialRevision, configurationRevision: null,
            authenticationModeId, contributionContractVersion: computeCanonicalDomainSeparatedDigest(
                TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1, [contributionContractVersion]) });
        const sourceVersion = pool ? computeTeamCredentialPoolMemberSourceVersionV1({
            connectedAccountSourceVersion, poolIncarnation: pool.id, memberEnabled: true,
        }) : connectedAccountSourceVersion;
        const payload = { v: 1 as const, domain: 'happier.team-credential-direct-material' as const,
            homeServerIdentityId: options.homeServerIdentityId ?? 'home', teamId, resourceId: resource.id, resourceRevision: resource.revision,
            recipientAccountId: recipient.id, sourceMember, sourceVersion,
            material: { kind: 'qualified_connected_account' as const, credential: { v: 1 as const, values: { token } },
                configuration: null, authenticationModeId } };
        const stored = createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: 'plain' });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const published = deliveryMode === 'direct' && !options.recipientAccountId ? await inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, { actorAccountId: custodian.id,
            resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey, sourceVersion, recipientMode: 'plain',
            recipientContentPublicKeyFingerprint: null, stored, expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null })) : { ok: true as const };
        if (!published.ok) throw new Error(`Fixture publication refused: ${published.reason}`);
        return { sourceMemberKey, sourceVersion, payload, stored };
    };
    const { sourceMemberKey, sourceVersion, payload, stored } = await publishMember(primary);
    if (backup) await publishMember(backup);
    const purpose = { consumer: { pluginId: manifest.id, localId: options.actionId ?? 'options' }, purpose: options.purposeId ?? 'cloud-api' };
    const consumer = { kind: 'action_operation' as const, operationId: 'finite-request',
        actionId: `${manifest.id}/actions/${purpose.consumer.localId}` as const, pluginVersion: manifest.version, purpose };
    // The owner admits any root Action id; refusal cases substitute non-plugin roots.
    const actionAdmission: Omit<NonNullable<Parameters<typeof readCurrentTeamCredentialRecipientMaterialInTx>[1]['actionAdmission']>,
        'preparedDeclaration'> = { rootActionId: consumer.actionId, machineId: machine.id,
            declarationAccountId: recipient.id, installationId: 'fixture-installation' };
    const sessionAuthentication: SessionAccessAuthentication = { env: process.env, authority: 'present_user', authenticationEvidence: [] };
    const authentication: TeamOperationAuthenticationContext = { authenticationAuthority: 'present_user' };
    const input = { teamId, resourceId: resource.id, recipientAccountId: recipient.id,
        slot: { kind: 'connected_service_purpose' as const, purpose }, disclosedMember: sourceAccount, consumer,
        actionAdmission, sessionAuthentication, authentication };
    // Like the material route, prepare the declaration body before the locked read.
    const readCurrent = async (override: Partial<typeof input> = {}) => {
        const current = { ...input, ...override };
        const preparedDeclaration = await readTeamCredentialActionDeclaration({ accountId: current.actionAdmission.declarationAccountId,
            machineId: current.actionAdmission.machineId, machineInstallationId: current.actionAdmission.installationId,
            consumer: current.consumer });
        return await inTx(tx => readCurrentTeamCredentialRecipientMaterialInTx(tx, { ...current,
            actionAdmission: { ...current.actionAdmission, preparedDeclaration } }));
    };
    const renewPrimary = () => writeCredential(primary.ref, 'renewed-token', primary.credentialRevision);
    const removePrimaryFromPool = () => {
        if (!pool) throw new Error('Expected a pool');
        return deleteQualifiedConnectedAccountGroupMember({ accountId: custodian.id, expectedIncarnation: pool.id,
            mutation: { group: { service: sourceAccount.service, groupId },
                connectedAccountId: primary.ref.accountId, expectedGeneration: pool.generation } });
    };
    const disconnectPrimary = () => deleteQualifiedConnectedServiceCredential({ accountId: custodian.id, ref: primary.ref,
        expectedCredentialRevision: primary.credentialRevision, cleanupGroupReferences: true });
    return { custodian, recipient, team, membership, machine, broker, manifest, resource, sourceAccount, sourceMemberKey,
        sourceVersion, payload, stored, purpose, consumer, input, readCurrent, setDeclaredService, primary, backup, renewPrimary, disconnectPrimary, removePrimaryFromPool };
}
