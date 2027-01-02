import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { routeGrantKeyFixture } from '@/app/machines/peer/mediation/routeGrantKey.testkit';
import { Server, type Socket } from 'socket.io';

import {
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
    DIRECT_ROUTE_GRANT_TTL_MS,
    ProviderConnectionIdSchema,
    type ProviderBrokerOpenRequestV1,
    type ProviderBrokerRequestAdmissionV1,
    type SignedProviderBrokerModelRouteGrantV1,
} from '@happier-dev/protocol';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams';
import { db } from '@/storage/db';
import { logger } from '@/utils/logging/log';
import { createSessionPublisherPresence, expireSessionPublisherCandidates } from '@/app/presence/sessionPublisherPresence';
import { readSessionDetail } from '@/app/api/routes/session/registerSessionListingRoutes';
import { createServerRpcForwarder } from '@/app/api/socket/serverRpcForwarder';
import { buildRpcMethodRoom } from '@/app/api/socket/rpc/rpcMethodRoom';
import { qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { inTx } from '@/storage/inTx';
import { Prisma } from '@prisma/client';
import { HOME_GOVERNANCE_POLICY_ID } from '@/app/home/governance/governancePolicy';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    PROVIDER_BROKER_ROUTE_GRANT_TTL_MS,
    admitTeamCredentialProviderBrokerRequest,
    authorizeTeamCredentialProviderModelCatalog,
    openRunnerTeamCredentialProviderBroker as openRunnerTeamCredentialProviderBrokerOwner,
    openTeamCredentialProviderBroker as openTeamCredentialProviderBrokerOwner,
} from './providerBrokerAdmission';
import {
    admitSessionTeamCredentialBindingInTx,
    readSessionTeamCredentialBindingInTx,
    writeSessionTeamCredentialBindingsInTx,
    grantRequiredTeamVisibilityAndValidateBindingInTx,
} from './sessionBinding';
import { updateTeamCredentialResourceInTx } from './resourceUpdate';
import { createExecutionRunBrokerCurrentnessResolver } from './executionRunBrokerAuthorityResolver';
import { revokeTeamCredentialAudienceForMembershipInTx, setTeamCredentialAudienceInTx } from './resourceAudience';
import { queryTeamCredentialUsage } from './resourceUsage';
import { applyTeamGroupContributionInTx } from '../groups/groupContributions';
import { archiveTeamGroupForActorInTx } from '../groups/groupService';
import { archiveTeamInTx } from '../lifecycle';
import { setTeamMembershipStatusInTx } from '../memberships/membershipService';
import { deleteTeamCredentialResourceInTx } from './resourceDelete';
import { upsertTeamCredentialUsageLimitInTx } from './resourceLimits';
import { readTeamCredentialCatalogInTx, readTeamCredentialResourceAdministrationInTx } from './resourceRead';
import { resolveTeamCredentialEntitlementInTx } from './resourceAccess';
import { hashPasswordMaterial } from '@/app/auth/password/passwordMaterialVerifier';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { resolvePeerMediationGrantSigningConfig } from '@/app/machines/peer/mediation/mintDirectRouteGrantV1';
import { PROVIDER_BROKER_MODEL_CATALOG_AUTHORIZE_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { deleteMachinePool } from '@/app/machines/pools/machinePoolService';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonExecutionRunBrokerAuthorityRequestV1Schema } from '@happier-dev/protocol/daemon/executionRuns';
import { selectMachinePoolCandidate } from '@happier-dev/protocol/machines/pools';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { setTeamPolicyInTx } from '@/app/teams/policy';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { registerTeamCredentialProviderBrokerRoutes } from './providerBrokerRoutes';
import { registerTeamCredentialResourceRoutes } from './registerTeamCredentialResourceRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { emailPasswordAuthMethodModule } from '@/app/auth/methods/modules/emailPasswordAuthMethodModule';
import { issuePasswordMutationKeyChallengeV1 } from '@/app/auth/keyChallengeV2';
import {
    createPasswordMutationChallengeSigningInputV1,
    encodePasswordCredentialFieldV1,
} from '@happier-dev/protocol';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as privacyKit from 'privacy-kit';
import { openAccountConnectionProviderBroker, admitAccountConnectionProviderBroker } from '@/app/providers/providerBrokerAdmission';
import { admitProviderBrokerConsumerInTx } from '@/app/providers/brokerConsumerAdmission';
import { transitionSessionArchiveStateInTx } from '@/app/session/archive/transitionSessionArchiveStateInTx';
import { signProviderBrokerRouteGrantV1, verifyProviderBrokerRouteGrantSignatureV1, verifyProviderBrokerRouteGrantSignatureV2 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { resolveTeamCredentialSourceMemberCurrentnessInTx } from './resourceSourceResolver';
import { setMachineAccessGrantInTx, removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { getMachineSocketRoom } from '@/app/api/socketRooms';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { PROVIDER_BROKER_ACCOUNT_OPEN_HTTP_PATH_V2, PROVIDER_BROKER_ACCOUNT_ADMIT_HTTP_PATH_V2,
    ProviderBrokerAccountOpenResponseV2Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import {
    createServiceAccountTokenIdentityFields,
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountServiceDigest,
    createQualifiedConnectedAccountIdentityDigest,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ProviderAccountUsageDaySummaryBatchFrameV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { ProviderBrokerQuotaAdmissionResponseV4Schema, ProviderBrokerQuotaOpenResponseV4Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createProviderAccountUsageRecordKey, createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import {
    mutateQualifiedConnectedServiceCredential, readQualifiedConnectedAccountSourceIdentityInTx,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { writeQualifiedProviderAccountUsageRecord } from '@/app/api/routes/connect/qualifiedConnectedAccounts/usageRepository';
import { peerMediationGrantSigningEnv } from '@/testkit/env';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

// Observe the real database boundary: each invocation traverses signed
// Account and Session authority once, in its deciding transaction.
async function observeAdmission<T>(
    operation: () => Promise<T>,
    expectedReads: { account: number; session: number; transactions?: number; credentialResource?: number; sessionContext?: number } = { account: 1, session: 1 },
    mode: 'write' | 'read' = 'write',
): Promise<T> {
    const writer = Reflect.get(Reflect.get(db, '_requestHandler'), 'client');
    const reads = { account: 0, session: 0, credentialResource: 0, sessionContext: 0 };
    const transactions = new Set<string>();
    const stop = observeSqliteRequests({ before: request => {
        if (request.transactionId === undefined || (request.client === writer ? 'write' : 'read') !== mode) return;
        transactions.add(request.transactionId);
        if (request.action !== 'findUnique' || !request.args || typeof request.args !== 'object'
            || !('select' in request.args) || !request.args.select || typeof request.args.select !== 'object') return;
        if (request.model === 'Account' && 'tokenEpoch' in request.args.select) reads.account += 1;
        if (request.model === 'Session' && 'latestTurnStatus' in request.args.select) reads.session += 1;
        if (request.model === 'Session' && 'primaryTeamId' in request.args.select) reads.sessionContext += 1;
        if (request.model === 'TeamCredentialResource') reads.credentialResource += 1;
    } });
    try {
        const result = await operation();
        expect(reads).toMatchObject({ account: expectedReads.account, session: expectedReads.session });
        if (expectedReads.credentialResource !== undefined) expect(reads.credentialResource).toBe(expectedReads.credentialResource);
        if (expectedReads.sessionContext !== undefined) expect(reads.sessionContext).toBe(expectedReads.sessionContext);
        if (expectedReads.transactions !== undefined) expect(transactions.size).toBe(expectedReads.transactions);
        return result;
    } finally { stop(); }
}

const TEST_AUTHENTICATION = {
    env: process.env,
    authority: 'present_user',
    authenticationEvidence: [],
} as const;

function providerSourceMemberKey(connectionId: string, credentialSlotId: string) {
    return computeTeamCredentialSourceMemberKeyV1({
        kind: 'provider_credential_slot',
        connectionId: ProviderConnectionIdSchema.parse(connectionId),
        credentialSlotId,
    });
}

type OpenInput = Parameters<typeof openTeamCredentialProviderBrokerOwner>[0];
type LegacyOpenInput = Omit<OpenInput, 'readCurrentPresence'>
    & Partial<Pick<OpenInput, 'readCurrentPresence'>>
    & Readonly<{
        initiatorPresence: import('@/app/machines/machineDaemonPresence').MachineDaemonPresenceInventory;
        brokerPresence: import('@/app/machines/machineDaemonPresence').MachineDaemonPresenceInventory;
    }>;

function withCurrentPresence<T extends LegacyOpenInput>(input: T) {
    return {
        ...input,
        // These owner-level fixtures begin with an epoch-zero signed credential.
        // The route regression below supplies the real auth-verified selector.
        authentication: { tokenEpoch: 0, ...input.authentication },
        readCurrentPresence: input.readCurrentPresence ?? (async () => ({
            initiatorPresence: input.initiatorPresence,
            brokerPresence: input.brokerPresence,
        })),
    };
}

function openTeamCredentialProviderBroker(input: LegacyOpenInput) {
    return openTeamCredentialProviderBrokerOwner(withCurrentPresence(input));
}

type RunnerOpenInput = Parameters<typeof openRunnerTeamCredentialProviderBrokerOwner>[0];
function openRunnerTeamCredentialProviderBroker(
    input: Omit<RunnerOpenInput, 'readCurrentPresence'>
        & Partial<Pick<RunnerOpenInput, 'readCurrentPresence'>>
        & Readonly<{
            initiatorPresence: import('@/app/machines/machineDaemonPresence').MachineDaemonPresenceInventory;
            brokerPresence: import('@/app/machines/machineDaemonPresence').MachineDaemonPresenceInventory;
        }>,
) {
    return openRunnerTeamCredentialProviderBrokerOwner(withCurrentPresence(input));
}

const FIXTURE_APPLICATION = {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
    endpointTemplateId: 'openai-responses',
    protocol: 'openai-responses',
} as const;

function fixtureProviderProjection(connectionId: string, modelIds: readonly string[] = ['model-1'], application: ProviderBrokerOpenRequestV1['application'] = FIXTURE_APPLICATION) {
    return {
        status: 'success',
        agentTargetKey: application.agentTargetKey,
        groups: [{
            connectionId, providerName: 'CLIProxyAPI', connectionName: 'Work',
            connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
            sourceAuthority: {
                provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                connectionSecurityFingerprint: `connection-security:v1:${connectionId}`,
            },
            sourceRevision: 'source-revision-1', modelLoadAction: 'available', modelLoadPreflightPolicy: null,
            authorization: { authorized: true }, manualModelPolicy: 'allowed',
            supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
            rows: modelIds.map(modelId => ({
                ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: connectionId, modelId },
                descriptor: { id: modelId, name: modelId }, application,
                sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                compatibility: {
                    result: { status: 'verified', selectedProtocol: application.protocol, evidence: { sourceUrls: ['https://example.com/provider'], verifiedAt: '2026-09-10' } },
                    compatibilityFingerprint: 'compatibility:v1:current', confirmed: false,
                },
                endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
            })),
        }],
    };
}

/**
 * One requester, one source custodian and their two Machines, with resources
 * and Session selections produced through the canonical owners: the Session's
 * witness is only ever written by `writeSessionTeamCredentialBindingsInTx`, and
 * every signed authority comes from a real broker open.
 */
async function createBrokerFixture(
    label: string,
    options: Readonly<{ requesterPublicKeyHex?: string; custodianOnWorker?: boolean; application?: ProviderBrokerOpenRequestV1['application'] }> = {},
) {
    const requester = await db.account.create({ data: options.requesterPublicKeyHex
        ? { encryptionMode: 'e2ee', publicKey: options.requesterPublicKeyHex }
        : { encryptionMode: 'plain' } });
    const custodian = options.custodianOnWorker ? requester : await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: `Broker ${label} ${crypto.randomUUID()}` } });
    const requesterMembership = await db.teamMembership.create({
        data: { teamId: team.id, accountId: requester.id, role: options.custodianOnWorker ? 'owner' : 'member' },
    });
    if (!options.custodianOnWorker) {
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
    }
    const worker = await db.machine.create({ data: {
        id: `worker-${label}-${requester.id}`, accountId: requester.id, metadata: '{}', kind: 'persistent', active: true,
        operationProtocolCapabilities: {
            irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) },
            ...(options.custodianOnWorker ? { providerBrokerIngress: { protocolVersions: [1] } } : {}),
        },
        operationProtocolCapabilitiesRevision: 1,
    } });
    const broker = options.custodianOnWorker ? worker : await db.machine.create({ data: {
        id: `broker-${label}-${custodian.id}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
        operationProtocolCapabilities: {
            providerBrokerIngress: { protocolVersions: [1] },
            irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) },
        },
        operationProtocolCapabilitiesRevision: 1,
    } });
    const signingKey = routeGrantKeyFixture(new Uint8Array(32).fill(41));
    const workerPresence = { state: 'partial' as const, machineIds: new Set([worker.id]) };
    const brokerPresence = { state: 'partial' as const, machineIds: new Set([broker.id]) };
    type FixtureResource = Readonly<{ id: string; revision: number; sourceBindingJson: string }>;
    const connectionIdOf = (resource: FixtureResource) =>
        (JSON.parse(resource.sourceBindingJson) as { connectionId?: string }).connectionId ?? 'connected-source-projection';
    let requestSequence = 0;
    return {
        requester,
        custodian,
        team,
        broker,
        worker,
        suspendRequester: async () => await inTx(tx => setTeamMembershipStatusInTx(tx, {
            teamId: team.id, membershipId: requesterMembership.id,
            accountId: requester.id, status: 'suspended',
        })),
        createResource: async (connectionId: string) => await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: connectionId,
            enabled: true,
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: 'provider_connection',
                connectionId,
                connectionSecurityFingerprint: `connection-security:v1:${connectionId}`,
                credentialSlotId: 'apiKey',
            }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } }),
        createSession: async (suffix = '') => {
            const session = await db.session.create({ data: {
                id: `session-${label}-${requester.id}${suffix}`,
                tag: `broker-${label}-${requester.id}${suffix}`,
                accountId: requester.id,
                metadata: '{}',
                active: true,
            } });
            await db.accessKey.create({ data: {
                accountId: requester.id, machineId: worker.id, sessionId: session.id, data: '{}',
            } });
            return session;
        },
        selectForSession: async (
            sessionId: string,
            resource: FixtureResource,
            authentication: OpenInput['authentication'],
            scopeTeamId: string | null = team.id,
        ) => {
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId,
                accountId: requester.id,
                intents: [{
                    v: 1,
                    slot: { kind: 'provider_model' },
                    resourceId: resource.id,
                    expectedResourceRevision: resource.revision,
                    deliveryMode: 'brokered',
                    teamId: scopeTeamId,
                }],
                authentication,
            }))).resolves.toEqual({ ok: true });
        },
        open: async (input: Readonly<{
            actorAccountId?: string;
            resource: FixtureResource;
            authentication: OpenInput['authentication'];
            sessionId?: string;
            consumer?: ProviderBrokerOpenRequestV1['consumer'];
            modelId?: string;
            refreshAuthority?: SignedProviderBrokerModelRouteGrantV1;
            poolMember?: Readonly<{ authority: SignedProviderBrokerModelRouteGrantV1; usageEventId: string }>;
            readProviderProjection?: OpenInput['readProviderProjection'];
            resolveExecutionRunCurrentness?: OpenInput['resolveExecutionRunCurrentness'];
            readCurrentPresence?: OpenInput['readCurrentPresence'];
            readPoolSourceEligibility?: OpenInput['readPoolSourceEligibility'];
            signal?: AbortSignal;
        }>) => await openTeamCredentialProviderBroker({
            actorAccountId: input.actorAccountId ?? requester.id,
            authentication: input.authentication,
            request: {
                v: 1,
                resourceId: input.resource.id,
                expectedResourceRevision: input.resource.revision,
                modelId: input.modelId ?? 'model-1',
                sourceRevision: 'source-revision-1',
                initiatorMachineId: worker.id,
                consumer: input.consumer ?? { kind: 'session', sessionId: input.sessionId! },
                application: options.application ?? FIXTURE_APPLICATION,
                ...(input.refreshAuthority ? { refreshAuthority: input.refreshAuthority } : {}),
                ...(input.poolMember ? { poolMember: input.poolMember } : {}),
            },
            initiatorPresence: workerPresence,
            brokerPresence,
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'fixture-home', secretKey: signingKey.secretKey },
            readProviderProjection: input.readProviderProjection ?? (async () => fixtureProviderProjection(connectionIdOf(input.resource), ['model-1', 'model-2'], options.application)),
            readPoolSourceEligibility: async () => ({ eligibleMachineIds: new Set([broker.id]), reasons: new Map() }),
            ...(input.readCurrentPresence ? { readCurrentPresence: input.readCurrentPresence } : {}),
            ...(input.readPoolSourceEligibility ? { readPoolSourceEligibility: input.readPoolSourceEligibility } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
            verifyRefreshAuthority: authority => verifyProviderBrokerRouteGrantSignatureV1({
                authority,
                nowMs: 1,
                trustRoots: [{ keyId: 'fixture-home', publicKey: Buffer.from(signingKey.publicKey).toString('base64url'), expiresAt: null }],
            }),
            ...(input.resolveExecutionRunCurrentness
                ? { resolveExecutionRunCurrentness: input.resolveExecutionRunCurrentness }
                : {}),
        }),
        admit: async (input: Readonly<{
            authority: SignedProviderBrokerModelRouteGrantV1;
            resource: FixtureResource;
            requestId: string;
            generation?: boolean;
            modelId?: string;
            sourceMemberKey?: string;
            brokerAccountId?: string;
            observedAt?: Date;
            resolveExecutionRunCurrentness?: OpenInput['resolveExecutionRunCurrentness'];
        }>) => await admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: input.brokerAccountId ?? custodian.id,
            request: {
                v: 1,
                authority: input.authority,
                expectedResourceRevision: input.resource.revision,
                sourceMemberKey: input.sourceMemberKey ?? providerSourceMemberKey(connectionIdOf(input.resource), 'apiKey'),
                requestId: `${label}-${input.requestId}`,
                requestFacts: {
                    generation: input.generation ?? false,
                    routeKind: options.application?.protocol === 'openai-chat' ? 'openai_chat_completions' : 'openai_responses',
                    modelId: input.modelId ?? 'model-1',
                    reasoningEffort: null,
                },
            },
            observedAt: input.observedAt ?? new Date(Date.UTC(2026, 8, 23, 10, 0, 0, requestSequence += 1)),
            verifyAuthority: candidate => candidate.payload.grantId === input.authority.payload.grantId,
            ...(input.resolveExecutionRunCurrentness
                ? { resolveExecutionRunCurrentness: input.resolveExecutionRunCurrentness }
                : {}),
        }),
        catalog: async (input: Readonly<{
            authority: SignedProviderBrokerModelRouteGrantV1;
            resource: FixtureResource;
        }>) =>
            await authorizeTeamCredentialProviderModelCatalog({
                authenticatedBrokerAccountId: custodian.id,
                authority: input.authority,
                expectedResourceRevision: input.resource.revision,
                verifyAuthority: candidate => candidate.payload.grantId === input.authority.payload.grantId,
            }),
    };
}


/** The caller learns why: its own reasons exactly, the sharer's computers and Pools as one code. */
const brokerUnavailable = (errorCode: string) => ({
    ok: false, reasonCode: 'broker_unavailable',
    failureCause: { phase: 'providers.team_credential.broker_admission', errorClass: 'Error', errorCode, httpStatus: null },
});

describe('Team credential Provider broker admission', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'team-provider-broker-admission-',
            initEncrypt: true,
            // Auth tokens authenticate the real Account Security route.
            initAuth: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
                HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
                // The Home offers email/password, so a restricted Team can
                // accept it and a credential's evidence of it can be current.
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                // A stable Home audience for the Account Security key challenge.
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_SERVER_IDENTITY_ID: 'srv_broker_admission_home',
                ...peerMediationGrantSigningEnv(),
            },
        });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('quota admission uses the actual requester and conceals the source from non-recipients', async () => {
        const fixture = await createBrokerFixture('quota-audience');
        const resource = await fixture.createResource('quota-source');
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(outsider.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        app.decorate('forwardRpcForUser', async () => { throw new Error('Quota must never use Home RPC'); });
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => {
            throw new Error('Non-recipient requests must refuse before broker presence');
        } }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        const open = async (resourceId: string) => await app.inject({
            method: 'POST', url: '/v1/teams/credential-resources/broker/open',
            headers: { authorization: `Bearer ${token}`, 'x-happier-quota-freshness': '1' },
            payload: { v: 4, resourceId, initiatorMachineId: fixture.worker.id, consumer: { kind: 'quota_read' } },
        });
        try {
            const existing = await open(resource.id);
            const missing = await open(crypto.randomUUID());
            expect([existing.statusCode, missing.statusCode]).toEqual([200, 200]);
            expect(existing.headers['x-happier-quota-freshness']).toBeUndefined();
            expect([existing.json(), missing.json()]).toEqual([
                { ok: false, reasonCode: 'access_removed' }, { ok: false, reasonCode: 'access_removed' },
            ]);
        } finally {
            await app.close();
        }
    });

    it.each(['plain', 'e2ee', 'plain_pool', 'e2ee_pool'] as const)('opens quota for a Plain recipient with a %s custodian', async mode => {
        const fixture = await createBrokerFixture(`quota-privacy-${mode}`);
        const encrypted = mode === 'e2ee' || mode === 'e2ee_pool';
        if (encrypted) await db.account.update({ where: { id: fixture.custodian.id },
            data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const service = { pluginId: 'example.connected-accounts', localId: 'quota-privacy' };
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const writeSource = async (accountId: string, remaining: number) => {
            const ref = { service, accountId };
            const providerSubject = `private-provider-subject-${accountId}`;
            const credential = await mutateQualifiedConnectedServiceCredential({
                accountId: fixture.custodian.id, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
                content: encrypted ? { t: 'encrypted', c: 'opaque-e2ee-quota-fixture' } : { t: 'plain', v: { token: 'fixture' } },
                metadata: { scopes: [], providerIdentity: { accountId: providerSubject } },
            });
            if (credential.status !== 'written') throw new Error('Expected quota fixture credential');
            const identity = await inTx(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId: fixture.custodian.id, ref }));
            if (!identity) throw new Error('Expected quota fixture credential identity');
            const row = await fixture.createResource(`quota-source-${accountId}`);
            const resource = await db.teamCredentialResource.update({ where: { id: row.id }, data: { sourceBindingJson: JSON.stringify({
                v: 1, kind: 'connected_account', target: { kind: 'account', account: ref }, credentialIncarnation: identity.incarnation,
            }) } });
            const recordKey = createProviderAccountUsageRecordKey({ accountSubjectId: providerSubject });
            const fixtureSnapshot = createUsageSnapshot({ fetchedAt: Date.now(), recordKey });
            const snapshot = { ...fixtureSnapshot, meters: fixtureSnapshot.meters.map(meter => ({ ...meter,
                remaining, remainingPct: remaining, used: 100 - remaining, usedPct: 100 - remaining, utilizationPct: 100 - remaining,
            })) };
            expect(await writeQualifiedProviderAccountUsageRecord({
                accountId: fixture.custodian.id, source: { ref, bindingKind: 'account' },
                expectedCredentialRevision: credential.credentialRevision, expectedConfigurationRevision: null,
                recordId: snapshot.recordId, recordKey, status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
                ...(encrypted ? { payloadMode: 'sealed_account_scoped_v1' as const,
                    sealedPayload: sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, material, snapshot, randomBytes: length => new Uint8Array(length).fill(3) }),
                } : { payloadMode: 'plain_json_v1' as const, snapshot }),
            })).toMatchObject({ sourceOutcome: { status: 'linked' } });
            return { resource, recordId: snapshot.recordId, fetchedAtMs: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs };
        };
        const sentinel = mode === 'plain_pool' ? 10 : 17.314159;
        const secondSentinel = mode === 'plain_pool' ? 70 : 82.75;
        const first = await writeSource('private-first-account', sentinel);
        let resource = first.resource;
        let secondResourceId: string | undefined;
        let duplicateResourceId: string | undefined;
        if (mode === 'plain_pool' || mode === 'e2ee_pool') {
            const second = await writeSource('private-second-account', secondSentinel);
            secondResourceId = second.resource.id;
            const groupId = 'plain-quota-pool';
            const digests = { qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }) };
            const group = await db.connectedServiceAuthGroup.create({ data: { accountId: fixture.custodian.id, ...digests,
                servicePluginId: service.pluginId, serviceLocalId: service.localId, groupId, policyJson: '{}' } });
            const sharedResourceIds = [first.resource.id, second.resource.id];
            if (mode === 'plain_pool') {
                const duplicate = await fixture.createResource('another-share-of-first-account');
                await db.teamCredentialResource.update({ where: { id: duplicate.id }, data: {
                    sourceBindingJson: first.resource.sourceBindingJson,
                } });
                duplicateResourceId = duplicate.id;
                sharedResourceIds.push(duplicate.id);
            }
            await db.connectedServiceAuthGroupMember.createMany({ data: sharedResourceIds.map(teamCredentialResourceId => ({
                accountId: fixture.custodian.id, ...digests, groupDbId: group.id, teamCredentialResourceId,
            })) });
            const pool = await fixture.createResource(groupId);
            resource = await db.teamCredentialResource.update({ where: { id: pool.id }, data: {
                sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_pool', target: { kind: 'group', service, groupId },
                    poolIncarnation: group.id }),
            } });
        }
        const brokerInstallation = installationKeyPairFixture(new Uint8Array(32).fill(19));
        const brokerRecipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(61));
        const workerInstallation = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        await db.machine.update({ where: { accountId_id: { accountId: fixture.requester.id, id: fixture.worker.id } }, data: {
            installationId, installationMlDsa65PublicKey: new Uint8Array(workerInstallation.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier' }),
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await db.machine.update({ where: { accountId_id: { accountId: fixture.custodian.id, id: fixture.broker.id } }, data: {
            installationMlDsa65PublicKey: new Uint8Array(brokerInstallation.publicKey),
            installationXWingPublicKey: Uint8Array.from(brokerRecipient.publicKey),
            operationProtocolCapabilities: {
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) },
                providerBrokerIngress: { protocolVersions: [1, 4] },
            },
        } });

        const onlineMachines = [fixture.worker, fixture.broker];
        const logs: string[] = [];
        const app = Fastify({ logger: { stream: { write: (line: string) => { logs.push(line); } } } }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        const forwardRpc = vi.fn(async () => { throw new Error('Quota must never use Home RPC'); });
        app.decorate('forwardRpcForUser', forwardRpc);
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => onlineMachines.map(machine => ({
            data: { clientType: 'machine-scoped', userId: machine.accountId, machineId: machine.id },
        })) }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        registerExternalActionRoutes(app);
        let batchRequests = 0;
        app.addHook('onRequest', async request => {
            if (request.url === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) batchRequests++;
        });
        const token = await auth.createToken(fixture.requester.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const open = async (initiatorMachineId?: string, includeFreshness = false) => await app.inject({
            method: 'POST', url: '/v1/teams/credential-resources/broker/open', headers: {
                authorization: `Bearer ${token}`,
                ...(includeFreshness ? { 'x-happier-quota-freshness': '1' } : {}),
            },
            payload: { v: 4, resourceId: resource.id, initiatorMachineId, consumer: { kind: 'quota_read' } },
        });
        const homeUsageReads: string[] = [];
        const homeSelectionReads: string[] = [];
        const observe = observeSqliteRequests({ before: query => {
            if (query.model === 'ProviderAccountUsageRecord') homeUsageReads.push(query.action);
            if (query.model === 'SessionTeamCredentialBinding' || query.model === 'TeamCredentialResource') {
                homeSelectionReads.push(query.model);
            }
        } });
        try {
            const response = await open(encrypted ? fixture.worker.id : undefined, true);
            expect(response.statusCode, response.body).toBe(200);
            const result = ProviderBrokerQuotaOpenResponseV4Schema.parse(response.json());
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.reasonCode);
            if (mode === 'plain' || mode === 'e2ee') {
                const hidden = await fixture.createResource('hidden-quota-source');
                await db.teamCredentialResource.update({ where: { id: hidden.id }, data: {
                    quotaVisible: false, sourceBindingJson: resource.sourceBindingJson,
                } });
                const otherTeam = await db.team.create({ data: {
                    name: 'Team without the quota requester',
                    memberships: { create: { accountId: fixture.custodian.id, role: 'owner' } },
                } });
                const nonMemberShare = await db.teamCredentialResource.create({
                    data: {
                        teamId: otherTeam.id,
                        custodianAccountId: fixture.custodian.id,
                        displayName: 'Other Team quota',
                        enabled: true,
                        quotaVisible: true,
                        disclosureCeiling: 'brokered_only',
                        allMembersDeliveryMode: 'brokered',
                        sessionUsePolicy: 'personal_allowed',
                        sourceBindingJson: resource.sourceBindingJson,
                        brokerMachineId: fixture.broker.id,
                    },
                });
                const session = await fixture.createSession();
                await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
                const issued = await app.inject({
                    method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('usage.query'),
                    headers: { authorization: `Bearer ${token}` },
                    payload: { v: 1, machineId: fixture.worker.id, envelope: { v: 1, requestId: crypto.randomUUID(),
                        target: { kind: 'machine', machineId: fixture.worker.id },
                        input: { queries: [{ session: session.id, period: { startMs: 10, endMs: 20 } }] },
                    } },
                });
                expect(issued.statusCode, issued.body).toBe(200);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
                const path = PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH;
                const effectActionId = 'connectedServices.quota.get';
                const payload = { queries: [resource.id, hidden.id, nonMemberShare.id].map(resourceId => ({ teamQuota: {
                        v: 4, resourceId, initiatorMachineId: fixture.worker.id, consumer: { kind: 'quota_read' },
                } })) };
                const signedBatch = async (body: { queries: unknown[] }) => await app.inject({
                    method: 'POST', url: path, payload: body, headers: {
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId, target: authorization.binding.target,
                            requestId: authorization.binding.requestId, installationId, privateKey: workerInstallation.secretKey,
                            method: 'POST', path, body,
                        }),
                    },
                });
                const batch = await signedBatch(payload);
                expect(batch.statusCode, batch.body).toBe(200);
                expect(batchRequests).toBe(1);
                const frames = batch.body.trim().split('\n').map(line => ProviderAccountUsageDaySummaryBatchFrameV1Schema.parse(JSON.parse(line)));
                expect(frames).toHaveLength(3);
                expect(frames).toContainEqual({ index: 1, kind: 'team_quota', value: { ok: false, reasonCode: 'quota_hidden' } });
                expect(frames).toContainEqual({ index: 2, kind: 'team_quota', value: { ok: false, reasonCode: 'access_removed' } });
                if (encrypted) {
                    expect(frames).toContainEqual({ index: 0, kind: 'team_quota', value: {
                        ok: true, plainWindows: [], routes: [expect.objectContaining({ authority: expect.objectContaining({
                            payload: expect.objectContaining({ initiator: expect.objectContaining({ accountId: fixture.requester.id }),
                                target: expect.objectContaining({ custodianAccountId: fixture.custodian.id }) }),
                        }) })],
                    } });
                    expect(batch.body).not.toContain(String(sentinel));
                    expect(batch.body).not.toContain(first.recordId);
                } else {
                    expect(frames).toContainEqual({ index: 0, kind: 'team_quota', value: result,
                        freshness: response.headers['x-happier-quota-freshness'] });
                }

                const unboundSession = await fixture.createSession('-unbound');
                const missingSessionId = crypto.randomUUID();
                const presentUserBatch = async (bearer: string, sessionIds: string[]) => await app.inject({
                    method: 'POST', url: path, headers: { authorization: `Bearer ${bearer}` },
                    payload: { queries: sessionIds.map(sessionId => ({ teamQuotaForSession: { sessionId } })) },
                });
                const readFrames = (answer: typeof batch) => {
                    expect(answer.statusCode, answer.body).toBe(200);
                    return answer.body.trim().split('\n').map(line => ProviderAccountUsageDaySummaryBatchFrameV1Schema.parse(JSON.parse(line)))
                        .sort((left, right) => left.index - right.index);
                };
                const selection = { resourceId: resource.id, service };
                const browser = await presentUserBatch(token, [session.id, unboundSession.id]);
                expect(readFrames(browser)).toEqual([
                    encrypted
                        ? { index: 0, kind: 'team_quota_for_session', value: { ok: false, reasonCode: 'machine_required' }, selection }
                        : { index: 0, kind: 'team_quota_for_session', value: result,
                            freshness: response.headers['x-happier-quota-freshness'], selection },
                    { index: 1, kind: 'team_quota_for_session', value: { ok: false, reasonCode: 'not_bound' } },
                ]);
                for (const privateValue of [fixture.custodian.id, 'private-first-account', first.recordId]) {
                    expect(browser.body).not.toContain(privateValue);
                }

                const scoped = await signedBatch({ queries: [{ teamQuotaForSession: { sessionId: session.id, initiatorMachineId: fixture.worker.id } }] });
                if (encrypted) {
                    expect(readFrames(scoped)).toEqual([{
                        index: 0, kind: 'team_quota_for_session', selection,
                        value: { ok: true, plainWindows: [], routes: [expect.objectContaining({ authority: expect.objectContaining({
                            payload: expect.objectContaining({ consumer: { kind: 'quota_read', sessionId: session.id },
                                initiator: expect.objectContaining({ accountId: fixture.requester.id }) }),
                        }) })] },
                    }]);
                    expect(scoped.body).not.toContain(String(sentinel));
                    expect(scoped.body).not.toContain(first.recordId);
                } else {
                    expect(readFrames(scoped)).toEqual([{ index: 0, kind: 'team_quota_for_session', value: result,
                        freshness: response.headers['x-happier-quota-freshness'], selection }]);
                }
                const otherToken = await auth.createToken(fixture.custodian.id, undefined,
                    { kind: 'account', authority: 'present_user', signIn: 'new' });
                const readsBeforeForeign = homeSelectionReads.length;
                expect(readsBeforeForeign).toBeGreaterThan(0);
                expect(readFrames(await presentUserBatch(otherToken, [session.id, missingSessionId]))).toEqual(
                    [0, 1].map(index => ({ index, kind: 'team_quota_for_session', value: { ok: false, reasonCode: 'resource_forbidden' } })),
                );
                expect(homeSelectionReads).toHaveLength(readsBeforeForeign);
            }
            if (!encrypted) {
                expect(result.routes).toEqual([]);
                const remainingPct = mode === 'plain' ? sentinel : 40;
                expect(result.plainWindows).toEqual([expect.objectContaining({ meterId: 'weekly', remainingPct, observations: 1 })]);
                if (mode === 'plain') {
                    expect(response.headers['x-happier-quota-freshness']).toBe(`${first.fetchedAtMs},${first.staleAfterMs}`);
                }
                if (mode === 'plain_pool') {
                    for (const privateValue of [first.resource.id, secondResourceId!, duplicateResourceId!,
                        'private-first-account', 'private-second-account', first.recordId]) {
                        expect(response.body).not.toContain(privateValue);
                    }
                    await db.teamCredentialResource.updateMany({ where: { id: { in: [first.resource.id, duplicateResourceId!] } },
                        data: { quotaVisible: false } });
                    expect((await open()).json()).toEqual({ ok: true, routes: [], plainWindows: [
                        expect.objectContaining({ meterId: 'weekly', remainingPct: secondSentinel, observations: 1 }),
                    ] });
                    await db.teamCredentialResource.update({ where: { id: secondResourceId! }, data: { quotaVisible: false } });
                    expect((await open()).json()).toEqual({ ok: false, reasonCode: 'quota_hidden' });

                    // The owner's own accounts, both refused by the vendor after their last reading.
                    const groupId = 'used-up-pool';
                    const digests = { qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                        qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }) };
                    const group = await db.connectedServiceAuthGroup.create({ data: { accountId: fixture.custodian.id, ...digests,
                        servicePluginId: service.pluginId, serviceLocalId: service.localId, groupId, policyJson: '{}' } });
                    const untilMs = Date.now() + 60_000;
                    const credentials = await db.serviceAccountToken.findMany({ orderBy: { connectedAccountId: 'asc' },
                        where: { accountId: fixture.custodian.id, qualifiedServiceDigest: digests.qualifiedServiceDigest } });
                    await db.connectedServiceAuthGroupMember.createMany({ data: credentials.map(({ id, qualifiedIdentityDigest, profileId }, index) => ({
                        accountId: fixture.custodian.id, ...digests, groupDbId: group.id, credentialId: id, qualifiedIdentityDigest, profileId,
                        stateJson: JSON.stringify({ quotaExhaustedUntilMs: untilMs + index * 60_000, lastFailureKind: 'usage_limit' }),
                    })) });
                    const pool = await fixture.createResource(groupId);
                    resource = await db.teamCredentialResource.update({ where: { id: pool.id }, data: { sourceBindingJson: JSON.stringify({
                        v: 1, kind: 'connected_pool', target: { kind: 'group', service, groupId }, poolIncarnation: group.id }) } });
                    expect((await open()).json()).toEqual({ ok: true, routes: [], plainWindows: [
                        expect.objectContaining({ meterId: 'weekly', remainingPct: 0, resetsAt: untilMs, observations: 1 }),
                    ] });
                }
            } else {
                expect(response.headers['x-happier-quota-freshness']).toBeUndefined();
                expect(result.plainWindows).toEqual([]);
                expect(result.routes).toEqual([expect.objectContaining({ authority: expect.objectContaining({ payload: expect.objectContaining({
                    consumer: { kind: 'quota_read' }, initiator: expect.objectContaining({ accountId: fixture.requester.id }),
                    target: expect.objectContaining({ custodianAccountId: fixture.custodian.id }),
                }) }) })]);
                expect((await open()).json()).toEqual({ ok: false, reasonCode: 'machine_required' });
                const authority = result.routes[0]!.authority;
                const brokerToken = await auth.createToken(fixture.custodian.id, undefined,
                    { kind: 'account', authority: 'present_user', signIn: 'new' });
                const admitQuota = (token = brokerToken, grant = authority) => app.inject({
                    method: 'POST', url: '/v1/teams/credential-resources/broker/admit',
                    headers: { authorization: `Bearer ${token}` }, payload: { v: 4, authority: grant },
                });
                const accepted = await admitQuota();
                expect(accepted.statusCode, accepted.body).toBe(200);
                const admission = ProviderBrokerQuotaAdmissionResponseV4Schema.parse(accepted.json());
                if (!admission.ok) throw new Error(admission.reasonCode);
                const sealed = await openXWingBoxV1WithPortableKem({
                    envelope: Buffer.from(admission.sealedSources, 'base64'), recipient: brokerRecipient, purpose: 'team-credential',
                    context: new TextEncoder().encode(authority.payload.grantId),
                });
                expect(sealed).not.toBeNull();
                const expectedSources = secondResourceId ? ['private-first-account', 'private-second-account'] : ['private-first-account'];
                const decoded = JSON.parse(new TextDecoder().decode(sealed!));
                expect(decoded).toHaveLength(expectedSources.length);
                expect(decoded).toEqual(expect.arrayContaining(expectedSources.map(accountId => ({
                    teamId: resource.teamId, resourceId: expect.any(String), source: expect.objectContaining({
                        kind: 'connected_account', target: expect.objectContaining({ account: { service, accountId } }) }),
                }))));
                expect((await admitQuota(token)).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });

                const another = ProviderBrokerQuotaOpenResponseV4Schema.parse((await open(fixture.worker.id)).json());
                if (!another.ok) throw new Error(another.reasonCode);
                const anotherAuthority = another.routes[0]!.authority;
                expect(anotherAuthority.payload.grantId).not.toBe(authority.payload.grantId);
                const swapped = await admitQuota(brokerToken, {
                    ...authority, payload: { ...authority.payload, sealedAdmission: anotherAuthority.payload.sealedAdmission },
                });
                expect(swapped.statusCode, swapped.body).toBe(200);
                expect(swapped.json()).toEqual({ ok: false, reasonCode: 'invalid_request' });

                const hiddenResourceId = secondResourceId ? first.resource.id : resource.id;
                await db.teamCredentialResource.update({ where: { id: hiddenResourceId }, data: { quotaVisible: false } });
                expect((await admitQuota()).json()).toEqual({ ok: false, reasonCode: 'quota_hidden' });
                await db.teamCredentialResource.update({ where: { id: hiddenResourceId }, data: { quotaVisible: true } });
                await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: hiddenResourceId } });
                expect((await admitQuota()).json()).toEqual({ ok: false, reasonCode: 'access_removed' });
                // Restore the fixture's entitlement for the placement checks below.
                const membership = await db.teamMembership.findFirstOrThrow({
                    where: { teamId: fixture.team.id, accountId: fixture.requester.id },
                });
                await db.teamCredentialMemberGrant.create({ data: {
                    resourceId: hiddenResourceId, teamMembershipId: membership.id, deliveryMode: 'brokered',
                } });
                expect(homeUsageReads).toEqual([]);
                expect(response.body).not.toContain(String(sentinel));
                expect(response.body).not.toContain('private-first-account');
                expect(response.body).not.toContain('private-second-account');
                if (secondResourceId) {
                    expect(response.body).not.toContain(first.resource.id);
                    expect(response.body).not.toContain(secondResourceId);
                    const secondBroker = await db.machine.create({ data: {
                        id: `second-broker-${fixture.custodian.id}`, accountId: fixture.custodian.id, metadata: '{}',
                        kind: 'persistent', active: true, operationProtocolCapabilitiesRevision: 1,
                        installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture(new Uint8Array(32).fill(20)).publicKey),
                        installationXWingPublicKey: Uint8Array.from((await createXWingDraft11Recipient(new Uint8Array(32).fill(62))).publicKey),
                        operationProtocolCapabilities: {
                            irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) },
                            providerBrokerIngress: { protocolVersions: [1, 4] },
                        },
                    } });
                    onlineMachines.push(secondBroker);
                    await db.teamCredentialResource.update({ where: { id: secondResourceId }, data: { brokerMachineId: secondBroker.id } });
                    expect((await open(fixture.worker.id)).json()).toEqual({ ok: false, reasonCode: 'broker_unavailable' });
                }
                expect(result.routes[0]?.authority.payload).not.toHaveProperty('source');
                expect(logs.join('')).not.toContain(String(sentinel));
            }
            expect(forwardRpc).not.toHaveBeenCalled();
        } finally {
            observe();
            await app.close();
        }
        if (encrypted) {
            const stored = await db.providerAccountUsageRecord.findUniqueOrThrow({
                where: { accountId_recordId: { accountId: fixture.custodian.id, recordId: first.recordId } },
                include: { history: true },
            });
            expect(stored).toMatchObject({ payloadMode: 'sealed_account_scoped_v1', snapshot: null });
            expect(JSON.stringify(stored)).not.toContain(String(sentinel));
        }
    });

    it.each(['resource', 'team_member'] as const)('opens a brokered Account grant on the exact recipient Session and enforces a %s limit and withdrawal', async (subjectKind) => {
        const fixture = await createBrokerFixture('account-grant');
        const teamResource = await fixture.createResource('account-grant-source');
        const session = await fixture.createSession();
        const resource = await db.teamCredentialResource.create({ data: {
            custodianAccountId: fixture.custodian.id,
            displayName: 'Account grant',
            enabled: true,
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: teamResource.sourceBindingJson,
            brokerMachineId: fixture.broker.id,
        } });
        await db.teamCredentialAccountGrant.create({ data: {
            resourceId: resource.id, accountId: fixture.requester.id, deliveryMode: 'brokered',
        } });
        await db.teamMembership.deleteMany({ where: { teamId: fixture.team.id } });

        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherSession = await db.session.create({ data: { accountId: other.id, tag: other.id, metadata: '{}' } });
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: otherSession.id, accountId: other.id, authentication: TEST_AUTHENTICATION,
            intents: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
                expectedResourceRevision: resource.revision, deliveryMode: 'brokered', teamId: null }],
        }))).resolves.toEqual({ ok: false, reason: 'access_removed' });
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION, null);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(opened.reasonCode);
        expect(opened.authority.payload).toMatchObject({
            teamId: null, target: { custodianAccountId: fixture.custodian.id, machineId: fixture.broker.id },
        });
        await expect(inTx(tx => upsertTeamCredentialUsageLimitInTx(tx, {
            actorAccountId: fixture.custodian.id,
            body: { resourceId: resource.id, expectedRevision: resource.revision, limit: {
                subjectKind, subjectId: subjectKind === 'team_member' ? fixture.requester.id : '',
                period: 'day', metric: 'inference_requests', maximum: '1', enabled: true,
            } },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        const observedAt = new Date();
        await expect(fixture.admit({ resource, authority: opened.authority, requestId: 'live', generation: true, observedAt }))
            .resolves.toMatchObject({ ok: true });
        await expect(fixture.admit({ resource, authority: opened.authority, requestId: 'limited', generation: true, observedAt }))
            .resolves.toMatchObject({ ok: false, reasonCode: 'team_credential_usage_limit',
                usageLimit: { metric: 'inference_requests', remaining: '0' } });

        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            input: { resourceId: resource.id, expectedRevision: resource.revision,
                allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        const withdrawn = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        await expect(fixture.admit({ resource: withdrawn, authority: opened.authority, requestId: 'withdrawn', generation: true }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
    });

    it('serves a model lent to one person on the background Run they start on a third person’s computer', async () => {
        const fixture = await createBrokerFixture('personal-run');
        const borrower = fixture.requester;
        const teamResource = await fixture.createResource('personal-run-source');
        const resource = await db.teamCredentialResource.create({ data: {
            custodianAccountId: fixture.custodian.id, displayName: 'Lent model', enabled: true,
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: teamResource.sourceBindingJson, brokerMachineId: fixture.broker.id,
        } });
        await db.teamCredentialAccountGrant.create({ data: {
            resourceId: resource.id, accountId: borrower.id, deliveryMode: 'brokered',
        } });
        await db.teamMembership.deleteMany({ where: { teamId: fixture.team.id } });
        const host = await db.account.create({ data: { encryptionMode: 'plain' } });
        const thirdPerson = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = crypto.randomUUID();
        await db.machine.update({ where: { id: fixture.worker.id }, data: { accountId: host.id, installationId,
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        // The host knows both people from a Team that has nothing to do with the loan.
        const hostTeam = await db.team.create({ data: { name: 'Host Team' } });
        await db.teamMembership.createMany({ data: [host, borrower, thirdPerson].map((account, index) => ({
            teamId: hostTeam.id, accountId: account.id, role: index === 0 ? 'owner' : 'member' })) });
        for (const accountId of [borrower.id, thirdPerson.id]) {
            await expect(inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: host.id, machineId: fixture.worker.id,
                principal: { kind: 'account', accountId }, level: 'view' }))).resolves.toMatchObject({ kind: 'saved' });
        }
        const workflow = await db.automationRun.create({ data: {
            id: crypto.randomUUID(), accountId: borrower.id, linkedAccountId: borrower.id, originKind: 'direct', causeKind: null,
            claimedByMachineId: fixture.worker.id, state: 'running', scheduledAt: new Date(0), dueAt: new Date(0),
            workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: '{}',
            assignments: { create: { machineId: fixture.worker.id, admittedMachineInstallationId: installationId } },
        } });
        /** The computer's own answer about one of its Runs; the Home decides everything else from stored rows. */
        const currentRun = (workflowRunId?: string): OpenInput['resolveExecutionRunCurrentness'] =>
            createExecutionRunBrokerCurrentnessResolver({
                resolveServerIdentityId: async () => 'srv_personal_run', createNonce: () => crypto.randomUUID(),
                app: { forwardRpcForUser: async ({ params }) => {
                    const asked = DaemonExecutionRunBrokerAuthorityRequestV1Schema.parse(params);
                    return { ok: true, verifiedMachineInstallationId: installationId, result: {
                        status: 'current', requestNonce: asked.requestNonce, serverIdentityId: asked.serverIdentityId,
                        workerMachineId: asked.workerMachineId, requestingAccountId: asked.requestingAccountId,
                        executionRunId: asked.executionRunId, occurrenceId: 'personal-run', parentSessionId: null,
                        ...(workflowRunId ? { workflowRunId } : {}), intent: 'agent', runtimeState: 'active_turn',
                        teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' },
                    } };
                } },
            });
        const openRun = (actorAccountId: string, options: Readonly<{ workflowRunId?: string;
            refreshAuthority?: SignedProviderBrokerModelRouteGrantV1 }> = {}) => fixture.open({
            actorAccountId, resource, consumer: { kind: 'execution_run', executionRunId: 'run-of-the-borrower' },
            authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness: currentRun(options.workflowRunId),
            ...(options.refreshAuthority ? { refreshAuthority: options.refreshAuthority } : {}),
        });
        const opened = await openRun(borrower.id);
        if (!opened.ok) throw new Error(`the borrower's own Run was refused: ${opened.reasonCode}`);
        for (const accountId of [thirdPerson.id, host.id]) {
            await expect(openRun(accountId)).resolves.toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        }
        // A Workflow's Run is not the borrower's own use, whether or not the Home can verify that Workflow.
        for (const workflowRunId of [workflow.id, crypto.randomUUID()]) {
            await expect(openRun(borrower.id, { workflowRunId })).resolves.toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        }

        await expect(inTx(tx => upsertTeamCredentialUsageLimitInTx(tx, { actorAccountId: fixture.custodian.id,
            body: { resourceId: resource.id, expectedRevision: resource.revision, limit: { subjectKind: 'team_member',
                subjectId: borrower.id, period: 'day', metric: 'inference_requests', maximum: '1', enabled: true } },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        const observedAt = new Date();
        const admit = (requestId: string) => fixture.admit({ resource, authority: opened.authority, requestId, generation: true,
            observedAt, resolveExecutionRunCurrentness: currentRun() });
        await expect(admit('first')).resolves.toMatchObject({ ok: true });
        await expect(admit('second')).resolves.toMatchObject({ ok: false, reasonCode: 'team_credential_usage_limit',
            usageLimit: { metric: 'inference_requests', remaining: '0' } });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);

        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, { actorAccountId: fixture.custodian.id,
            input: { resourceId: resource.id, expectedRevision: resource.revision,
                allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        // The next request, the next connection of the same Run, and the Run opened again all stop.
        await expect(admit('withdrawn')).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(openRun(borrower.id, { refreshAuthority: opened.authority })).resolves.toMatchObject({ ok: false });
        await expect(openRun(borrower.id)).resolves.toMatchObject({ ok: false });
        const withdrawn = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        await expect(fixture.open({ resource: withdrawn, consumer: { kind: 'execution_run', executionRunId: 'run-of-the-borrower' },
            authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness: currentRun() }))
            .resolves.toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
    });

    it('admits first and second Pi broker generations before turn publication and still refuses withdrawal', async () => {
        // The daemon catalog is a remote boundary; use the Pi/OpenAI-chat
        // application shape of the reported Muse-model carrier, not a native Muse Agent.
        const fixture = await createBrokerFixture('pi-first-turn', { application: {
            agentTargetKey: 'agent:happier.agent.pi/pi',
            implementationIdentity: { pluginId: 'happier.agent.muse', localId: 'muse' },
            endpointTemplateId: 'openai-chat', protocol: 'openai-chat',
        } });
        const resource = await fixture.createResource('muse-provider');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`broker open failed: ${opened.reasonCode}`);
        const admit = (requestId: string) => fixture.admit({ authority: opened.authority, resource, requestId, generation: true });
        // Cold first call arrives before the asynchronously published begin.
        await expect(admit('cold')).resolves.toMatchObject({ ok: true });
        const mutate = async (turnId: string, action: 'begin' | 'complete', observedAt: number) => {
            await expect(applySessionTurnMutation({ actorUserId: fixture.requester.id,
                authentication: TEST_AUTHENTICATION,
                mutation: { v: 1, sessionId: session.id, mutationId: `${turnId}-${action}`, turnId, action, observedAt },
            })).resolves.toMatchObject({ ok: true, didApply: true });
        };
        await mutate('first', 'begin', 1);
        await expect(admit('first-active')).resolves.toMatchObject({ ok: true });
        await mutate('first', 'complete', 2);
        // The second call can likewise precede its own begin; the completed
        // prior turn must not be used for this request's attribution.
        await expect(admit('second-before-begin')).resolves.toMatchObject({ ok: true });
        await mutate('second', 'begin', 3);
        await expect(admit('second-active')).resolves.toMatchObject({ ok: true });
        await expect(db.usageEvent.findMany({ where: { teamCredentialResourceId: resource.id },
            orderBy: { observedAt: 'asc' }, select: { turnId: true } })).resolves.toEqual([
            { turnId: null }, { turnId: 'first' }, { turnId: null }, { turnId: 'second' },
        ]);
        await fixture.suspendRequester();
        await expect(admit('withdrawn')).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(4);
    });

    it('distinguishes inactive Session refusal from turn-publication refusal without exposing state', async () => {
        const fixture = await createBrokerFixture('inactive-reason');
        const resource = await fixture.createResource('inactive-provider');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`broker open failed: ${opened.reasonCode}`);
        await db.session.update({ where: { id: session.id }, data: { active: false } });
        const warn = vi.spyOn(logger, 'warn');
        try {
            await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'inactive', generation: true }))
                .resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
            expect(warn).toHaveBeenCalledWith({ module: 'provider-broker-admission', operation: 'request',
                reasonCode: 'session_not_active', refusalReason: 'session_missing_or_inactive' });
        } finally { warn.mockRestore(); }
    });

    it('keeps an admitted Session carrier retryable across presence expiry and refuses it after publisher close', async () => {
        const fixture = await createBrokerFixture('carrier-presence', { application: {
            ...FIXTURE_APPLICATION, protocol: 'openai-chat',
        } });
        const resource = await fixture.createResource('carrier-presence-provider');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const publisher = createSessionPublisherPresence();
        const socket = {};
        const registration = await publisher.registerPublisher({
            socket,
            binding: { accountId: fixture.requester.id, machineId: fixture.worker.id, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 },
        });
        if (registration.status !== 'registered') throw new Error(`publisher registration failed: ${registration.status}`);
        const input = { resource, sessionId: session.id, authentication: TEST_AUTHENTICATION };
        const opened = await fixture.open(input);
        if (!opened.ok) throw new Error(`broker open failed: ${opened.reasonCode}`);
        const refresh = () => fixture.open({ ...input, refreshAuthority: opened.authority });
        await expect(refresh()).resolves.toMatchObject({ ok: true });

        await expect(expireSessionPublisherCandidates({
            candidates: [{ sessionId: session.id, observedFence: registration.committedFence }],
        })).resolves.toMatchObject([{ status: 'expired' }]);
        await expect(refresh()).resolves.toEqual(brokerUnavailable('session_presence_unavailable'));
        await expect(fixture.open(input)).resolves.toEqual(brokerUnavailable('session_presence_unavailable'));
        await expect(fixture.catalog({ authority: opened.authority, resource }))
            .resolves.toEqual(brokerUnavailable('session_presence_unavailable'));
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'offline', generation: true }))
            .resolves.toEqual(brokerUnavailable('session_presence_unavailable'));
        await expect(db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).resolves.toBe(0);

        await expect(publisher.touchPublisher({ socket })).resolves.toMatchObject({ status: 'touched' });
        await expect(refresh()).resolves.toMatchObject({ ok: true });
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'recovered', generation: true }))
            .resolves.toMatchObject({ ok: true });

        await expect(publisher.closePublisher({ socket })).resolves.toMatchObject({ status: 'closed' });
        await expect(refresh()).resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
    });

    it.each(['machine-agent37', 'machine-boat'] as const)('admits declared managed provider roles for %s under the requesting native Action', async plugin => {
        const fixture = await createBrokerFixture(`finite-managed-${plugin}`);
        const { PLUGIN_MANIFEST } = plugin === 'machine-agent37'
            ? await import('../../../../../../packages/plugins/machine-agent37/src/manifest')
            : await import('../../../../../../packages/plugins/machine-boat/src/manifest');
        const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
        const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
        const { createReleaseLessDeclarationV1 } = await import('@/app/plugins/availability/currentDeclaration');
        const { admitTeamCredentialActionDeclarationInTx, readTeamCredentialActionDeclaration } = await import('./actionDeclarationAdmission');
        await db.accountPluginIntent.create({ data: { accountId: fixture.requester.id, pluginId: manifest.id,
            enabled: true, desiredVersion: null, writableCollections: [], releaseLessDeclaration: createReleaseLessDeclarationV1(manifest) } });
        const descriptor = manifest.contributes.machineProvisioners[0]!;
        const service = { pluginId: manifest.id, localId: manifest.contributes.connectedAccountDescriptors[0]!.id };
        const source = { v: 1 as const, kind: 'connected_account' as const, credentialIncarnation: 'owner-credential',
            target: { kind: 'account' as const, account: { service, accountId: 'owner-cloud' } } };
        for (const role of ['options', 'acquire'] as const) {
            const localId = descriptor.actions[role]!;
            const consumer = { kind: 'action_operation' as const, operationId: `native-${role}`,
                actionId: `${manifest.id}/actions/${localId}`, pluginVersion: manifest.version,
                purpose: { consumer: { pluginId: manifest.id, localId }, purpose: 'cloud-api' } };
            const input = { accountId: fixture.requester.id, machineId: fixture.worker.id,
                rootActionId: role === 'options' ? 'machines.provisioners.options' : 'machines.managed.acquire',
                pluginVersion: manifest.version, consumer, source,
                preparedDeclaration: await readTeamCredentialActionDeclaration({ accountId: fixture.requester.id,
                    machineId: fixture.worker.id, consumer }) };
            expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, input)))
                .toMatchObject({ ok: true, action: { id: localId } });
            expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
                rootActionId: 'machines.managed.get' })))
                .toEqual({ ok: false, reason: 'action_not_declared' });
            expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
                consumer: { ...consumer, actionId: 'example.other/actions/options' } })))
                .toEqual({ ok: false, reason: 'action_not_declared' });
        }
    });

    it('admits a finite Action only for its current declared purpose and shared source', async () => {
        const fixture = await createBrokerFixture('finite-declaration');
        const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
        const { createReleaseLessDeclarationV1 } = await import('@/app/plugins/availability/currentDeclaration');
        const { admitTeamCredentialActionDeclarationInTx, readTeamCredentialActionDeclaration } = await import('./actionDeclarationAdmission');
        const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.cloud', version: '1.0.0',
            displayName: 'Cloud', engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            hostAccess: { required: [{ id: 'cloud-api', capability: 'connectedAccounts', reason: 'Provision Machines',
                scope: { serviceRefs: ['cloud'], operations: ['use'] } }], optional: [] },
            contributes: { actions: [{ id: 'options', title: 'Options', scopes: ['machine'], surfaces: ['plugin'],
                dangerLevel: 'safe', execution: { target: 'daemon' }, hostAccess: ['cloud-api'],
                inputSchema: { type: 'object' }, resultSchema: { type: 'object' } }] } });
        await db.accountPluginIntent.create({ data: { accountId: fixture.requester.id, pluginId: manifest.id,
            enabled: true, desiredVersion: null, writableCollections: [], releaseLessDeclaration: createReleaseLessDeclarationV1(manifest) } });
        const consumer = { kind: 'action_operation' as const, operationId: 'finite-request',
            actionId: 'example.cloud/actions/options', pluginVersion: manifest.version,
            purpose: { consumer: { pluginId: manifest.id, localId: 'options' }, purpose: 'cloud-api' } };
        const source = { v: 1 as const, kind: 'connected_account' as const, credentialIncarnation: 'owner-credential',
            target: { kind: 'account' as const, account: { service: { pluginId: manifest.id, localId: 'cloud' }, accountId: 'owner-cloud' } } };
        const preparedDeclaration = await readTeamCredentialActionDeclaration({ accountId: fixture.requester.id,
            machineId: fixture.worker.id, consumer });
        const input = { accountId: fixture.requester.id, machineId: fixture.worker.id, rootActionId: consumer.actionId,
            pluginVersion: manifest.version, consumer, source, preparedDeclaration };
        const admitted = await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, input));
        expect(admitted).toMatchObject({ ok: true, declaration: { version: manifest.version,
            manifestDigestSha256: createReleaseLessDeclarationV1(manifest).manifestDigestSha256 }, action: { id: 'options' } });
        expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
            rootActionId: 'action.invoke' }))).toEqual({ ok: false, reason: 'action_not_declared' });
        expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
            rootActionId: 'action.invoke', admittedReviewedChildActionId: 'example.cloud/actions/other' })))
            .toEqual({ ok: false, reason: 'action_not_declared' });
        expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
            rootActionId: 'action.invoke', admittedReviewedChildActionId: consumer.actionId })))
            .toMatchObject({ ok: true, action: { id: 'options' } });
        expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
            consumer: { ...consumer, purpose: { ...consumer.purpose, purpose: 'undeclared' } } })))
            .toEqual({ ok: false, reason: 'purpose_not_declared' });
        expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, { ...input,
            source: { ...source, target: { ...source.target, account: { ...source.target.account,
                service: { pluginId: 'example.other', localId: 'cloud' } } } } })))
            .toEqual({ ok: false, reason: 'source_not_declared' });
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: fixture.requester.id, pluginId: manifest.id } },
            data: { enabled: false } });
        expect(await inTx(tx => admitTeamCredentialActionDeclarationInTx(tx, input)))
            .toEqual({ ok: false, reason: 'action_not_declared' });
        expect(await readTeamCredentialActionDeclaration({ accountId: fixture.requester.id,
            machineId: fixture.worker.id, consumer })).toBeNull();
    });

    it.each(['connected_account', 'connected_pool'] as const)('preserves reconnect-required source health in %s broker admission', async kind => {
        const fixture = await createBrokerFixture(`reauth-${kind}`);
        const service = { pluginId: 'example.connected-accounts', localId: 'service' };
        const ref = { service, accountId: 'reauth-source' };
        const metadata = { v: 4, storage: 'stored_envelope_v1', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', values: {} };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: fixture.custodian.id, ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'device' }),
            token: Buffer.from('constructed-private-token'), metadata,
        } });
        const groupId = 'reauth-pool';
        const pool = await db.connectedServiceAuthGroup.create({ data: {
            accountId: fixture.custodian.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            groupId, displayName: 'Source health pool', policyJson: '{}', activeConnectedAccountId: ref.accountId,
        } });
        await db.connectedServiceAuthGroupMember.create({ data: {
            groupDbId: pool.id, accountId: fixture.custodian.id, credentialId: credential.id,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(ref), priority: 0, enabled: true,
        } });
        const initial = await fixture.createResource('reauth-resource');
        const resource = await db.teamCredentialResource.update({ where: { id: initial.id }, data: {
            sourceBindingJson: JSON.stringify(kind === 'connected_account'
                ? { v: 1, kind, target: { kind: 'account', account: ref }, credentialIncarnation: credential.id }
                : { v: 1, kind, target: { kind: 'group', service, groupId }, poolIncarnation: pool.id }),
        } });
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(opened.reasonCode);
        const resolveRun: NonNullable<OpenInput['resolveExecutionRunCurrentness']> = async () => ({
            ok: true, parentSessionId: session.id, occurrenceId: 'reauth-run-occurrence', intent: 'agent', runtimeState: 'active_turn',
            teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' },
        });
        const runOpened = await fixture.open({ resource, consumer: { kind: 'execution_run', executionRunId: 'reauth-run' },
            authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness: resolveRun });
        if (!runOpened.ok) throw new Error(runOpened.reasonCode);
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({ kind: 'connected_account', service, connectedAccountId: ref.accountId });
        await db.serviceAccountToken.update({ where: { id: credential.id }, data: {
            metadata: { ...metadata, health: { v: 1, status: 'needs_reauth', reconnectRequired: true } },
        } });
        // A fresh open reports source health. An admitted catalog or model
        // request does not re-read that source's health.
        expect(await fixture.catalog({ resource, authority: opened.authority }))
            .toEqual({ ok: true });
        expect(await fixture.catalog({ resource, authority: runOpened.authority }))
            .toEqual({ ok: true });
        expect(await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
            .toMatchObject({ ok: false, reasonCode: 'connected_service_credential_reconnect_required' });
        await db.serviceAccountToken.update({ where: { id: credential.id }, data: { metadata } });
        expect(await fixture.admit({ resource, authority: opened.authority, sourceMemberKey, requestId: 'recovered' })).toMatchObject({ ok: true });
        expect((await db.connectedServiceAuthGroup.findUniqueOrThrow({ where: { id: pool.id } })).activeConnectedAccountId).toBe(ref.accountId);
    });

    it('preserves the consumer refusal when the Session loses its Machine access', async () => {
        const fixture = await createBrokerFixture('consumer-machine-refusal');
        const resource = await fixture.createResource('consumer-machine-connection');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`broker open failed: ${opened.reasonCode}`);
        await db.accessKey.deleteMany({ where: { accountId: fixture.requester.id,
            machineId: fixture.worker.id, sessionId: session.id } });
        const sink = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
                .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation: 'open',
                reasonCode: 'resource_forbidden', refusalReason: 'consumer_machine_access_missing',
            }]]);
        } finally {
            sink.mockRestore();
        }
        // Machine access is decided on fresh admission; an admitted catalog
        // read does not repeat that decision.
        await expect(fixture.catalog({ authority: opened.authority, resource }))
            .resolves.toEqual({ ok: true });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(0);
    });

    it('records one content-free deciding check per refusal and lets a transient presence failure recover', async () => {
        const fixture = await createBrokerFixture('refusal-reasons');
        const connectionId = 'private-connection-never-logged';
        const resource = await fixture.createResource(connectionId);
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        // Pino is the external diagnostic sink; admission and storage remain real.
        const sink = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const open = (extra: Partial<Parameters<typeof fixture.open>[0]> = {}) => fixture.open({
            resource, sessionId: session.id, authentication: TEST_AUTHENTICATION, ...extra,
        });
        const expectRecord = (refusalReason: string, operation = 'open') => {
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation,
                reasonCode: 'broker_unavailable', refusalReason,
            }]]);
            sink.mockClear();
        };
        try {
            let presenceReads = 0;
            await expect(open({ readCurrentPresence: async () => {
                presenceReads += 1;
                throw new Error('private transport failure never logged');
            } })).resolves.toEqual(brokerUnavailable('presence_read_failed'));
            expect(presenceReads).toBe(1); // A refused request settles without re-polling.
            expectRecord('presence_read_failed');
            const opened = await open();
            if (!opened.ok) throw new Error(`expected recovery: ${opened.reasonCode}`);
            expect(sink).not.toHaveBeenCalled();

            const authorityInput = {
                authenticatedBrokerAccountId: fixture.custodian.id,
                authority: opened.authority,
                expectedResourceRevision: resource.revision,
                verifyAuthority: (candidate: SignedProviderBrokerModelRouteGrantV1) => candidate.payload.grantId === opened.authority.payload.grantId,
            };
            const { result: catalog, readSnapshots, writeTransactions } = await captureSqliteTransactionModes(undefined,
                () => authorizeTeamCredentialProviderModelCatalog(authorityInput));
            expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
            expect(catalog).toEqual({ ok: true });
            expect(sink).not.toHaveBeenCalled();
            // Both admitted catalog and request reads use job activity only;
            // presence is observed during the open above.
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: authorityInput.authenticatedBrokerAccountId,
                verifyAuthority: authorityInput.verifyAuthority,
                observedAt: new Date(1),
                request: {
                    v: 1, authority: opened.authority, expectedResourceRevision: resource.revision,
                    sourceMemberKey: providerSourceMemberKey(connectionId, 'apiKey'),
                    requestId: 'admitted-request-without-presence-read',
                    requestFacts: { generation: false, routeKind: 'openai_responses', modelId: 'model-1', reasoningEffort: null },
                },
            })).resolves.toMatchObject({ ok: true });
            expect(sink.mock.calls.filter(([entry]) => (entry as { module?: string } | undefined)?.module
                === 'provider-broker-admission')).toEqual([]);
            sink.mockClear();

            await expect(open({ readCurrentPresence: async () => ({
                initiatorPresence: { state: 'known', machineIds: new Set([fixture.worker.id]) },
                brokerPresence: { state: 'known', machineIds: new Set<string>() },
            }) })).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
            expectRecord('broker_offline');

            await expect(open({ readCurrentPresence: async () => ({
                initiatorPresence: { state: 'known', machineIds: new Set([fixture.worker.id]) },
                brokerPresence: { state: 'unavailable' },
            }) })).resolves.toEqual(brokerUnavailable('broker_presence_unknown'));
            expectRecord('broker_presence_unknown');

            await db.teamMembership.update({
                where: { teamId_accountId: { teamId: fixture.team.id, accountId: fixture.requester.id } },
                data: { status: 'suspended' },
            });
            await expect(open()).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation: 'open',
                reasonCode: 'resource_forbidden', refusalReason: 'access_removed',
            }]]);
            sink.mockClear();
            await db.teamMembership.update({
                where: { teamId_accountId: { teamId: fixture.team.id, accountId: fixture.requester.id } },
                data: { status: 'active' },
            });

            const otherResource = await fixture.createResource('refusal-reasons-other-connection');
            await expect(fixture.open({
                resource: otherResource,
                sessionId: session.id,
                authentication: TEST_AUTHENTICATION,
            })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation: 'open',
                reasonCode: 'resource_forbidden', refusalReason: 'binding_missing',
            }]]);
            sink.mockClear();

            await db.machine.update({ where: { id: fixture.worker.id }, data: { operationProtocolCapabilities: {} } });
            const missingEndpoint = brokerUnavailable('initiator_endpoint_missing');
            await expect(open()).resolves.toEqual(missingEndpoint);
            expectRecord('initiator_endpoint_missing');
            sink.mockImplementationOnce(() => { throw new Error('diagnostic sink unavailable'); });
            await expect(open()).resolves.toEqual(missingEndpoint);

            // A later Session can open the same model once the Machine publishes
            // its endpoint. The failed admission must not become a shared result.
            await db.machine.update({ where: { id: fixture.worker.id }, data: {
                operationProtocolCapabilities: fixture.worker.operationProtocolCapabilities ?? {},
                operationProtocolCapabilitiesRevision: 2,
            } });
            const laterSession = await fixture.createSession('-later');
            await fixture.selectForSession(laterSession.id, resource, TEST_AUTHENTICATION);
            await expect(open({ sessionId: laterSession.id })).resolves.toMatchObject({
                ok: true,
                authority: { payload: { consumer: { kind: 'session', sessionId: laterSession.id } } },
            });
        } finally {
            sink.mockRestore();
        }
    });

    it('distinguishes failed and aborted Pool eligibility without retiring the binding', async () => {
        const fixture = await createBrokerFixture('refusal-pool');
        const resource = await fixture.createResource('pool-refusal-connection');
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: fixture.custodian.id, name: 'Refusal pool',
            members: { create: [{ machineId: fixture.broker.id, priorityTier: 0, enabled: true }] },
        } });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerMachineId: null, brokerPoolId: pool.id } });
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const sink = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            const open = (extra: Partial<Parameters<typeof fixture.open>[0]> = {}) => fixture.open({
                resource, sessionId: session.id, authentication: TEST_AUTHENTICATION, ...extra,
            });
            let eligibilityReads = 0;
            await expect(open({ readPoolSourceEligibility: async () => {
                eligibilityReads += 1;
                throw new Error('private eligibility failure never logged');
            } })).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
            expect(eligibilityReads).toBe(1);
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation: 'open',
                reasonCode: 'broker_unavailable', refusalReason: 'eligibility_read_failed',
            }]]);
            sink.mockClear();
            const abort = new AbortController();
            abort.abort();
            await expect(open({ signal: abort.signal })).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation: 'open',
                reasonCode: 'broker_unavailable', refusalReason: 'eligibility_aborted',
            }]]);
            sink.mockClear();
            await expect(open({ readPoolSourceEligibility: async () => ({
                eligibleMachineIds: new Set<string>(), reasons: new Map(),
            }) })).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
            expect(sink.mock.calls).toEqual([[{
                module: 'provider-broker-admission', operation: 'open',
                reasonCode: 'broker_unavailable', refusalReason: 'no_pool_candidates',
            }]]);
            sink.mockClear();
            await expect(open()).resolves.toMatchObject({ ok: true });
            expect(sink).not.toHaveBeenCalled();
        } finally {
            sink.mockRestore();
        }
    });

    it.each(['Team', 'personal'] as const)('retires %s broker authority when the canonical archive owner archives an active Session', async source => {
        const fixture = await createBrokerFixture(`archive-consumer-${source}`);
        const resource = await fixture.createResource(`archive-connection-${source}`);
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`broker open failed: ${opened.reasonCode}`);
        const current = () => source === 'Team'
            ? fixture.catalog({ authority: opened.authority, resource })
            : inTx(tx => admitProviderBrokerConsumerInTx(tx, { accountId: fixture.requester.id,
                initiatorMachineId: fixture.worker.id, consumer: { kind: 'session', sessionId: session.id }, executionRun: null }));
        expect(await current()).toMatchObject({ ok: true });
        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: session.id,
            wasArchived: false, archivedAt: new Date() }));
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { active: true } })).toEqual({ active: true });
        expect(await current()).toEqual({ ok: false, reasonCode: 'session_not_active' });
    });

    it.each(['connected_account', 'connected_pool'] as const)(
        'admits brokered OAuth %s without granting direct export and rejects withdrawn membership',
        async kind => {
            const fixture = await createBrokerFixture(`oauth-${kind}`);
            const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
            const ref = { service, accountId: 'oauth-source' };
            const credential = await db.serviceAccountToken.create({ data: {
                accountId: fixture.custodian.id,
                ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'device' }),
                token: Buffer.from('private-source-token'),
                metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', values: {} },
            } });
            const groupId = 'oauth-pool';
            const pool = await db.connectedServiceAuthGroup.create({ data: {
                accountId: fixture.custodian.id, servicePluginId: service.pluginId, serviceLocalId: service.localId,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
                groupId, displayName: 'OAuth source pool', policyJson: '{}',
            } });
            await db.connectedServiceAuthGroupMember.create({ data: {
                groupDbId: pool.id, accountId: fixture.custodian.id, credentialId: credential.id,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(ref), priority: 0, enabled: true,
            } });
            const initial = await fixture.createResource(`oauth-${kind}`);
            const resource = await db.teamCredentialResource.update({ where: { id: initial.id }, data: {
                sourceBindingJson: JSON.stringify(kind === 'connected_pool'
                    ? { v: 1, kind, target: { kind: 'group', service, groupId }, poolIncarnation: pool.id }
                    : { v: 1, kind, target: { kind: 'account', account: ref }, credentialIncarnation: credential.id }),
            } });
            const session = await fixture.createSession();
            await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
            const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
            expect(opened.ok).toBe(true);
            if (!opened.ok) throw new Error(opened.reasonCode);
            const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({
                kind: 'connected_account', service, connectedAccountId: ref.accountId,
            });
            expect(await inTx(tx => resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
                custodianAccountId: fixture.custodian.id, source: JSON.parse(resource.sourceBindingJson),
                sourceMemberKey, deliveryMode: 'direct',
            }))).toEqual({ status: 'unavailable', reason: 'unsupported_direct_source' });
            expect(await fixture.catalog({ resource, authority: opened.authority })).toMatchObject({ ok: true });
            expect(await fixture.admit({ resource, authority: opened.authority, sourceMemberKey, requestId: 'current' }))
                .toMatchObject({ ok: true });
            if (kind === 'connected_pool') {
                await db.connectedServiceAuthGroupMember.update({
                    where: { groupDbId_credentialId: { groupDbId: pool.id, credentialId: credential.id } }, data: { enabled: false },
                });
            } else {
                await db.serviceAccountToken.delete({ where: { id: credential.id } });
            }
            // Source/member withdrawal is not re-read per model request.
            if (kind === 'connected_account') {
                // Source removal affects the next acquisition. The already
                // admitted catalog read does not re-read that source.
                expect(await fixture.catalog({ resource, authority: opened.authority }))
                    .toEqual({ ok: true });
                expect(await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
                    .toMatchObject({ ok: false });
            } else {
                // A Pool authorizes the Pool, not one member: the custodian's own
                // Pool selector re-enters before each request and stops choosing
                // a disabled member (CLI "re-enters the canonical Pool source
                // owner and switches before the next admission uses a source").
                expect(await fixture.catalog({ resource, authority: opened.authority })).toEqual({ ok: true });
            }
        },
    );

    it('projects the accepted Team model witness on owner detail even before runner activation', async () => {
        const fixture = await createBrokerFixture('accepted-attach');
        const resource = await fixture.createResource('accepted-connection');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        await db.session.update({ where: { id: session.id }, data: { active: false, primaryTeamId: fixture.team.id } });
        const detail = await readSessionDetail({ userId: fixture.requester.id, sessionId: session.id,
            authentication: TEST_AUTHENTICATION,
            storedContentCompatibility: evaluateAccountStoredContentCompatibility({ status: 'missing' }) });
        expect(detail).toMatchObject({ status: 200, body: { session: { acceptedTeamCredentialBinding: {
            v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
            expectedResourceRevision: resource.revision, deliveryMode: 'brokered', teamId: fixture.team.id,
        } } } });
        const foreign = await readSessionDetail({ userId: fixture.custodian.id, sessionId: session.id,
            authentication: TEST_AUTHENTICATION,
            storedContentCompatibility: evaluateAccountStoredContentCompatibility({ status: 'missing' }) });
        expect(foreign.status).toBe(404);
        const edited = await inTx(tx => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: fixture.custodian.id, authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            patch: { resourceId: resource.id, expectedRevision: resource.revision, sessionUsePolicy: 'team_context_required' },
        }));
        expect(edited.ok).toBe(true);
        if (!edited.ok) throw new Error(edited.error);
        expect(edited.revision).toBe(resource.revision + 1);
        const attachedAgain = await readSessionDetail({ userId: fixture.requester.id, sessionId: session.id,
            authentication: TEST_AUTHENTICATION, storedContentCompatibility: evaluateAccountStoredContentCompatibility({ status: 'missing' }) });
        expect(attachedAgain).toMatchObject({ status: 200, body: { session: { acceptedTeamCredentialBinding: {
            resourceId: resource.id, expectedResourceRevision: edited.revision,
        } } } });
        expect(await inTx(tx => readSessionTeamCredentialBindingInTx(tx, { sessionId: session.id,
            slot: { kind: 'provider_model' }, deliveryMode: 'brokered' }))).toMatchObject({ resourceRevision: resource.revision });
    });

    it('asks the Run owner once at open and never for catalog reads, and still ends the Run job when the share is withdrawn', async () => {
        const fixture = await createBrokerFixture('run-single-owner-read');
        const resource = await fixture.createResource('run-single-owner-read-connection');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const resolveRun = vi.fn<NonNullable<OpenInput['resolveExecutionRunCurrentness']>>(async () => ({
            ok: true, parentSessionId: session.id, occurrenceId: 'single-read-occurrence',
            intent: 'agent', runtimeState: 'active_turn', activeTurnId: 'single-read-turn',
            teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' },
        }));
        const runOpen = await fixture.open({ resource, consumer: { kind: 'execution_run', executionRunId: 'single-read-run' },
            authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness: resolveRun });
        if (!runOpen.ok) throw new Error(runOpen.reasonCode);
        // One Run-owner read admits the open.
        expect(resolveRun).toHaveBeenCalledTimes(1);
        // Catalog reads consume the signed job and never ask the Run owner again.
        for (let index = 0; index < 3; index += 1) {
            await expect(fixture.catalog({ authority: runOpen.authority, resource })).resolves.toEqual({ ok: true });
        }
        expect(resolveRun).toHaveBeenCalledTimes(1);
        // A model request still reads the Run's live turn for per-turn accounting.
        await expect(fixture.admit({ authority: runOpen.authority, resource, requestId: 'single-read-request', generation: true,
            resolveExecutionRunCurrentness: resolveRun })).resolves.toMatchObject({ ok: true });
        expect(resolveRun).toHaveBeenCalledTimes(2);

        // Cross-person negative: the custodian withdraws the share from this member.
        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            input: { resourceId: resource.id, expectedRevision: resource.revision, allMembersAllowedRoutes: null, groupGrants: [],
                memberGrants: [] },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        const withdrawn = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        await expect(fixture.catalog({ authority: runOpen.authority, resource: withdrawn }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(fixture.admit({ authority: runOpen.authority, resource: withdrawn, requestId: 'after-withdrawal',
            resolveExecutionRunCurrentness: resolveRun })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(fixture.open({ resource: withdrawn, consumer: { kind: 'execution_run', executionRunId: 'single-read-run' },
            authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness: resolveRun }))
            .resolves.toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
    });

    it('opens a child Run after a non-revoking resource edit and refuses it after access is revoked', async () => {
        const fixture = await createBrokerFixture('child-run-policy-edit');
        const resource = await fixture.createResource('child-run-connection');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        await db.session.update({ where: { id: session.id }, data: { primaryTeamId: fixture.team.id } });
        const resolveRun: NonNullable<OpenInput['resolveExecutionRunCurrentness']> = async () => ({
            ok: true, parentSessionId: session.id, occurrenceId: 'child-occurrence',
            intent: 'agent', runtimeState: 'active_turn',
            teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' },
        });
        const openChild = async (revision: number) => await fixture.open({
            resource: { ...resource, revision },
            consumer: { kind: 'execution_run', executionRunId: 'child-run' },
            authentication: TEST_AUTHENTICATION,
            resolveExecutionRunCurrentness: resolveRun,
        });

        await expect(openChild(resource.revision)).resolves.toMatchObject({ ok: true });
        const edited = await inTx(tx => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            patch: { resourceId: resource.id, expectedRevision: resource.revision, sessionUsePolicy: 'team_context_required' },
        }));
        if (!edited.ok) throw new Error(edited.error);
        expect(edited.revision).toBe(resource.revision + 1);
        await expect(openChild(edited.revision)).resolves.toMatchObject({ ok: true });

        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            input: { resourceId: resource.id, expectedRevision: edited.revision, allMembersAllowedRoutes: null,
                groupGrants: [], memberGrants: [] },
        }))).resolves.toMatchObject({ ok: true });
        const revoked = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        await expect(openChild(revoked.revision)).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
    });

    it('admits a personal connection with positive partial presence and withdraws it when the exact hub capability disappears', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createMachine = async (id: string, endpointId: string, ingress: readonly number[]) => await db.machine.create({ data: {
            id: `${id}-${account.id}`, accountId: account.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId },
                providerBrokerIngress: { protocolVersions: [...ingress] } }, operationProtocolCapabilitiesRevision: 1,
        } });
        const worker = await createMachine('personal-worker', 'a'.repeat(64), [1]);
        const hub = await createMachine('personal-hub', 'b'.repeat(64), [1, 2]);
        const session = await db.session.create({ data: { id: `personal-session-${account.id}`, tag: account.id,
            accountId: account.id, metadata: '{}', active: true } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: worker.id, sessionId: session.id, data: '{}' } });
        const key = routeGrantKeyFixture(new Uint8Array(32).fill(41));
        const verifyAuthority = (authority: unknown) => verifyProviderBrokerRouteGrantSignatureV2({ authority, nowMs: 100,
            trustRoots: [{ keyId: 'personal-home', publicKey: Buffer.from(key.publicKey).toString('base64url'), expiresAt: null }] });
        const connectedPresence = { state: 'partial' as const, machineIds: new Set([worker.id, hub.id]) };
        const common = { homeId: 'personal-home', actorAccountId: account.id,
            readCurrentPresence: async () => ({ initiatorPresence: connectedPresence, targetPresence: connectedPresence }),
            resolveExecutionRunCurrentness: async () => ({ ok: false as const, reasonCode: 'execution_run_not_found' as const }) };
        const opened = await observeAdmission(() => openAccountConnectionProviderBroker({ ...common, nowMs: 100, grantId: 'personal-grant', tokenEpoch: 0,
            signingKey: { keyId: 'personal-home', secretKey: key.secretKey }, verifyRefreshAuthority: verifyAuthority,
            request: { v: 2, source: { kind: 'account_connection', connectionId: ProviderConnectionIdSchema.parse('personal-connection'),
                expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' },
                initiatorMachineId: worker.id, targetMachineId: hub.id, consumer: { kind: 'session', sessionId: session.id },
                application: FIXTURE_APPLICATION } }));
        expect(opened).toMatchObject({ ok: true, authority: { payload: { homeId: 'personal-home', accountId: account.id,
            source: { kind: 'account_connection', connectionId: 'personal-connection' }, target: { machineId: hub.id } } } });
        if (!opened.ok) throw new Error('personal open refused');
        expect(verifyAuthority(opened.authority)).toBe(true);
        await expect(observeAdmission(() => admitAccountConnectionProviderBroker({ ...common, verifyAuthority,
            request: { v: 2, authority: opened.authority } }), { account: 1, session: 1, transactions: 1 }, 'read')).resolves.toEqual({ ok: true });
        await expect(openAccountConnectionProviderBroker({ ...common, nowMs: 100, grantId: 'personal-grant-offline', tokenEpoch: 0,
            signingKey: { keyId: 'personal-home', secretKey: key.secretKey }, verifyRefreshAuthority: verifyAuthority,
            readCurrentPresence: async () => ({ initiatorPresence: connectedPresence,
                targetPresence: { state: 'partial', machineIds: new Set([worker.id]) } }),
            request: { v: 2, source: { kind: 'account_connection', connectionId: ProviderConnectionIdSchema.parse('personal-connection'),
                expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' },
                initiatorMachineId: worker.id, targetMachineId: hub.id, consumer: { kind: 'session', sessionId: session.id },
                application: FIXTURE_APPLICATION } })).resolves.toMatchObject({ ok: false });
        await db.machine.update({ where: { id: hub.id }, data: { operationProtocolCapabilities: {
            irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) }, providerBrokerIngress: { protocolVersions: [1] },
        }, operationProtocolCapabilitiesRevision: 2 } });
        await expect(openAccountConnectionProviderBroker({ ...common, nowMs: 100, grantId: 'personal-grant-v1', tokenEpoch: 0,
            signingKey: { keyId: 'personal-home', secretKey: key.secretKey }, verifyRefreshAuthority: verifyAuthority,
            request: { v: 2, source: { kind: 'account_connection', connectionId: ProviderConnectionIdSchema.parse('personal-connection'),
                expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' },
                initiatorMachineId: worker.id, targetMachineId: hub.id, consumer: { kind: 'session', sessionId: session.id },
                application: FIXTURE_APPLICATION } })).resolves.toEqual({ ok: false, reasonCode: 'update_required' });
    });

    it('admits a personal hub from a granted foreign worker and withdraws authority with Machine Use', async () => {
        const fixture = await createBrokerFixture('personal-foreign');
        await db.machine.update({ where: { id: fixture.worker.id }, data: {
            accountId: fixture.custodian.id, installationId: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        const grant = () => inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
            principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
        }));
        await expect(grant()).resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
        const session = await fixture.createSession();
        // The hub remains independently owned by the requester, even though
        // the execution Machine is supplied by another Account.
        const hub = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: fixture.requester.id, metadata: '{}', active: true,
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 2] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        await db.machine.update({ where: { id: fixture.broker.id }, data: { operationProtocolCapabilities: {
            providerBrokerIngress: { protocolVersions: [1, 2] },
            irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) },
        } } });
        const token = await auth.createToken(fixture.requester.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        const presenceRooms: string[] = [];
        let presenceFetches = 0;
        let revokeDuringPresence = false;
        let revokeBeforeAdmitReply = false;
        app.addHook('onSend', async (request, _reply, payload) => {
            if (request.routeOptions.url === PROVIDER_BROKER_ACCOUNT_ADMIT_HTTP_PATH_V2 && revokeBeforeAdmitReply) {
                revokeBeforeAdmitReply = false;
                await expect(inTx(tx => removeMachineAccessGrantInTx(tx, {
                    actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                    principal: { kind: 'account', accountId: fixture.requester.id },
                }))).resolves.toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
            }
            return payload;
        });
        const sockets = [
            { data: { clientType: 'machine-scoped', userId: fixture.custodian.id, machineId: fixture.worker.id } },
            { data: { clientType: 'machine-scoped', userId: fixture.requester.id, machineId: hub.id } },
        ];
        app.decorate('machineDaemonPresence', { in: (rooms: string | string[]) => ({ fetchSockets: async () => {
            presenceFetches += 1;
            const demanded = typeof rooms === 'string' ? [rooms] : rooms;
            presenceRooms.push(...demanded);
            if (revokeDuringPresence) {
                revokeDuringPresence = false;
                await inTx(tx => removeMachineAccessGrantInTx(tx, {
                    actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                    principal: { kind: 'account', accountId: fixture.requester.id },
                }));
            }
            return sockets.filter(socket => demanded.includes(getMachineSocketRoom(socket.data.userId, socket.data.machineId)));
        } }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        const request = { v: 2, initiatorMachineId: fixture.worker.id, targetMachineId: hub.id,
            consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
            source: { kind: 'account_connection', connectionId: 'personal-foreign-connection',
                expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' } };
        const open = (extra = {}) => app.inject({ method: 'POST', url: PROVIDER_BROKER_ACCOUNT_OPEN_HTTP_PATH_V2,
            headers: { authorization: `Bearer ${token}` }, payload: { ...request, ...extra } });
        try {
            await db.machine.update({ where: { id: hub.id }, data: { operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1, 2] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) },
            } } });
            const coinciding = await open();
            expect({ status: coinciding.statusCode, body: coinciding.json(), presenceFetches }).toEqual({
                status: 200, body: { ok: false, reasonCode: 'resource_unavailable' }, presenceFetches: 2,
            });
            presenceRooms.length = 0;
            presenceFetches = 0;
            await db.machine.update({ where: { id: hub.id }, data: { operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1, 2] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) },
            } } });
            const response = await observeAdmission(() => open());
            const opened = ProviderBrokerAccountOpenResponseV2Schema.parse(response.json());
            if (!opened.ok) throw new Error(`personal foreign open refused: ${opened.reasonCode}`);
            expect({ status: response.statusCode, body: response.json(), presenceRooms }).toMatchObject({
                status: 200, body: { ok: true }, presenceRooms: [
                    getMachineSocketRoom(fixture.custodian.id, fixture.worker.id),
                    getMachineSocketRoom(fixture.requester.id, hub.id),
                ],
            });
            expect(opened.authority.payload).toMatchObject({ accountId: fixture.requester.id,
                initiator: { accountId: fixture.requester.id, machineId: fixture.worker.id, endpointId: '1'.repeat(64) },
                target: { custodianAccountId: fixture.requester.id, machineId: hub.id, endpointId: '3'.repeat(64) } });
            expect(presenceFetches).toBe(2);
            const ownWorker = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId: fixture.requester.id, metadata: '{}',
                operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: '4'.repeat(64) } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: fixture.requester.id,
                machineId: ownWorker.id, sessionId: session.id, data: '{}' }))).resolves.toMatchObject({ ok: true });
            sockets.push({ data: { clientType: 'machine-scoped', userId: fixture.requester.id, machineId: ownWorker.id } });
            expect((await open({ initiatorMachineId: ownWorker.id })).json()).toMatchObject({ ok: true });
            // The original same-Account path needs one exact batched census;
            // supporting a foreign custodian must not split that read in two.
            expect(presenceFetches).toBe(3);
            const admit = async () => (await app.inject({ method: 'POST', url: PROVIDER_BROKER_ACCOUNT_ADMIT_HTTP_PATH_V2,
                headers: { authorization: `Bearer ${token}` }, payload: { v: 2, authority: opened.authority } })).json();
            expect((await open({ refreshAuthority: opened.authority })).json()).toMatchObject({ ok: true });
            expect(await admit()).toEqual({ ok: true });
            // The grant is withdrawn after Home settles admission and before
            // the already admitted request receives its response.
            revokeBeforeAdmitReply = true;
            expect(await admit()).toEqual({ ok: true });
            expect(revokeBeforeAdmitReply).toBe(false);
            const reads = presenceRooms.length;
            expect((await open()).json()).toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
            expect((await open({ refreshAuthority: opened.authority })).json()).toMatchObject({ ok: false });
            expect(await admit()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
            // Discovery prepares transport identities for open/refresh only.
            expect(presenceRooms).toHaveLength(reads + 4);
            await grant();
            // A grant is sufficient for the initiator only; it cannot turn a
            // foreign Machine into this Account's private catalog hub.
            const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
            try {
                expect((await open({ targetMachineId: fixture.broker.id })).json())
                    .toEqual({ ok: false, reasonCode: 'broker_unavailable' });
                expect(warn).toHaveBeenCalledWith({ module: 'provider-broker-admission', operation: 'account_open',
                    reasonCode: 'broker_unavailable', refusalReason: 'target_endpoint_unavailable' });
                vi.stubEnv('HAPPIER_FEATURE_PROVIDERS__ENABLED', '0');
                expect((await open()).json()).toEqual({ ok: false, reasonCode: 'resource_unavailable' });
                expect(warn).toHaveBeenCalledWith({ module: 'provider-broker-admission', operation: 'account_open',
                    reasonCode: 'resource_unavailable', refusalReason: 'providers_disabled' });
            } finally {
                vi.unstubAllEnvs();
                warn.mockRestore();
            }
            expect(presenceRooms).toHaveLength(reads + 4);
            revokeDuringPresence = true;
            expect((await open()).json()).toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        } finally {
            await app.close();
        }
    });

    it('continues a signed personal Run with only credential currentness after its one open admission', async () => {
        const fixture = await createBrokerFixture('personal-run-continuation');
        await db.machine.update({ where: { id: fixture.worker.id }, data: { accountId: fixture.custodian.id,
            installationId: crypto.randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: fixture.custodian.id,
            machineId: fixture.worker.id, principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view' })))
            .resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
        const hub = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: fixture.requester.id,
            metadata: '{}', active: true, operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 2] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) } }, operationProtocolCapabilitiesRevision: 1 } });
        let rpcCalls = 0;
        const resolveExecutionRunCurrentness = createExecutionRunBrokerCurrentnessResolver({
            app: { forwardRpcForUser: async ({ params: rawParams, userId }) => {
                const params = DaemonExecutionRunBrokerAuthorityRequestV1Schema.parse(rawParams);
                rpcCalls += 1;
                expect(userId).toBe(fixture.custodian.id);
                return { ok: true as const, result: { status: 'current', requestNonce: params.requestNonce,
                    serverIdentityId: params.serverIdentityId, requestingAccountId: params.requestingAccountId,
                    workerMachineId: params.workerMachineId, executionRunId: params.executionRunId,
                    occurrenceId: 'personal-run-occurrence', parentSessionId: null, intent: 'voice_agent',
                    runtimeState: 'active_turn', activeTurnId: 'personal-run-turn', teamCredentialProviderModel: null } };
            } },
            resolveServerIdentityId: async () => 'personal-run-home', createNonce: () => crypto.randomUUID(),
        });
        let presenceReads = 0;
        const common = { homeId: 'personal-run-home', actorAccountId: fixture.requester.id, resolveExecutionRunCurrentness,
            readCurrentPresence: async () => {
                presenceReads += 1;
                return { initiatorPresence: { state: 'partial' as const, machineIds: new Set([fixture.worker.id]) },
                    targetPresence: { state: 'partial' as const, machineIds: new Set([hub.id]) } };
            } };
        const signing = routeGrantKeyFixture(new Uint8Array(32).fill(49));
        const verifyAuthority = (authority: unknown) => verifyProviderBrokerRouteGrantSignatureV2({ authority, nowMs: 100,
            trustRoots: [{ keyId: common.homeId, publicKey: Buffer.from(signing.publicKey).toString('base64url'), expiresAt: null }] });
        const opened = await openAccountConnectionProviderBroker({ ...common, tokenEpoch: 0, nowMs: 100,
            grantId: crypto.randomUUID(), signingKey: { keyId: common.homeId, secretKey: signing.secretKey }, verifyRefreshAuthority: verifyAuthority,
            request: { v: 2, initiatorMachineId: fixture.worker.id, targetMachineId: hub.id,
                consumer: { kind: 'execution_run', executionRunId: 'personal-run' }, application: FIXTURE_APPLICATION,
                source: { kind: 'account_connection', connectionId: ProviderConnectionIdSchema.parse('personal-run'),
                    expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                    expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' } } });
        if (!opened.ok) throw new Error(opened.reasonCode);
        expect(rpcCalls).toBe(1);
        const admit = (overrides: Partial<Parameters<typeof admitAccountConnectionProviderBroker>[0]> = {}) =>
            admitAccountConnectionProviderBroker({ ...common, verifyAuthority, request: { v: 2, authority: opened.authority }, ...overrides });
        rpcCalls = 0;
        presenceReads = 0;
        for (const operation of [admit, admit]) {
            await expect(observeAdmission(() => operation(), { account: 1, session: 0, transactions: 1 }, 'read')).resolves.toEqual({ ok: true });
        }
        expect({ rpcCalls, presenceReads }).toEqual({ rpcCalls: 0, presenceReads: 0 });
        await expect(admit({ actorAccountId: fixture.custodian.id })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(admit({ homeId: 'other-home' })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(admit({ request: { v: 2, authority: { ...opened.authority,
            payload: { ...opened.authority.payload, consumer: { kind: 'execution_run', executionRunId: 'other-run' } } } } }))
            .resolves.toEqual({ ok: false, reasonCode: 'invalid_request' });
        await auth.signOutEverywhere(fixture.requester.id);
        await expect(admit()).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(rpcCalls).toBe(0);
    });

    it.each([
        // Signed Session and Run continuations use read-snapshot liveness only;
        // expiry refresh is the next fenced admission boundary.
        ['session', 'open'], ['session', 'refresh'],
        ['execution_run', 'open'], ['execution_run', 'refresh'],
    ] as const)('settles personal %s %s authority inside the transaction before grant withdrawal', async (consumerKind, operation) => {
        const fixture = await createBrokerFixture(`personal-transaction-${consumerKind}-${operation}`);
        await db.machine.update({ where: { id: fixture.worker.id }, data: {
            accountId: fixture.custodian.id, installationId: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
            principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
        }))).resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
        const session = consumerKind === 'session' ? await fixture.createSession() : null;
        const consumer = session ? { kind: 'session' as const, sessionId: session.id }
            : { kind: 'execution_run' as const, executionRunId: 'personal-transaction-run' };
        const hub = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: fixture.requester.id, metadata: '{}', active: true,
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 2] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const key = routeGrantKeyFixture(new Uint8Array(32).fill(47));
        const verifyAuthority = (authority: unknown) => verifyProviderBrokerRouteGrantSignatureV2({ authority, nowMs: 100,
            trustRoots: [{ keyId: 'personal-transaction-home', publicKey: Buffer.from(key.publicKey).toString('base64url'), expiresAt: null }] });
        let presenceReads = 0;
        const common = { homeId: 'personal-transaction-home', actorAccountId: fixture.requester.id,
            readCurrentPresence: async () => {
                presenceReads += 1;
                return { initiatorPresence: { state: 'partial' as const, machineIds: new Set([fixture.worker.id]) },
                    targetPresence: { state: 'partial' as const, machineIds: new Set([hub.id]) } };
            },
            resolveExecutionRunCurrentness: async () => ({ ok: true as const, parentSessionId: null, occurrenceId: 'personal-transaction-occurrence' }) };
        const request = { v: 2 as const, initiatorMachineId: fixture.worker.id, targetMachineId: hub.id, consumer,
            application: FIXTURE_APPLICATION, source: { kind: 'account_connection' as const,
                connectionId: ProviderConnectionIdSchema.parse('personal-transaction'),
                expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' } };
        const openInput = { ...common, request, tokenEpoch: 0, nowMs: 100, grantId: crypto.randomUUID(),
            signingKey: { keyId: 'personal-transaction-home', secretKey: key.secretKey }, verifyRefreshAuthority: verifyAuthority };
        const initial = operation === 'open' ? null : await openAccountConnectionProviderBroker(openInput);
        if (initial && !initial.ok) throw new Error(initial.reasonCode);
        presenceReads = 0;
        const originalTransaction = db.$transaction;
        let successfulAdmissions = 0;
        let committedAdmission: unknown;
        let withdrawnBeforeDelivery = false;
        // Schedule the genuine DB transport's completed response. Domain reads,
        // grant mutation and signing remain real; no internal owner is mocked.
        db.$transaction = new Proxy(originalTransaction, { async apply(target, receiver, args) {
            const result: unknown = await Reflect.apply(target, receiver, args);
            if (result && typeof result === 'object' && 'result' in result) {
                const admission = result.result;
                if (admission && typeof admission === 'object' && 'ok' in admission && admission.ok === true
                    && ++successfulAdmissions === 1) {
                    committedAdmission = admission;
                    db.$transaction = originalTransaction;
                    await expect(inTx(tx => removeMachineAccessGrantInTx(tx, {
                        actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                        principal: { kind: 'account', accountId: fixture.requester.id },
                    }))).resolves.toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
                    withdrawnBeforeDelivery = true;
                }
            }
            return result;
        } });
        try {
            const result = await openAccountConnectionProviderBroker({ ...openInput,
                request: { ...request, ...(initial?.ok ? { refreshAuthority: initial.authority } : {}) } });
            expect(withdrawnBeforeDelivery).toBe(true);
            expect(presenceReads).toBe(1);
            const signedAtCommit = ProviderBrokerAccountOpenResponseV2Schema.parse(committedAdmission);
            if (!signedAtCommit.ok) throw new Error(signedAtCommit.reasonCode);
            expect(verifyAuthority(signedAtCommit.authority)).toBe(true);
            expect(result).toEqual(signedAtCommit);
            expect(await openAccountConnectionProviderBroker(openInput)).toMatchObject({ ok: false });
            expect(presenceReads).toBe(2);
        } finally {
            db.$transaction = originalTransaction;
        }
    });

    it('requires exact Machine access for each new request on a signed personal Session', async () => {
        const fixture = await createBrokerFixture('personal-session-continuation');
        await db.machine.update({ where: { id: fixture.worker.id }, data: { accountId: fixture.custodian.id,
            installationId: crypto.randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: fixture.custodian.id,
            machineId: fixture.worker.id, principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view' })))
            .resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
        const session = await fixture.createSession();
        const hub = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: fixture.requester.id,
            metadata: '{}', active: true, operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 2] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) } }, operationProtocolCapabilitiesRevision: 1 } });
        let presenceReads = 0;
        const common = { homeId: 'personal-session-home', actorAccountId: fixture.requester.id,
            resolveExecutionRunCurrentness: async () => ({ ok: false as const, reasonCode: 'execution_run_not_found' as const }),
            readCurrentPresence: async () => {
                presenceReads += 1;
                return { initiatorPresence: { state: 'partial' as const, machineIds: new Set([fixture.worker.id]) },
                    targetPresence: { state: 'partial' as const, machineIds: new Set([hub.id]) } };
            } };
        const signing = routeGrantKeyFixture(new Uint8Array(32).fill(51));
        const verifyAuthority = (authority: unknown) => verifyProviderBrokerRouteGrantSignatureV2({ authority, nowMs: 100,
            trustRoots: [{ keyId: common.homeId, publicKey: Buffer.from(signing.publicKey).toString('base64url'), expiresAt: null }] });
        const opened = await openAccountConnectionProviderBroker({ ...common, tokenEpoch: 0, nowMs: 100,
            grantId: crypto.randomUUID(), signingKey: { keyId: common.homeId, secretKey: signing.secretKey }, verifyRefreshAuthority: verifyAuthority,
            request: { v: 2, initiatorMachineId: fixture.worker.id, targetMachineId: hub.id,
                consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
                source: { kind: 'account_connection', connectionId: ProviderConnectionIdSchema.parse('personal-session'),
                    expectedConnectionSecurityFingerprint: 'connection-security:v1:test',
                    expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:test' } } });
        if (!opened.ok) throw new Error(opened.reasonCode);
        const admit = (overrides: Partial<Parameters<typeof admitAccountConnectionProviderBroker>[0]> = {}) =>
            admitAccountConnectionProviderBroker({ ...common, verifyAuthority, request: { v: 2, authority: opened.authority }, ...overrides });
        presenceReads = 0;
        let machineReads = 0;
        const stopMachineProbe = observeSqliteRequests({ before: request => {
            if (request.model === 'Machine') machineReads += 1;
        } });
        try {
            for (const operation of [admit, admit]) {
                await expect(observeAdmission(() => operation(), { account: 1, session: 1, transactions: 1 }, 'read')).resolves.toEqual({ ok: true });
            }
            expect({ presenceReads, machineReads }).toEqual({ presenceReads: 0, machineReads: 0 });
        } finally {
            stopMachineProbe();
        }
        await expect(admit({ actorAccountId: fixture.custodian.id })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(admit({ homeId: 'other-home' })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.session.update({ where: { id: session.id }, data: { active: false, publisherGenerationLastActiveAt: null } });
        await expect(admit()).resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
        await db.session.update({ where: { id: session.id }, data: { active: true } });
        await expect(inTx(tx => removeMachineAccessGrantInTx(tx, {
            actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
            principal: { kind: 'account', accountId: fixture.requester.id },
        }))).resolves.toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
        await expect(admit()).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await auth.signOutEverywhere(fixture.requester.id);
        await expect(admit()).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(presenceReads).toBe(0);
    });

    it('uses the native direct TCP tunnel admission window for new broker streams', () => {
        expect(PROVIDER_BROKER_ROUTE_GRANT_TTL_MS)
            .toBe(DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel);
    });

    it('projects current target direct and relay hints with the signed endpoint identity', async () => {
        const fixture = await createBrokerFixture('target-descriptor');
        const resource = await fixture.createResource('connection-target-descriptor');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const endpoint = {
            endpointId: '2'.repeat(64),
            directAddresses: ['10.0.0.2:7777'],
            relayUrls: ['https://target-relay.example.test/'],
        };
        await db.machine.update({ where: { id: fixture.broker.id }, data: {
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], ...endpoint },
            },
            operationProtocolCapabilitiesRevision: 7,
        } });
        const result = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        expect(result).toMatchObject({
            ok: true,
            authority: { payload: { target: { endpointId: endpoint.endpointId } } },
            target: { endpointId: endpoint.endpointId, endpointRevision: 7, endpoint },
        });
    });

    it('refuses a custodian opening its own Team source without a signing error or daemon work', async () => {
        const fixture = await createBrokerFixture('self-broker', { custodianOnWorker: true });
        const resource = await fixture.createResource('connection-self-broker');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const token = await auth.createToken(fixture.requester.id, undefined, { signIn: { none: "readiness" },
            kind: 'terminal', authority: 'account_automation',
        });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        let projectionRequests = 0;
        // Daemon RPC and socket presence are transport boundaries; the real
        // HTTP authentication, persisted selection and broker admission run.
        app.decorate('forwardRpcForUser', async () => {
            projectionRequests += 1;
            return { ok: true, result: fixtureProviderProjection('connection-self-broker') };
        });
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => [
            { data: { clientType: 'machine-scoped', userId: fixture.requester.id, machineId: fixture.worker.id } },
        ] }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        try {
            const response = await app.inject({
                method: 'POST', url: '/v1/teams/credential-resources/broker/open',
                headers: { authorization: `Bearer ${token}` }, payload: {
                    v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
                    modelId: 'model-1', sourceRevision: 'source-revision-1', initiatorMachineId: fixture.worker.id,
                    consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
                },
            });
            expect({ status: response.statusCode, body: response.json(), projectionRequests }).toEqual({
                status: 200, body: { ok: false, reasonCode: 'resource_unavailable' }, projectionRequests: 0,
            });
        } finally {
            await app.close();
        }
    });

    it('admits a view-granted foreign initiator once and enforces Machine grant revocation on fresh opens', async () => {
        const fixture = await createBrokerFixture('foreign-initiator');
        const resource = await fixture.createResource('connection-foreign-initiator');
        const session = await fixture.createSession();
        await db.machine.update({ where: { id: fixture.worker.id }, data: {
            accountId: fixture.custodian.id,
            installationId: `installation-${fixture.worker.id}`,
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
            principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
        }))).resolves.toMatchObject({ kind: 'saved', readiness: 'ready', grant: { level: 'view' } });
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const token = await auth.createToken(fixture.requester.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        let projectionReads = 0;
        let revokeDuringProjection = false;
        app.decorate('forwardRpcForUser', async () => {
            projectionReads += 1;
            if (revokeDuringProjection) await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                principal: { kind: 'account', accountId: fixture.requester.id },
            }));
            return { ok: true, result: fixtureProviderProjection('connection-foreign-initiator') };
        });
        const presenceRooms: string[] = [];
        const sockets = [fixture.worker, fixture.broker, ...Array.from({ length: 1_000 }, (_, index) => ({
            id: `unrelated-${index}`,
        }))].map(machine => ({ data: {
            clientType: 'machine-scoped', userId: fixture.custodian.id, machineId: machine.id,
        } }));
        app.decorate('machineDaemonPresence', { in: (rooms: string | string[]) => ({ fetchSockets: async () => {
            const demanded = typeof rooms === 'string' ? [rooms] : rooms;
            presenceRooms.push(...demanded);
            return sockets.filter(socket => demanded.includes(getMachineSocketRoom(socket.data.userId, socket.data.machineId)));
        } }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        const payload = {
            v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
            modelId: 'model-1', sourceRevision: 'source-revision-1', initiatorMachineId: fixture.worker.id,
            consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
        };
        const open = (refreshAuthority?: SignedProviderBrokerModelRouteGrantV1) => app.inject({
            method: 'POST', url: '/v1/teams/credential-resources/broker/open',
            headers: { authorization: `Bearer ${token}` }, payload: { ...payload, ...(refreshAuthority ? { refreshAuthority } : {}) },
        });
        try {
            const response = await open();
            expect({ status: response.statusCode, body: response.json(), presenceRooms }).toMatchObject({
                // Presence is read once, for the one placement decision.
                status: 200, body: { ok: true }, presenceRooms: [
                    getMachineSocketRoom(fixture.custodian.id, fixture.worker.id),
                    getMachineSocketRoom(fixture.custodian.id, fixture.broker.id),
                ],
            });
            const opened = response.json<Extract<import('@happier-dev/protocol').ProviderBrokerOpenResponseV1, { ok: true }>>();
            expect(opened.authority.payload).toMatchObject({
                initiator: { accountId: fixture.requester.id, machineId: fixture.worker.id, endpointId: '1'.repeat(64) },
                target: { custodianAccountId: fixture.custodian.id, machineId: fixture.broker.id, endpointId: '2'.repeat(64) },
            });
            expect(await fixture.catalog({ resource, authority: opened.authority })).toEqual({ ok: true });
            expect(await fixture.admit({ resource, authority: opened.authority, requestId: 'granted' })).toMatchObject({ ok: true });
            expect((await open(opened.authority)).json()).toMatchObject({ ok: true });
            await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                principal: { kind: 'account', accountId: fixture.requester.id },
            }));
            // Fresh opens re-admit Machine access. The existing job's catalog
            // read and transport renewal consume the original admission.
            expect(await fixture.catalog({ resource, authority: opened.authority })).toEqual({ ok: true });
            const readsBeforeRefusal = { projectionReads, presenceReads: presenceRooms.length };
            expect((await open()).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
            expect({ projectionReads, presenceReads: presenceRooms.length }).toEqual(readsBeforeRefusal);
            expect((await open(opened.authority)).json()).toMatchObject({ ok: true });
            expect({ projectionReads, presenceReads: presenceRooms.length }).toEqual(readsBeforeRefusal);
            await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
            }));
            revokeDuringProjection = true;
            expect((await open()).json()).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        } finally {
            await app.close();
        }
    });

    it.each(['machine', 'endpoint', 'missing-endpoint', 'missing-protocol'] as const)('chooses a usable Machine Pool peer (%s)', async topology => {
        const fixture = await createBrokerFixture(`pool-peer-${topology}`);
        const capabilities = {
            providerBrokerIngress: { protocolVersions: [1] },
            irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) },
        };
        const coinciding = topology === 'machine'
            ? await db.machine.update({ where: { id: fixture.worker.id }, data: {
                accountId: fixture.custodian.id, installationId: crypto.randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilities: capabilities,
            } })
            : await db.machine.create({ data: {
                id: `pool-primary-${fixture.custodian.id}`, accountId: fixture.custodian.id,
                metadata: '{}', kind: 'persistent', operationProtocolCapabilities: topology === 'missing-endpoint'
                    ? { providerBrokerIngress: capabilities.providerBrokerIngress }
                    : topology === 'missing-protocol'
                        ? { irohMachineEndpoint: { ...capabilities.irohMachineEndpoint, endpointId: '3'.repeat(64) } }
                        : capabilities,
                operationProtocolCapabilitiesRevision: 1,
            } });
        if (topology === 'machine') {
            await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
                principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
            }))).resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
        }
        const members = [
            { machineId: coinciding.id, priorityTier: 0, enabled: true },
            { machineId: fixture.broker.id, priorityTier: topology.startsWith('missing-') ? 1 : 0, enabled: true },
        ];
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: fixture.custodian.id, name: 'Distinct peers',
            members: { create: members },
        } });
        const resource = await fixture.createResource(`connection-pool-peer-${topology}`);
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerMachineId: null, brokerPoolId: pool.id } });
        // Use a consumer for which ordinary Pool ranking prefers the first peer.
        let sequence = 0;
        let sessionId: string;
        do {
            sessionId = `pool-peer-${topology}-${fixture.requester.id}-${sequence++}`;
        } while (selectMachinePoolCandidate({ purpose: 'session', members,
            availableMachineIds: new Set(members.map(member => member.machineId)),
            requestKey: [resource.id, 'session', sessionId].join('\u0000'),
        })?.machineId !== coinciding.id);
        const session = await db.session.create({ data: {
            id: sessionId, tag: sessionId, accountId: fixture.requester.id, metadata: '{}', active: true,
        } });
        await db.accessKey.create({ data: {
            accountId: fixture.requester.id, machineId: fixture.worker.id, sessionId: session.id, data: '{}',
        } });
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const eligibilityDemand: string[][] = [];
        const projectionDemand: string[] = [];
        const signingKey = routeGrantKeyFixture(new Uint8Array(32).fill(41));
        const opened = await openTeamCredentialProviderBroker({
            actorAccountId: fixture.requester.id, authentication: TEST_AUTHENTICATION,
            request: {
                v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
                modelId: 'model-1', sourceRevision: 'source-revision-1', initiatorMachineId: fixture.worker.id,
                consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
            },
            initiatorPresence: { state: 'partial', machineIds: new Set([fixture.worker.id]) },
            brokerPresence: { state: 'partial', machineIds: new Set(members.map(member => member.machineId)) },
            nowMs: 1, grantId: crypto.randomUUID(),
            signingKey: { keyId: 'fixture-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async ({ machineIds }) => {
                eligibilityDemand.push([...machineIds]);
                return { eligibleMachineIds: new Set(machineIds), reasons: new Map() };
            },
            readProviderProjection: async ({ brokerMachineId }) => {
                projectionDemand.push(brokerMachineId);
                return fixtureProviderProjection(`connection-pool-peer-${topology}`);
            },
        });
        const selectedMachineId = topology === 'machine' ? coinciding.id : fixture.broker.id;
        expect(opened).toMatchObject({ ok: true, target: { brokerMachineId: selectedMachineId } });
        expect(eligibilityDemand.map(machineIds => new Set(machineIds))).toEqual([
            new Set(topology === 'machine' ? members.map(member => member.machineId) : [fixture.broker.id]),
        ]);
        expect(projectionDemand).toEqual([selectedMachineId]);
    });

    it.each(['machine', 'pool', 'endpoint'] as const)('admits same-Machine Team broker placement and refuses another Machine with its endpoint (%s)', async topology => {
        const fixture = await createBrokerFixture(`coinciding-${topology}`);
        const session = await fixture.createSession();
        await db.machine.update({ where: { id: fixture.worker.id }, data: {
            accountId: fixture.custodian.id, installationId: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) } },
        } });
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
            principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
        }))).resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
        const resource = await fixture.createResource(`connection-coinciding-${topology}`);
        if (topology === 'pool') {
            const pool = await db.machinePool.create({ data: { id: crypto.randomUUID(), accountId: fixture.custodian.id, name: 'Coinciding broker',
                members: { create: { machineId: fixture.worker.id, priorityTier: 0, enabled: true } } } });
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerMachineId: null, brokerPoolId: pool.id } });
        } else if (topology === 'machine') {
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerMachineId: fixture.worker.id } });
        } else {
            await db.machine.update({ where: { id: fixture.broker.id }, data: { operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) },
            } } });
        }
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const token = await auth.createToken(fixture.requester.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        let projectionReads = 0;
        app.decorate('forwardRpcForUser', async ({ method }: { method: string }) => {
            if (method.endsWith(`:${RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY}`)) {
                return { ok: true, result: { status: 'eligible' } };
            }
            projectionReads += 1;
            return { ok: true, result: fixtureProviderProjection(`connection-coinciding-${topology}`) };
        });
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => [fixture.worker, fixture.broker]
            .map(machine => ({ data: { clientType: 'machine-scoped', userId: fixture.custodian.id, machineId: machine.id } })) }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/teams/credential-resources/broker/open',
                headers: { authorization: `Bearer ${token}` }, payload: {
                    v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
                    modelId: 'model-1', sourceRevision: 'source-revision-1', initiatorMachineId: fixture.worker.id,
                    consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
                } });
            expect(response.statusCode).toBe(200);
            if (topology === 'endpoint') {
                expect({ body: response.json(), projectionReads }).toEqual({
                    body: { ok: false, reasonCode: 'resource_unavailable', failureCause: {
                        phase: 'providers.team_credential.broker_admission',
                        errorClass: 'Error', errorCode: 'broker_machine_mismatch', httpStatus: null,
                    } }, projectionReads: 0,
                });
            } else {
                const opened = response.json();
                expect(opened).toMatchObject({ ok: true, target: { brokerMachineId: fixture.worker.id }, authority: { payload: {
                    initiator: { machineId: fixture.worker.id, endpointId: '1'.repeat(64) },
                    target: { machineId: fixture.worker.id, endpointId: '1'.repeat(64) },
                } } });
                expect(projectionReads).toBe(1);
                await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'same-machine-before-revocation' }))
                    .resolves.toMatchObject({ ok: true, brokerMachineId: fixture.worker.id });
                await fixture.suspendRequester();
                await expect(fixture.catalog({ authority: opened.authority, resource }))
                    .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            }
        } finally {
            await app.close();
        }
    });

    it('admits a different Account on the broker host through its distinct Machine endpoint and rechecks revocation', async () => {
        const fixture = await createBrokerFixture('cohosted-recipient');
        const resource = await fixture.createResource('connection-cohosted-recipient');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        // Co-hosted daemons retain their own Account-scoped Machine and Iroh
        // identities. A shared host address must not become an auth decision.
        for (const [machine, port] of [[fixture.worker, 17117], [fixture.broker, 17118]] as const) {
            await db.machine.update({ where: { id: machine.id }, data: {
                operationProtocolCapabilities: {
                    providerBrokerIngress: { protocolVersions: [1] },
                    irohMachineEndpoint: {
                        protocolVersions: [1],
                        endpointId: machine.id === fixture.worker.id ? '1'.repeat(64) : '2'.repeat(64),
                        directAddresses: [`127.0.0.1:${port}`],
                    },
                },
                operationProtocolCapabilitiesRevision: 2,
            } });
        }
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected co-hosted recipient admission: ${opened.reasonCode}`);
        expect(opened.authority.payload).toMatchObject({
            initiator: { accountId: fixture.requester.id, machineId: fixture.worker.id, endpointId: '1'.repeat(64) },
            target: { custodianAccountId: fixture.custodian.id, machineId: fixture.broker.id, endpointId: '2'.repeat(64) },
        });
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'before-revocation' }))
            .resolves.toMatchObject({ ok: true, brokerMachineId: fixture.broker.id });
        await fixture.suspendRequester();
        await expect(fixture.catalog({ authority: opened.authority, resource }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
    });

    it.each([
        { condition: 'an exact, current Chat-only model', refusal: null },
        { condition: 'an unreadable persisted request policy', refusal: 'resource_corrupt' },
        { condition: 'a conflicting Iroh endpoint identity', refusal: 'broker_machine_mismatch' },
        { condition: 'an unavailable custodian catalog transport', refusal: 'provider_catalog_unavailable' },
        { condition: 'a stale Chat model projection', refusal: 'projection_not_current' },
        { condition: 'a connection its owner changed after sharing it', refusal: 'shared_connection_changed' },
    ] as const)('opens or explains a single-model Grok share with $condition', async ({ refusal }) => {
        const application = {
            agentTargetKey: 'agent:happier.agent.grok/grok',
            implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
            endpointTemplateId: 'openai-chat',
            protocol: 'openai-chat',
        } as const;
        const modelId = 'muse-spark-1.3-contributor';
        const connectionId = 'connection-grok-chat';
        const fixture = await createBrokerFixture('grok-chat', { application });
        const saved = await fixture.createResource(connectionId);
        const resource = await db.teamCredentialResource.update({ where: { id: saved.id }, data: {
            sessionUsePolicy: 'team_context_required',
            requestPolicyJson: JSON.stringify({ allowedModelIds: [modelId], allowedProtocolKinds: null, reasoningEffort: null }),
        } });
        await expect(inTx(tx => resolveTeamCredentialEntitlementInTx(tx, {
            resourceId: resource.id, accountId: fixture.requester.id,
        }))).resolves.toMatchObject({ ok: true, mayBroker: true, mayReceiveDirect: false });
        const session = await fixture.createSession();
        await db.session.update({ where: { id: session.id }, data: { primaryTeamId: fixture.team.id } });
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);

        if (refusal === 'resource_corrupt') {
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { requestPolicyJson: '{}' } });
        }
        if (refusal === 'broker_machine_mismatch') {
            await db.machine.update({ where: { id: fixture.broker.id }, data: {
                operationProtocolCapabilities: {
                    providerBrokerIngress: { protocolVersions: [1] },
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) },
                },
                operationProtocolCapabilitiesRevision: 2,
            } });
        }
        const projection = fixtureProviderProjection(connectionId, [modelId], application);
        if (refusal === 'projection_not_current') projection.groups[0]!.sourceRevision = 'source-revision-2';
        const result = await fixture.open({
            resource, modelId, sessionId: session.id, authentication: TEST_AUTHENTICATION,
            readProviderProjection: async ({ custodianAccountId, teamId, resourceId }) => {
                expect(custodianAccountId).toBe(fixture.custodian.id);
                expect({ teamId, resourceId }).toEqual({ teamId: fixture.team.id, resourceId: resource.id });
                if (refusal === 'provider_catalog_unavailable') throw new Error('RPC transport unavailable');
                if (refusal === 'shared_connection_changed') return { status: 'error', error: { v: 1, code: 'provider_connection_changed', retryable: true, action: 'review_connection' } };
                return projection;
            },
        });
        if (refusal === 'shared_connection_changed') {
            expect(result).toEqual({ ok: false, reasonCode: refusal });
        } else if (refusal) {
            expect(result).toMatchObject({ ok: false, reasonCode: 'resource_unavailable', failureCause: {
                phase: 'providers.team_credential.broker_admission', errorCode: refusal,
            } });
        } else {
            expect(result).toMatchObject({ ok: true, authority: { payload: {
                application, initiator: { accountId: fixture.requester.id }, target: { custodianAccountId: fixture.custodian.id },
            } } });
        }
    });

    it.each(['account', 'terminal'] as const)('ends broker authority when its exact %s credential is revoked', async kind => {
        const fixture = await createBrokerFixture(`credential-${kind}`);
        const resource = await fixture.createResource(`connection-credential-${kind}`);
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const token = await auth.createToken(fixture.requester.id, undefined, { signIn: { none: "readiness" },
            kind, authority: kind === 'account' ? 'present_user' : 'account_automation',
        });
        const custodianToken = await auth.createToken(fixture.custodian.id, undefined, { signIn: { none: "readiness" },
            kind: 'terminal', authority: 'account_automation',
        });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        // Only daemon RPC and socket transport are substituted; authentication,
        // route admission, signing and request currentness remain real.
        app.decorate('forwardRpcForUser', async () => ({ ok: true, result: fixtureProviderProjection(`connection-credential-${kind}`) }));
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => [
            { data: { clientType: 'machine-scoped', userId: fixture.requester.id, machineId: fixture.worker.id } },
            { data: { clientType: 'machine-scoped', userId: fixture.custodian.id, machineId: fixture.broker.id } },
        ] }) });
        registerTeamCredentialProviderBrokerRoutes(app);
        try {
            const openRequest = {
                v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
                modelId: 'model-1', sourceRevision: 'source-revision-1', initiatorMachineId: fixture.worker.id,
                consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
            } as const;
            const open = (actorToken: string, payload: typeof openRequest & { refreshAuthority?: SignedProviderBrokerModelRouteGrantV1 }) =>
                app.inject({ method: 'POST', url: '/v1/teams/credential-resources/broker/open',
                    headers: { authorization: `Bearer ${actorToken}` }, payload });
            const response = await open(token, openRequest);
            expect(response.statusCode).toBe(200);
            const opened = response.json<Awaited<ReturnType<typeof fixture.open>>>();
            if (!opened.ok) throw new Error(`expected credential-bound open: ${opened.reasonCode}`);
            await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: fixture.custodian.id,
                input: { resourceId: resource.id, expectedRevision: resource.revision,
                    allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [] },
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            }))).resolves.toMatchObject({ ok: true });
            const current = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
            expect(current.revision).toBeGreaterThan(resource.revision);
            const refreshRequest = { ...openRequest, refreshAuthority: opened.authority };
            const wrongRequester = await open(custodianToken, refreshRequest);
            expect(wrongRequester.json()).toEqual({ ok: false, reasonCode: 'invalid_request' });
            const refreshedResponse = await open(token, refreshRequest);
            expect(refreshedResponse.statusCode).toBe(200);
            const refreshed = refreshedResponse.json<Awaited<ReturnType<typeof fixture.open>>>();
            if (!refreshed.ok) throw new Error(`expected refreshed credential-bound open: ${refreshed.reasonCode}`);
            expect(refreshed.authority.payload).toMatchObject({ initiator: { accountId: fixture.requester.id },
                target: { custodianAccountId: fixture.custodian.id }, consumer: openRequest.consumer });
            expect(refreshed.authority.payload.brokerPlacementFingerprint).not.toBe(opened.authority.payload.brokerPlacementFingerprint);
            const admit = async (requestId: string) => {
                const result = await app.inject({
                    method: 'POST', url: '/v1/teams/credential-resources/broker/admit',
                    headers: { authorization: `Bearer ${custodianToken}` }, payload: {
                        v: 1, authority: refreshed.authority, expectedResourceRevision: current.revision,
                        sourceMemberKey: providerSourceMemberKey(`connection-credential-${kind}`, 'apiKey'),
                        requestId, requestFacts: {
                            generation: false, routeKind: 'openai_responses', modelId: 'model-1', reasoningEffort: null,
                        },
                    },
                });
                expect(result.statusCode).toBe(200);
                return result.json();
            };
            await expect(admit('before-revoke'))
                .resolves.toMatchObject({ ok: true });
            await auth.signOutEverywhere(fixture.requester.id);
            const usageBefore = await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } });
            expect(usageBefore).toBe(1);
            await expect(admit('after-revoke'))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(fixture.catalog({ authority: refreshed.authority, resource: current }))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(usageBefore);
        } finally {
            await app.close();
        }
    });

    it.each(['machine-to-pool', 'pool-to-pool', 'pool-to-machine'] as const)(
        'ends established Session and Run authority on resource relocation %s, not on presentation or Pool-member edits',
        async (relocation) => {
            const fixture = await createBrokerFixture(relocation);
            const pools = await Promise.all(['original', 'replacement'].map(name => db.machinePool.create({ data: {
                id: crypto.randomUUID(), accountId: fixture.custodian.id, name,
                members: { create: { machineId: fixture.broker.id, priorityTier: 0, enabled: true } },
            } })));
            let resource = await fixture.createResource(`connection-${relocation}`);
            if (relocation !== 'machine-to-pool') {
                resource = await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
                    brokerMachineId: null, brokerPoolId: pools[0].id,
                } });
            }
            const session = await fixture.createSession();
            await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
            const resolveRun: NonNullable<OpenInput['resolveExecutionRunCurrentness']> = async () => ({
                ok: true, parentSessionId: session.id, occurrenceId: 'placement-run-occurrence',
                intent: 'agent', runtimeState: 'active_turn',
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' },
            });
            const sessionOpen = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
            const runOpen = await fixture.open({ resource, consumer: { kind: 'execution_run', executionRunId: 'placement-run' },
                authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness: resolveRun });
            if (!sessionOpen.ok || !runOpen.ok) throw new Error('expected initial broker opens');

            // Presentation and Pool membership do not change the admitted job.
            // A resource revision change below does end that job.
            resource = await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
                displayName: 'Updated policy presentation',
            } });
            await db.machinePoolMember.deleteMany({ where: { poolId: pools[0].id } });
            await expect(fixture.admit({ authority: sessionOpen.authority, resource, requestId: 'same-placement' }))
                .resolves.toMatchObject({ ok: true });
            await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION,
                refreshAuthority: sessionOpen.authority })).resolves.toMatchObject({ ok: true });
            await expect(fixture.admit({ authority: runOpen.authority, resource, requestId: 'same-placement-run',
                resolveExecutionRunCurrentness: resolveRun })).resolves.toMatchObject({ ok: true });
            await expect(fixture.catalog({ authority: runOpen.authority, resource }))
                .resolves.toMatchObject({ ok: true });
            await expect(fixture.open({ resource, consumer: runOpen.authority.payload.consumer,
                authentication: TEST_AUTHENTICATION, refreshAuthority: runOpen.authority,
                resolveExecutionRunCurrentness: resolveRun })).resolves.toMatchObject({ ok: true });

            resource = await db.teamCredentialResource.update({ where: { id: resource.id }, data: {
                brokerMachineId: relocation === 'pool-to-machine' ? fixture.broker.id : null,
                brokerPoolId: relocation === 'pool-to-machine' ? null : pools[1].id,
                revision: { increment: 1 },
            } });
            const usageBefore = await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } });
            await expect(fixture.admit({ authority: sessionOpen.authority, resource, requestId: 'relocated-session' }))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(fixture.admit({ authority: runOpen.authority, resource, requestId: 'relocated-run',
                resolveExecutionRunCurrentness: resolveRun })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(fixture.catalog({ authority: sessionOpen.authority, resource }))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(fixture.catalog({ authority: runOpen.authority, resource }))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(usageBefore);
            // The relocated job is over; its next refresh is decided by the open
            // admission at the current placement, never renewed in place.
            const relocatedSession = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION,
                refreshAuthority: sessionOpen.authority });
            expect(relocatedSession).toMatchObject({ ok: true });
            expect(relocatedSession.ok && relocatedSession.authority.payload.brokerPlacementFingerprint)
                .not.toBe(sessionOpen.authority.payload.brokerPlacementFingerprint);
            const relocatedRun = await fixture.open({ resource, consumer: runOpen.authority.payload.consumer,
                authentication: TEST_AUTHENTICATION, refreshAuthority: runOpen.authority,
                resolveExecutionRunCurrentness: resolveRun });
            expect(relocatedRun).toMatchObject({ ok: true });
            expect(relocatedRun.ok && relocatedRun.authority.payload.brokerPlacementFingerprint)
                .not.toBe(runOpen.authority.payload.brokerPlacementFingerprint);
            await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
                .resolves.toMatchObject({ ok: true });
        },
    );

    it('connects current Session, resource, source and exact Machines to one pre-forward usage admission', async () => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Broker admission' } });
        const requesterMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: requester.id, role: 'member' },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const workerEndpointId = 'a'.repeat(64);
        const brokerEndpointId = 'b'.repeat(64);
        const worker = await db.machine.create({ data: {
            id: `worker-${requester.id}`, accountId: requester.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: workerEndpointId } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const broker = await db.machine.create({ data: {
            id: `broker-${custodian.id}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: brokerEndpointId },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: 'Shared provider',
            enabled: true,
            revision: 1,
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: 'provider_connection',
                connectionId: 'connection-1',
                connectionSecurityFingerprint: 'connection-security:v1:1',
                credentialSlotId: 'apiKey',
            }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } });
        const session = await db.session.create({ data: {
            id: `session-${requester.id}`,
            tag: `broker-${requester.id}`,
            accountId: requester.id,
            metadata: '{}',
            active: true,
            latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress',
        } });
        await db.accessKey.create({ data: {
            accountId: requester.id,
            machineId: worker.id,
            sessionId: session.id,
            data: '{}',
        } });
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [{
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId: team.id,
            }],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        await expect(applySessionTurnMutation({
            actorUserId: requester.id,
            authentication: TEST_AUTHENTICATION,
            mutation: {
                v: 1,
                sessionId: session.id,
                mutationId: 'begin-turn-1',
                turnId: 'turn-1',
                action: 'begin',
                observedAt: 1,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });

        const canonicalApplication = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
            endpointTemplateId: 'openai-responses',
            protocol: 'openai-responses',
        } as const;
        const projection = (stale = false) => ({
            status: 'success',
            agentTargetKey: canonicalApplication.agentTargetKey,
            groups: [{
                connectionId: 'connection-1', providerName: 'CLIProxyAPI', connectionName: 'Work',
                connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
                sourceAuthority: {
                    provider: { identity: canonicalApplication.implementationIdentity, definitionRevision: 1 },
                    connectionSecurityFingerprint: 'connection-security:v1:1',
                },
                sourceRevision: 'source-revision-1', modelLoadAction: 'available', modelLoadPreflightPolicy: null,
                authorization: { authorized: true }, manualModelPolicy: 'allowed',
                supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
                rows: [{
                    ref: { agentTargetKey: canonicalApplication.agentTargetKey, providerConnectionId: 'connection-1', modelId: 'model-1' },
                    descriptor: { id: 'model-1', name: 'Model 1' }, application: canonicalApplication,
                    sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                    compatibility: {
                        result: { status: 'verified', selectedProtocol: canonicalApplication.protocol, evidence: { sourceUrls: ['https://example.com/provider'], verifiedAt: '2026-09-10' } },
                        compatibilityFingerprint: 'compatibility:v1:current', confirmed: false,
                    },
                    endpointHealth: 'not_checked', catalog: { stale }, loadState: 'unknown', visibility: 'visible',
                }],
            }],
        });
        expect(() => DaemonProviderModelProjectionResponseV1Schema.parse(projection())).not.toThrow();
        const openRequest = {
            v: 1 as const,
            resourceId: resource.id,
            expectedResourceRevision: resource.revision,
            modelId: 'model-1',
            sourceRevision: 'source-revision-1',
            initiatorMachineId: worker.id,
            consumer: { kind: 'session' as const, sessionId: session.id },
            application: canonicalApplication,
        };
        const tryOpen = (
            request: ProviderBrokerOpenRequestV1,
            response: unknown,
            resolveExecutionRunCurrentness?: OpenInput['resolveExecutionRunCurrentness'],
        ) => openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            // Deliberately invalid: any path that reaches signing fails the test.
            signingKey: { keyId: 'must-not-sign', secretKey: new Uint8Array() },
            readProviderProjection: async () => response,
            ...(resolveExecutionRunCurrentness ? { resolveExecutionRunCurrentness } : {}),
        });
        const connectedServiceSlot = {
            kind: 'connected_service_purpose' as const,
            purpose: {
                consumer: { pluginId: 'example.plugin', localId: 'consumer' },
                purpose: 'search',
            },
        };
        // The Session selects this resource for a connected-service purpose
        // slot instead of its model slot, through the canonical writer.
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [
                { v: 1, slot: { kind: 'provider_model' }, resourceId: null },
                {
                    v: 1,
                    slot: connectedServiceSlot,
                    resourceId: resource.id,
                    expectedResourceRevision: resource.revision,
                    deliveryMode: 'brokered',
                    teamId: team.id,
                },
            ],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        let wrongSlotProjectionReads = 0;
        await expect(openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request: openRequest,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'must-not-sign', secretKey: new Uint8Array() },
            readProviderProjection: async () => {
                wrongSlotProjectionReads += 1;
                return projection();
            },
        })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        // An attached Run is not authorized through its parent's witness at all
        // (`PLAN.md` §2.3): "authorizes an attached Run against its own
        // selection" below owns that contract.
        expect(wrongSlotProjectionReads).toBe(0);
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(0);
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [{ v: 1, slot: connectedServiceSlot, resourceId: null }, {
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId: team.id,
            }],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        await expect(tryOpen({
            ...openRequest,
            consumer: { kind: 'execution_run', executionRunId: 'run-without-home-authority' },
        }, projection())).resolves.toEqual({ ok: false, reasonCode: 'execution_run_authority_unavailable' });
        await expect(tryOpen({ ...openRequest, expectedResourceRevision: resource.revision + 1 }, projection())).resolves.toEqual({ ok: false, reasonCode: 'resource_changed' });
        const unavailable = (errorCode: string) => ({
            ok: false, reasonCode: 'resource_unavailable', failureCause: { errorCode },
        });
        await expect(tryOpen({ ...openRequest, modelId: 'forged' }, projection())).resolves.toMatchObject(unavailable('projection_not_current'));
        await expect(tryOpen({ ...openRequest, sourceRevision: 'forged' }, projection())).resolves.toMatchObject(unavailable('projection_not_current'));
        await expect(tryOpen({ ...openRequest, application: { ...canonicalApplication, endpointTemplateId: 'forged' } }, projection()))
            .resolves.toMatchObject(unavailable('application_unavailable'));
        await expect(tryOpen(openRequest, projection(true))).resolves.toMatchObject(unavailable('provider_catalog_unavailable'));
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(0);

        const currentnessSigningKey = routeGrantKeyFixture(new Uint8Array(32).fill(29));
        await db.session.update({ where: { id: session.id }, data: { active: false } });
        let inactiveProjectionReads = 0;
        await expect(openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request: openRequest,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'currentness-home', secretKey: currentnessSigningKey.secretKey },
            readProviderProjection: async () => {
                inactiveProjectionReads += 1;
                return projection();
            },
        })).resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
        expect(inactiveProjectionReads).toBe(0);

        await db.session.update({ where: { id: session.id }, data: { active: true } });
        // Placement is decided once. A broker that drops after it was placed
        // fails the tunnel dial visibly; the next open places again.
        let brokerConnectedAtFinalObservation = true;
        let presenceReads = 0;
        await expect(openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request: openRequest,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            readCurrentPresence: async () => {
                presenceReads += 1;
                return {
                    initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
                    brokerPresence: {
                        state: 'known',
                        machineIds: new Set(brokerConnectedAtFinalObservation ? [broker.id] : []),
                    },
                };
            },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'currentness-home', secretKey: currentnessSigningKey.secretKey },
            readProviderProjection: async () => {
                brokerConnectedAtFinalObservation = false;
                return projection();
            },
        })).resolves.toMatchObject({ ok: true, target: { brokerMachineId: broker.id } });
        expect(presenceReads).toBe(1);

        const detachedSigningKey = routeGrantKeyFixture(new Uint8Array(32).fill(30));
        await db.session.update({ where: { id: session.id }, data: { active: false } });
        const detachedOpen = await openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request: {
                ...openRequest,
                consumer: { kind: 'execution_run', executionRunId: 'detached-run-current' },
            },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'detached-run-home', secretKey: detachedSigningKey.secretKey },
            resolveExecutionRunCurrentness: async () => ({
                ok: true,
                parentSessionId: null,
                occurrenceId: 'detached-occurrence-current',
                intent: 'agent',
                runtimeState: 'idle',
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
            }),
            readProviderProjection: async () => projection(),
        });
        if (!detachedOpen.ok) throw new Error(`expected detached Run broker open: ${detachedOpen.reasonCode}`);
        await db.session.update({ where: { id: session.id }, data: { active: true } });
        expect(detachedOpen.authority.payload).toMatchObject({
            consumer: { kind: 'execution_run', executionRunId: 'detached-run-current' },
            executionRunOccurrenceId: 'detached-occurrence-current',
        });
        const resolveDetachedRun = async () => ({
            ok: true as const,
            parentSessionId: null,
            occurrenceId: 'detached-occurrence-current',
            intent: 'agent' as const,
            runtimeState: 'idle' as const,
            teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
        });
        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority: detachedOpen.authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === detachedOpen.authority.payload.grantId,
        })).resolves.toEqual({ ok: true });
        const authorizeDetachedCatalog = () => authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority: detachedOpen.authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === detachedOpen.authority.payload.grantId,
        });
        await db.machine.update({ where: { id: worker.id }, data: { revokedAt: new Date(1) } });
        await expect(authorizeDetachedCatalog()).resolves.toEqual({ ok: true });
        await expect(tryOpen({ ...openRequest, consumer: detachedOpen.authority.payload.consumer }, projection(), resolveDetachedRun))
            .resolves.toMatchObject({ ok: false, reasonCode: 'broker_unavailable',
                failureCause: { errorCode: 'initiator_endpoint_missing' },
            });
        await db.machine.update({ where: { id: worker.id }, data: { revokedAt: null } });
        // Raw drift does not perform withdrawal: the real membership writer's
        // revision invalidation is covered by the suspension cases below.
        await db.teamMembership.update({ where: { id: requesterMembership.id }, data: { status: 'suspended' } });
        await expect(authorizeDetachedCatalog()).resolves.toEqual({ ok: true });
        await expect(tryOpen({ ...openRequest, consumer: detachedOpen.authority.payload.consumer }, projection(), resolveDetachedRun))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.teamMembership.update({ where: { id: requesterMembership.id }, data: { status: 'active' } });
        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { sessionUsePolicy: 'team_context_required' },
        });
        await expect(authorizeDetachedCatalog()).resolves.toEqual({ ok: true });
        const openWithRestrictedPolicy = () =>
            tryOpen({ ...openRequest, consumer: detachedOpen.authority.payload.consumer }, projection(), resolveDetachedRun);
        await expect(openWithRestrictedPolicy()).resolves.toEqual({
            ok: false, reasonCode: 'resource_forbidden',
            failureCause: { phase: 'providers.team_credential.session_use_policy', errorClass: 'Error',
                errorCode: 'team_context_required', httpStatus: null },
        });
        await db.teamMembership.update({ where: { id: requesterMembership.id }, data: { status: 'suspended' } });
        await expect(openWithRestrictedPolicy()).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await db.teamMembership.update({ where: { id: requesterMembership.id }, data: { status: 'active' } });
        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { sessionUsePolicy: 'personal_allowed' },
        });
        const detachedRequest = (requestId: string, generation: boolean): ProviderBrokerRequestAdmissionV1 => ({
            v: 1,
            authority: detachedOpen.authority,
            expectedResourceRevision: resource.revision,
            sourceMemberKey: providerSourceMemberKey('connection-1', 'apiKey'),
            requestId,
            requestFacts: {
                generation,
                routeKind: 'openai_responses',
                modelId: 'model-1',
                reasoningEffort: null,
            },
        });
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: detachedRequest('detached-catalog-request', false),
            observedAt: new Date('2026-09-09T09:26:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === detachedOpen.authority.payload.grantId,
            resolveExecutionRunCurrentness: resolveDetachedRun,
        })).resolves.toMatchObject({
            ok: true,
            operation: { kind: 'execution_run', executionRunId: 'detached-run-current' },
            // Admitted non-generation work (token counting) is accounted on the
            // private broker exactly as it is on the external path.
            usageEventId: expect.any(String),
        });
        // Pino is the external diagnostic sink. The wire keeps one public code;
        // the settled record names which Run currentness fact refused.
        const detachedRefusalSink = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        try {
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: custodian.id,
                request: detachedRequest('detached-idle-generation', true),
                observedAt: new Date('2026-09-09T09:27:00.000Z'),
                verifyAuthority: candidate => candidate.payload.grantId === detachedOpen.authority.payload.grantId,
                resolveExecutionRunCurrentness: resolveDetachedRun,
            })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: custodian.id,
                request: detachedRequest('detached-retired-occurrence', false),
                observedAt: new Date('2026-09-09T09:27:30.000Z'),
                verifyAuthority: candidate => candidate.payload.grantId === detachedOpen.authority.payload.grantId,
                resolveExecutionRunCurrentness: async () => ({ ...await resolveDetachedRun(), occurrenceId: 'detached-occurrence-replaced' }),
            })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            expect(detachedRefusalSink.mock.calls).toEqual([
                [{ module: 'provider-broker-admission', operation: 'request',
                    reasonCode: 'operation_not_current', refusalReason: 'execution_run_turn_not_active' }],
                [{ module: 'provider-broker-admission', operation: 'request',
                    reasonCode: 'operation_not_current', refusalReason: 'execution_run_occurrence_mismatch' }],
            ]);
        } finally {
            detachedRefusalSink.mockRestore();
        }
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: detachedRequest('detached-active-generation', true),
            observedAt: new Date('2026-09-09T09:28:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === detachedOpen.authority.payload.grantId,
            resolveExecutionRunCurrentness: async () => ({
                ...await resolveDetachedRun(),
                runtimeState: 'active_turn',
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
            }),
        })).resolves.toMatchObject({
            ok: true,
            operation: { kind: 'execution_run', executionRunId: 'detached-run-current' },
            usageEventId: expect.any(String),
        });
        expect(await db.usageEvent.findFirst({
            where: { teamCredentialResourceId: resource.id, externalKey: 'detached-active-generation' },
            select: { accountId: true, sessionId: true },
        })).toEqual({ accountId: requester.id, sessionId: null });
        expect(await db.$queryRaw<Array<{ executionRunId: string | null }>>`
            SELECT executionRunId
            FROM UsageEvent
            WHERE teamCredentialResourceId = ${resource.id}
              AND externalKey = 'detached-active-generation'
        `).toEqual([{ executionRunId: 'detached-run-current' }]);
        await db.usageEvent.deleteMany({
            where: { teamCredentialResourceId: resource.id, externalKey: 'detached-active-generation' },
        });

        const runSigningKey = routeGrantKeyFixture(new Uint8Array(32).fill(31));
        await expect(openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request: {
                ...openRequest,
                consumer: { kind: 'execution_run', executionRunId: 'run-session-stops-during-projection' },
            },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'run-home', secretKey: runSigningKey.secretKey },
            resolveExecutionRunCurrentness: async () => ({
                ok: true,
                parentSessionId: session.id,
                occurrenceId: 'occurrence-session-stops',
                intent: 'agent',
                runtimeState: 'active_turn',
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
            }),
            readProviderProjection: async () => {
                await db.session.update({ where: { id: session.id }, data: { active: false } });
                return projection();
            },
        })).resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
        await db.session.update({ where: { id: session.id }, data: { active: true } });

        const runOpen = await openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request: {
                ...openRequest,
                consumer: { kind: 'execution_run', executionRunId: 'run-current' },
            },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'run-home', secretKey: runSigningKey.secretKey },
            resolveExecutionRunCurrentness: async () => ({
                ok: true,
                parentSessionId: session.id,
                occurrenceId: 'occurrence-current',
                intent: 'agent',
                runtimeState: 'active_turn',
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
            }),
            readProviderProjection: async () => projection(),
        });
        if (!runOpen.ok) throw new Error(`expected Run broker open: ${runOpen.reasonCode}`);
        expect(runOpen.authority.payload).toMatchObject({
            consumer: { kind: 'execution_run', executionRunId: 'run-current' },
            executionRunOccurrenceId: 'occurrence-current',
        });
        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority: runOpen.authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === runOpen.authority.payload.grantId,
        })).resolves.toEqual({ ok: true });
        const runRequest: ProviderBrokerRequestAdmissionV1 = {
            v: 1,
            authority: runOpen.authority,
            expectedResourceRevision: resource.revision,
            sourceMemberKey: providerSourceMemberKey('connection-1', 'apiKey'),
            requestId: 'run-request-1',
            requestFacts: {
                generation: true,
                routeKind: 'openai_responses',
                modelId: 'model-1',
                reasoningEffort: null,
            },
        };
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: runRequest,
            observedAt: new Date('2026-09-09T09:29:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === runOpen.authority.payload.grantId,
            resolveExecutionRunCurrentness: async () => ({
                ok: true,
                parentSessionId: 'wrong-parent-session',
                occurrenceId: 'occurrence-current',
                intent: 'agent',
                runtimeState: 'active_turn',
                teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
            }),
        })).resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
        // Only the earlier admitted token-count request is accounted; the refused
        // admission above adds nothing.
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);
        let announceAdmissionCurrentness!: () => void;
        let releaseAdmissionCurrentness!: () => void;
        const admissionCurrentnessStarted = new Promise<void>(resolve => { announceAdmissionCurrentness = resolve; });
        const admissionCurrentnessReleased = new Promise<void>(resolve => { releaseAdmissionCurrentness = resolve; });
        const pendingRunAdmission = admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: runRequest,
            observedAt: new Date('2026-09-09T09:30:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === runOpen.authority.payload.grantId,
            resolveExecutionRunCurrentness: async ({ expectedOccurrenceId }) => {
                announceAdmissionCurrentness();
                await admissionCurrentnessReleased;
                return expectedOccurrenceId === 'occurrence-current'
                    ? {
                        ok: true,
                        parentSessionId: session.id,
                        occurrenceId: expectedOccurrenceId,
                        intent: 'agent',
                        runtimeState: 'active_turn',
                        teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' as const },
                        activeTurnId: 'run-local-turn-1',
                    }
                    : { ok: false, reasonCode: 'operation_not_current' };
            },
        });
        await admissionCurrentnessStarted;
        expect(await db.usageEvent.count({
            where: { teamCredentialResourceId: resource.id, externalKey: runRequest.requestId },
        })).toBe(0);
        releaseAdmissionCurrentness();
        await expect(pendingRunAdmission).resolves.toMatchObject({
            ok: true,
            operation: { kind: 'execution_run', executionRunId: 'run-current' },
            usageEventId: expect.any(String),
        });
        expect(await db.usageEvent.findFirst({
            where: { teamCredentialResourceId: resource.id, externalKey: runRequest.requestId },
            select: {
                sessionId: true,
                turnId: true,
                brokerMachineId: true,
                teamCredentialSourceCredentialId: true,
            },
        })).toEqual({
            sessionId: session.id,
            turnId: 'run-local-turn-1',
            brokerMachineId: broker.id,
            teamCredentialSourceCredentialId: runRequest.sourceMemberKey,
        });
        expect(await db.$queryRaw<Array<{ executionRunId: string | null }>>`
            SELECT executionRunId
            FROM UsageEvent
            WHERE teamCredentialResourceId = ${resource.id}
              AND externalKey = ${runRequest.requestId}
        `).toEqual([{ executionRunId: 'run-current' }]);
        await db.usageEvent.deleteMany({ where: { teamCredentialResourceId: resource.id, externalKey: 'run-request-1' } });
        // The admitted token-count request earlier in this test is accounted too.
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);
        await db.usageEvent.deleteMany({ where: { teamCredentialResourceId: resource.id } });

        // Request admission reads no broker presence (the admitted job's broker
        // is the caller), so a disconnected-broker refusal has no request leg.

        const opened = await openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request: openRequest,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: 'grant-1',
            signingKey: { keyId: 'currentness-home', secretKey: currentnessSigningKey.secretKey },
            readProviderProjection: async () => projection(),
        });
        if (!opened.ok) throw new Error(`expected Session broker open: ${opened.reasonCode}`);
        const authority = opened.authority;
        const request: ProviderBrokerRequestAdmissionV1 = {
            v: 1,
            authority,
            expectedResourceRevision: 1,
            sourceMemberKey: providerSourceMemberKey('connection-1', 'apiKey'),
            requestId: 'request-1',
            requestFacts: {
                generation: true,
                routeKind: 'openai_responses',
                modelId: 'model-1',
                reasoningEffort: null,
            },
        };
        const admit = () => admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request,
            observedAt: new Date('2026-09-09T10:00:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        });

        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toEqual({ ok: true });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(0);

        // The Session selects this resource for a connected-service purpose
        // slot instead of its model slot, through the canonical writer.
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [
                { v: 1, slot: { kind: 'provider_model' }, resourceId: null },
                {
                    v: 1,
                    slot: connectedServiceSlot,
                    resourceId: resource.id,
                    expectedResourceRevision: resource.revision,
                    deliveryMode: 'brokered',
                    teamId: team.id,
                },
            ],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toEqual({ ok: true });
        await expect(tryOpen(openRequest, projection())).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(0);
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [{ v: 1, slot: connectedServiceSlot, resourceId: null }, {
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId: team.id,
            }],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });

        // The model is a request fact the broker's request-policy owner decides
        // (L10/PLAN.md:438); the signed application's protocol is identity.
        for (const [requestId, requestFacts] of [
            ['request-protocol-substitution', { ...request.requestFacts, routeKind: 'anthropic_messages' as const }],
        ] as const) {
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: custodian.id,
                request: { ...request, requestId, requestFacts },
                observedAt: new Date('2026-09-09T09:59:00.000Z'),
                verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
            })).resolves.toEqual({ ok: false, reasonCode: 'invalid_request' });
        }
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(0);

        await db.teamCredentialUsageLimit.create({ data: {
            resourceId: resource.id,
            subjectKind: 'resource',
            subjectId: '',
            period: 'day',
            metric: 'inference_requests',
            maximum: '1',
            createdAt: new Date('2026-09-09T09:00:00.000Z'),
        } });

        const firstAdmission = await admit();
        if (!firstAdmission.ok) throw new Error(`unexpected admission failure: ${firstAdmission.reasonCode}`);
        expect(firstAdmission).toMatchObject({
            ok: true,
            resourceId: resource.id,
            brokerMachineId: broker.id,
            operation: { kind: 'session', sessionId: session.id },
            usageEventId: expect.any(String),
        });
        await expect(admit()).resolves.toEqual({ ok: false, reasonCode: 'duplicate_request' });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: { ...request, requestId: 'request-2' },
            // A prior admission in the same millisecond is still recorded
            // usage; timestamp equality cannot create a second allowance.
            observedAt: new Date('2026-09-09T10:00:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toMatchObject({ ok: false, reasonCode: 'team_credential_usage_limit' });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);

        await db.machine.update({
            where: { id: worker.id },
            data: {
                operationProtocolCapabilities: {
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: 'e'.repeat(64) },
                },
                operationProtocolCapabilitiesRevision: { increment: 1 },
            },
        });
        // The transport authenticates the endpoint on every new stream;
        // a catalog read does not re-read the Machine endpoint.
        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toEqual({ ok: true });
        await db.machine.update({
            where: { id: worker.id },
            data: {
                operationProtocolCapabilities: {
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: workerEndpointId },
                },
                operationProtocolCapabilitiesRevision: { increment: 1 },
            },
        });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);
        // Team-restriction re-qualification on an existing stream is owned by
        // "re-qualifies the credential that opened an operation on every
        // request" below, which uses the real Team policy and factor owners.

        // Clearing the selection affects the next admission. The in-progress
        // turn witness and admitted catalog remain active.
        const selectProviderModel = async (resourceId: string | null, expectedResourceRevision: number) =>
            await inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId: session.id,
                accountId: requester.id,
                intents: [resourceId === null
                    ? { v: 1, slot: { kind: 'provider_model' }, resourceId: null }
                    : {
                        v: 1,
                        slot: { kind: 'provider_model' },
                        resourceId,
                        expectedResourceRevision,
                        deliveryMode: 'brokered',
                        teamId: team.id,
                    }],
                authentication: TEST_AUTHENTICATION,
            }));
        await expect(selectProviderModel(null, resource.revision)).resolves.toEqual({ ok: true });
        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toEqual({ ok: true });
        await expect(tryOpen(openRequest, projection())).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(1);
        await expect(db.sessionTurn.findUniqueOrThrow({
            where: { sessionId_turnId: { sessionId: session.id, turnId: 'turn-1' } },
            select: {
                usageActorAccountId: true,
                teamCredentialResourceId: true,
                credentialDeliveryMode: true,
            },
        })).resolves.toEqual({
            usageActorAccountId: requester.id,
            teamCredentialResourceId: resource.id,
            credentialDeliveryMode: 'brokered',
        });

        // Revision-as-policy continuity (a stale request revision is refused,
        // the accepted witness admits at the current revision) is owned by
        // "keeps an established Session operation usable across a harmless
        // policy edit made by the real resource owner".
    });

    it('decides Session-use policy at admission and preserves the admitted job when Session context changes', async () => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: `Broker session policy ${crypto.randomUUID()}` } });
        const requesterMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: requester.id, role: 'member' },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const workerEndpointId = 'c'.repeat(64);
        const brokerEndpointId = 'd'.repeat(64);
        const worker = await db.machine.create({ data: {
            id: `worker-policy-${requester.id}`, accountId: requester.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: workerEndpointId } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const broker = await db.machine.create({ data: {
            id: `broker-policy-${custodian.id}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: brokerEndpointId },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: 'Team-context provider',
            enabled: true,
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'team_context_required',
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: 'provider_connection',
                connectionId: 'connection-policy',
                connectionSecurityFingerprint: 'connection-security:v1:connection-policy',
                credentialSlotId: 'apiKey',
            }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } });
        const session = await db.session.create({ data: {
            id: `session-policy-${requester.id}`,
            tag: `broker-policy-${requester.id}`,
            accountId: requester.id,
            metadata: '{}',
            active: true,
            primaryTeamId: team.id,
            latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress',
        } });
        await db.accessKey.create({ data: {
            accountId: requester.id,
            machineId: worker.id,
            sessionId: session.id,
            data: '{}',
        } });
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [{
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId: team.id,
            }],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        await expect(applySessionTurnMutation({
            actorUserId: requester.id,
            authentication: TEST_AUTHENTICATION,
            mutation: {
                v: 1,
                sessionId: session.id,
                mutationId: 'begin-policy-turn-1',
                turnId: 'turn-1',
                action: 'begin',
                observedAt: 1,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        const open = () => openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request: {
                v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
                sourceRevision: 'source-revision-1', modelId: 'model-1', initiatorMachineId: worker.id,
                consumer: { kind: 'session', sessionId: session.id }, application: FIXTURE_APPLICATION,
            },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'fixture-home', secretKey: routeGrantKeyFixture(new Uint8Array(32).fill(43)).secretKey },
            readProviderProjection: async () => fixtureProviderProjection('connection-policy'),
        });
        const opened = await open();
        if (!opened.ok) throw new Error(`expected Team-context broker open: ${opened.reasonCode}`);
        const authority = opened.authority;
        await db.session.update({ where: { id: session.id }, data: { primaryTeamId: null } });
        const request: ProviderBrokerRequestAdmissionV1 = {
            v: 1,
            authority,
            expectedResourceRevision: resource.revision,
            sourceMemberKey: providerSourceMemberKey('connection-policy', 'apiKey'),
            requestId: `request-policy-${requester.id}`,
            requestFacts: { generation: false, routeKind: 'openai_responses', modelId: 'model-1', reasoningEffort: null },
        };
        // Context policy belongs to admission. Catalog and request reads only
        // decide whether the previously admitted job is still active.
        const catalog = () => authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority,
            expectedResourceRevision: resource.revision,
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        });
        await expect(catalog()).resolves.toEqual({ ok: true });
        await expect(open()).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request,
            observedAt: new Date('2026-09-09T11:00:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toMatchObject({ ok: true, resourceId: resource.id });
        // Restoring Team context admits a fresh job again.
        await db.session.update({ where: { id: session.id }, data: { primaryTeamId: team.id } });
        await expect(open()).resolves.toMatchObject({ ok: true });
    });

    it('ends an admitted Session job when the resource owner advances its revision', async () => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: `Broker policy edit ${crypto.randomUUID()}` } });
        const requesterMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: requester.id, role: 'member' },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const workerEndpointId = 'e'.repeat(64);
        const brokerEndpointId = 'f'.repeat(64);
        const worker = await db.machine.create({ data: {
            id: `worker-revision-${requester.id}`, accountId: requester.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: workerEndpointId } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const broker = await db.machine.create({ data: {
            id: `broker-revision-${custodian.id}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: brokerEndpointId },
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: 'Policy-edited provider',
            enabled: true,
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: 'provider_connection',
                connectionId: 'connection-revision',
                // The fingerprint the real Provider projection publishes for
                // this connection, so the real open can match its source.
                connectionSecurityFingerprint: 'connection-security:v1:connection-revision',
                credentialSlotId: 'apiKey',
            }),
            // The canonical persisted shape (`TeamCredentialRequestPolicyV1Schema`
            // is strict and unversioned), so the real update owner can read it.
            requestPolicyJson: JSON.stringify({ allowedModelIds: ['model-1'], allowedProtocolKinds: null, reasoningEffort: null }),
            brokerMachineId: broker.id,
            memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } },
        } });
        const session = await db.session.create({ data: {
            id: `session-revision-${requester.id}`,
            tag: `broker-revision-${requester.id}`,
            accountId: requester.id,
            metadata: '{}',
            active: true,
            primaryTeamId: team.id,
            latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress',
        } });
        await db.accessKey.create({ data: {
            accountId: requester.id,
            machineId: worker.id,
            sessionId: session.id,
            data: '{}',
        } });
        // The Session accepts the selection through the canonical writer, which
        // derives its witness server-side.
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [{
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId: team.id,
            }],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        // The signed claim comes from a real broker open and binds the resource
        // revision inside its opaque job fingerprint.
        const opened = await openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request: {
                v: 1,
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                modelId: 'model-1',
                sourceRevision: 'source-revision-1',
                initiatorMachineId: worker.id,
                consumer: { kind: 'session', sessionId: session.id },
                application: FIXTURE_APPLICATION,
            },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([broker.id]) },
            nowMs: 1,
            grantId: `grant-revision-${requester.id}`,
            signingKey: {
                keyId: 'fixture-home',
                secretKey: routeGrantKeyFixture(new Uint8Array(32).fill(43)).secretKey,
            },
            readProviderProjection: async () => fixtureProviderProjection('connection-revision'),
        });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
        const authority = opened.authority;
        expect(authority.payload).not.toHaveProperty('expectedResourceRevision');
        const requestAt = (resourceRevision: number, requestId: string): ProviderBrokerRequestAdmissionV1 => ({
            v: 1,
            authority,
            expectedResourceRevision: resourceRevision,
            sourceMemberKey: providerSourceMemberKey('connection-revision', 'apiKey'),
            requestId,
            requestFacts: { generation: false, routeKind: 'openai_responses', modelId: 'model-1', reasoningEffort: null },
        });
        const admit = async (request: ProviderBrokerRequestAdmissionV1) => await admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request,
            observedAt: new Date('2026-09-09T11:00:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        });
        await expect(admit(requestAt(resource.revision, `request-revision-1-${requester.id}`)))
            .resolves.toMatchObject({ ok: true, resourceId: resource.id });
        // The custodian tightens the Session-use policy through the resource
        // owner. Its revision change ends the existing job even if the new
        // policy would permit this Session to re-admit.
        const edited = await inTx(tx => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: custodian.id,
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            patch: {
                resourceId: resource.id,
                expectedRevision: resource.revision,
                sessionUsePolicy: 'team_context_required',
            },
        }));
        if (!edited.ok) throw new Error(`expected the policy edit to apply: ${edited.error}`);
        expect(edited.revision).toBe(resource.revision + 1);
        await expect(admit(requestAt(edited.revision, `request-revision-2-${requester.id}`)))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        // The same Session still passes its per-turn witness check at the
        // canonical Session admission, without re-selecting the resource.
        await expect(inTx(tx => admitSessionTeamCredentialBindingInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            slot: { kind: 'provider_model' },
            deliveryMode: 'brokered',
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toMatchObject({ ok: true, binding: { resourceRevision: edited.revision } });
        // Presenting the old revision cannot revive the admitted job.
        await expect(admit(requestAt(resource.revision, `request-revision-3-${requester.id}`)))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        // A credential-identity change is decided by the broker's source owner
        // (it forwards only under the member it selected and acquired) and by
        // the next acquisition, not by a per-request Home source read.
        // So is losing access, removed through the real audience owner.
        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: custodian.id,
            input: {
                resourceId: resource.id,
                expectedRevision: edited.revision,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: [],
            },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        // The audience writer advances the resource revision again.
        await expect(authorizeTeamCredentialProviderModelCatalog({
            authenticatedBrokerAccountId: custodian.id,
            authority,
            expectedResourceRevision: edited.revision + 1,
            verifyAuthority: candidate => candidate.payload.grantId === authority.payload.grantId,
        })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
    });

    it.each(['team', 'personal'] as const)('keeps the reviewed %s Runner broker authoritative after Pool membership edits', async scope => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain', name: 'Runner Recipient' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: `Pool broker ${crypto.randomUUID()}` } });
        const requesterMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: requester.id, role: 'member' },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
        const workerEndpointId = '1'.repeat(64);
        const primaryEndpointId = '2'.repeat(64);
        const fallbackEndpointId = '3'.repeat(64);
        const worker = await db.machine.create({ data: {
            id: `pool-worker-${requester.id}`, accountId: requester.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: workerEndpointId } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const brokerCapabilities = (endpointId: string) => ({
            providerBrokerIngress: { protocolVersions: [1] },
            irohMachineEndpoint: { protocolVersions: [1], endpointId },
        });
        const primary = await db.machine.create({ data: {
            id: `pool-primary-${custodian.id}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: brokerCapabilities(primaryEndpointId),
            operationProtocolCapabilitiesRevision: 1,
        } });
        const fallback = await db.machine.create({ data: {
            id: `pool-fallback-${custodian.id}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: brokerCapabilities(fallbackEndpointId),
            operationProtocolCapabilitiesRevision: 1,
        } });
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(),
            accountId: custodian.id,
            name: 'Broker locations',
            members: { create: [
                { machineId: primary.id, priorityTier: 0, enabled: true },
                { machineId: fallback.id, priorityTier: 1, enabled: true },
            ] },
        } });
        const source = {
            v: 1 as const,
            kind: 'provider_connection' as const,
            connectionId: 'pool-connection',
            connectionSecurityFingerprint: 'connection-security:v1:pool',
            credentialSlotId: 'apiKey',
        };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: scope === 'team' ? team.id : null,
            custodianAccountId: custodian.id,
            displayName: 'Pool provider',
            enabled: true,
            revision: 1,
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify(source),
            brokerPoolId: pool.id,
            ...(scope === 'team'
                ? { memberGrants: { create: { teamMembershipId: requesterMembership.id, deliveryMode: 'brokered' } } }
                : { accountGrants: { create: { accountId: requester.id, deliveryMode: 'brokered' } } }),
        } });
        const session = await db.session.create({ data: {
            id: `pool-session-${requester.id}`,
            tag: `pool-session-${requester.id}`,
            accountId: requester.id,
            metadata: '{}',
            active: true,
        } });
        await db.accessKey.create({ data: {
            accountId: requester.id,
            machineId: worker.id,
            sessionId: session.id,
            data: '{}',
        } });
        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: session.id,
            accountId: requester.id,
            intents: [{
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId: resource.id,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId: resource.teamId,
            }],
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toEqual({ ok: true });
        const application = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
            endpointTemplateId: 'openai-responses',
            protocol: 'openai-responses' as const,
        };
        const request: ProviderBrokerOpenRequestV1 = {
            v: 1,
            resourceId: resource.id,
            expectedResourceRevision: resource.revision,
            modelId: 'model-1',
            sourceRevision: 'source-revision-1',
            initiatorMachineId: worker.id,
            consumer: { kind: 'session', sessionId: session.id },
            application,
        };
        const projection = {
            status: 'success',
            agentTargetKey: application.agentTargetKey,
            groups: [{
                connectionId: source.connectionId,
                providerName: 'Provider', connectionName: 'Connection', connectionRole: 'default',
                connectionDisplayNameMode: 'automatic', connectionRevision: 1,
                sourceAuthority: {
                    provider: { identity: application.implementationIdentity, definitionRevision: 1 },
                    connectionSecurityFingerprint: source.connectionSecurityFingerprint,
                },
                sourceRevision: request.sourceRevision, modelLoadAction: 'available', modelLoadPreflightPolicy: null,
                authorization: { authorized: true }, manualModelPolicy: 'catalog-only',
                supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
                rows: [{
                    ref: { agentTargetKey: application.agentTargetKey, providerConnectionId: source.connectionId, modelId: request.modelId },
                    descriptor: { id: request.modelId, name: 'Model 1' }, application,
                    sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                    compatibility: {
                        result: { status: 'verified', selectedProtocol: application.protocol, evidence: { sourceUrls: ['https://example.com/provider'], verifiedAt: '2026-09-11' } },
                        compatibilityFingerprint: 'compatibility:v1:pool', confirmed: false,
                    },
                    endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
                }],
            }],
        };
        const signingKey = routeGrantKeyFixture(new Uint8Array(32).fill(41));
        expect(() => DaemonProviderModelProjectionResponseV1Schema.parse(projection)).not.toThrow();

        await db.machinePoolMember.update({
            where: { poolId_machineId: { poolId: pool.id, machineId: fallback.id } },
            data: { priorityTier: 0 },
        });
        const ordinarySessionSelection = selectMachinePoolCandidate({
            purpose: 'session',
            members: [primary.id, fallback.id].map(machineId => ({ machineId, priorityTier: 0, enabled: true })),
            availableMachineIds: new Set([primary.id, fallback.id]),
            requestKey: [resource.id, 'session', session.id].join('\u0000'),
        });
        if (!ordinarySessionSelection) throw new Error('Expected ordinary Session Pool placement');
        const reviewedRunnerMachineId = ordinarySessionSelection.machineId === primary.id ? fallback.id : primary.id;
        const activationId = crypto.randomUUID();
        const homeServerIdentityId = crypto.randomUUID();
        const installationId = crypto.randomUUID();
        const installationPublicKeyBytes = new Uint8Array(32).fill(37);
        const installationPublicKey = Buffer.from(installationPublicKeyBytes).toString('base64url');
        await db.machine.update({
            where: { id: worker.id },
            data: {
                kind: 'ephemeral_session_runner',
                installationId,
                installationPublicKey: installationPublicKeyBytes,
                // Installed Machine admission reads the real Account-mode
                // envelope, as the Runner materialization writer produces it.
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            },
        });
        const runnerSelection = {
            v: 1 as const,
            request: {
                v: 1 as const,
                selection: {
                    kind: 'team_credential_provider_model' as const,
                    resourceId: resource.id,
                    teamId: resource.teamId,
                    expectedResourceRevision: resource.revision,
                    deliveryMode: 'brokered' as const,
                    agentTargetKey: application.agentTargetKey,
                    modelId: request.modelId,
                },
                application,
                sourceRevision: request.sourceRevision,
                plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
            },
            binding: {
                v: 1 as const,
                resourceId: resource.id,
                brokerMachineId: reviewedRunnerMachineId,
                revision: resource.revision,
                application,
                sourceRevision: request.sourceRevision,
            },
        };
        await db.ephemeralRunnerActivation.create({ data: {
            id: activationId,
            creatorAccountId: requester.id,
            creatorTokenEpoch: requester.tokenEpoch,
            draftId: crypto.randomUUID(),
            sessionId: session.id,
            machineId: worker.id,
            state: 'materialized',
            workspacePolicy: 'choose_on_endpoint',
            homeServerIdentityId,
            activationSigningPublicKey: Buffer.alloc(32, 11).toString('base64url'),
            authoringCommitment: Buffer.alloc(32, 12).toString('base64url'),
            artifact: {},
            endpointFactsRecipient: {},
            authenticationEvidence: {
                v: 1,
                evidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            },
            credentialSelection: runnerSelection,
            review: {
                sealedLaunchManifest: 'sealed-runner-manifest',
                authoringCommitment: Buffer.alloc(32, 12).toString('base64url'),
                launchManifestCommitment: Buffer.alloc(32, 13).toString('base64url'),
                endpointFactsProof: {
                    installationSignature: Buffer.alloc(3_309, 15).toString('base64url'),
                },
                agentTargetKey: application.agentTargetKey,
                machineContentKeyBinding: null,
                credentialSelectionBinding: runnerSelection.binding,
                displayFacts: {
                    v: 1,
                    homeId: homeServerIdentityId,
                    homeName: 'Runner Home',
                    requesterId: requester.id,
                    requesterName: 'Runner Creator',
                    credentialScope: scope === 'team'
                        ? { kind: 'team' as const, teamId: team.id, teamName: 'Runner Team' }
                        : { kind: 'personal' as const, accountId: custodian.id, displayName: 'Runner Lender' },
                },
            },
        } });
        const runnerPrincipal = {
            kind: 'ephemeral_session_runner' as const,
            authority: 'session_runtime' as const,
            accountId: requester.id,
            activationId,
            sessionId: session.id,
            machineId: worker.id,
            installationId,
            installationPublicKey,
            creatorTokenEpoch: requester.tokenEpoch,
        };
        await db.machinePoolMember.delete({
            where: { poolId_machineId: { poolId: pool.id, machineId: reviewedRunnerMachineId } },
        });
        await expect(openRunnerTeamCredentialProviderBroker({
            principal: runnerPrincipal,
            actorAccountId: requester.id,
            authentication: {
                env: process.env,
                authority: 'account_automation',
                authenticationEvidence: [],
                sessionRuntimePrincipal: runnerPrincipal,
            },
            request: { ...request, modelId: 'forged-model' },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'runner-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async () => {
                throw new Error('forged Runner open must fail before Pool selection');
            },
            readProviderProjection: async () => {
                throw new Error('forged Runner open must fail before provider projection');
            },
        })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        const runnerOpen = await openRunnerTeamCredentialProviderBroker({
            principal: runnerPrincipal,
            actorAccountId: requester.id,
            authentication: {
                env: process.env,
                authority: 'account_automation',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
                sessionRuntimePrincipal: runnerPrincipal,
            },
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'runner-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async () => {
                throw new Error('reviewed Runner selection must not enumerate or rerank its Pool');
            },
            readProviderProjection: async input => {
                expect(input.brokerMachineId).toBe(reviewedRunnerMachineId);
                return projection;
            },
        });
        if (!runnerOpen.ok) throw new Error(`expected reviewed Runner broker open: ${runnerOpen.reasonCode}`);
        expect(runnerOpen.target.brokerMachineId).toBe(reviewedRunnerMachineId);
        expect(runnerOpen.target.brokerMachineId).not.toBe(ordinarySessionSelection.machineId);
        const admitRunner = (requestId: string) => admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: {
                v: 1,
                authority: runnerOpen.authority,
                expectedResourceRevision: resource.revision,
                sourceMemberKey: providerSourceMemberKey(source.connectionId, source.credentialSlotId),
                requestId,
                requestFacts: {
                    generation: scope === 'personal',
                    routeKind: 'openai_responses',
                    modelId: request.modelId,
                    reasoningEffort: null,
                },
            },
            observedAt: new Date(1),
            verifyAuthority: candidate => candidate.payload.grantId === runnerOpen.authority.payload.grantId,
        });
        await expect(admitRunner('runner-current')).resolves.toMatchObject({ ok: true });
        if (scope === 'personal') {
            expect(runnerOpen.authority.payload).toMatchObject({
                teamId: null,
                target: { custodianAccountId: custodian.id, machineId: reviewedRunnerMachineId },
            });
            const lenderUsage = () => queryTeamCredentialUsage(custodian.id, {
                resourceId: resource.id, startMs: 1, endMs: 1, granularity: 'day', costMode: 'auto', breakdown: 'member',
            }, { authenticationAuthority: 'present_user', authenticationEvidence: [] });
            const expectedUsage = { breakdown: [expect.objectContaining({ key: requester.id, label: 'Runner Recipient' })] };
            await expect(lenderUsage()).resolves.toMatchObject(expectedUsage);
            await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: custodian.id,
                input: { resourceId: resource.id, expectedRevision: resource.revision,
                    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], accountGrants: [] },
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            }))).resolves.toMatchObject({ ok: true });
            await expect(admitRunner('runner-withdrawn')).resolves.toEqual({
                ok: false, reasonCode: 'operation_not_current',
            });
            await expect(lenderUsage()).resolves.toMatchObject(expectedUsage);
            return;
        }
        await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(admitRunner('runner-creator-epoch-revoked')).resolves.toEqual({
            ok: false,
            reasonCode: 'operation_not_current',
        });
        await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: requester.tokenEpoch } });
        await db.machinePoolMember.create({ data: {
            poolId: pool.id,
            machineId: reviewedRunnerMachineId,
            priorityTier: 0,
            enabled: true,
        } });

        const members = [primary.id, fallback.id].map(machineId => ({ machineId, priorityTier: 0, enabled: true }));
        const availableMachineIds = new Set([primary.id, fallback.id]);
        const runByMachineId = new Map<string, string>();
        for (let index = 0; runByMachineId.size < 2 && index < 1_000; index += 1) {
            const executionRunId = `pool-run-${index}`;
            const selected = selectMachinePoolCandidate({
                purpose: 'session',
                members,
                availableMachineIds,
                requestKey: [resource.id, 'execution_run', executionRunId].join('\u0000'),
            });
            if (selected) runByMachineId.set(selected.machineId, executionRunId);
        }
        expect(runByMachineId.size).toBe(2);
        for (const [expectedMachineId, executionRunId] of runByMachineId) {
            const runOpen = await openTeamCredentialProviderBroker({
                actorAccountId: requester.id,
                authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
                request: { ...request, consumer: { kind: 'execution_run', executionRunId } },
                initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
                brokerPresence: { state: 'known', machineIds: availableMachineIds },
                nowMs: 1,
                grantId: crypto.randomUUID(),
                signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
                resolveExecutionRunCurrentness: async () => ({
                    ok: true,
                    parentSessionId: session.id,
                    occurrenceId: `occurrence-${executionRunId}`,
                    intent: 'agent',
                    runtimeState: 'active_turn',
                    teamCredentialProviderModel: { resourceId: request.resourceId, deliveryMode: 'brokered' as const },
                }),
                readPoolSourceEligibility: async () => ({ eligibleMachineIds: availableMachineIds, reasons: new Map() }),
                readProviderProjection: async () => projection,
            });
            if (!runOpen.ok) throw new Error(`expected Execution Run Pool broker open: ${runOpen.reasonCode}`);
            expect(runOpen.target.brokerMachineId).toBe(expectedMachineId);
            expect(runOpen.authority.payload).toMatchObject({
                consumer: { kind: 'execution_run', executionRunId },
                executionRunOccurrenceId: `occurrence-${executionRunId}`,
            });
        }

        for (const consumer of [request.consumer, { kind: 'execution_run' as const, executionRunId: 'refused-pool-run' }]) {
            await expect(openTeamCredentialProviderBroker({
                actorAccountId: requester.id, authentication: TEST_AUTHENTICATION, request: { ...request, consumer },
                initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
                brokerPresence: { state: 'known', machineIds: availableMachineIds },
                nowMs: 1, grantId: crypto.randomUUID(),
                signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
                resolveExecutionRunCurrentness: async () => ({ ok: true, parentSessionId: session.id,
                    occurrenceId: 'refused-pool-occurrence', intent: 'agent', runtimeState: 'active_turn',
                    teamCredentialProviderModel: { resourceId: request.resourceId, deliveryMode: 'brokered' as const },
                }),
                readPoolSourceEligibility: async ({ machineIds }) => ({
                    eligibleMachineIds: new Set<string>(),
                    reasons: new Map(machineIds.map(machineId => [machineId, 'share_again_required'])),
                }),
                readProviderProjection: async () => { throw new Error('No eligible source to project'); },
            })).resolves.toMatchObject({ ok: false, reasonCode: 'share_again_required' });
        }

        const slowTarget = [...runByMachineId.entries()][0];
        if (!slowTarget) throw new Error('expected a Pool target for the slow RPC topology test');
        const [slowExpectedMachineId, slowExecutionRunId] = slowTarget;
        const previousTransactionTimeout = process.env.HAPPIER_DB_TX_TIMEOUT_MS;
        const previousTransactionRetries = process.env.HAPPIER_DB_TX_MAX_RETRIES;
        process.env.HAPPIER_DB_TX_TIMEOUT_MS = '1000';
        process.env.HAPPIER_DB_TX_MAX_RETRIES = '0';
        let slowCurrentnessCalls = 0;
        let slowEligibilityCalls = 0;
        let slowProjectionCalls = 0;
        const delayBeyondTransactionTimeout = () => new Promise<void>(resolve => setTimeout(resolve, 1_250));
        try {
            const slowOpen = await openTeamCredentialProviderBroker({
                actorAccountId: requester.id,
                authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
                request: { ...request, consumer: { kind: 'execution_run', executionRunId: slowExecutionRunId } },
                initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
                brokerPresence: { state: 'known', machineIds: availableMachineIds },
                nowMs: 1,
                grantId: crypto.randomUUID(),
                signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
                resolveExecutionRunCurrentness: async () => {
                    slowCurrentnessCalls += 1;
                    await delayBeyondTransactionTimeout();
                    return {
                        ok: true,
                        parentSessionId: session.id,
                        occurrenceId: `slow-occurrence-${slowExecutionRunId}`,
                        intent: 'agent',
                        runtimeState: 'active_turn',
                        teamCredentialProviderModel: { resourceId: request.resourceId, deliveryMode: 'brokered' as const },
                    };
                },
                readPoolSourceEligibility: async () => {
                    slowEligibilityCalls += 1;
                    await delayBeyondTransactionTimeout();
                    return { eligibleMachineIds: new Set([slowExpectedMachineId]), reasons: new Map() };
                },
                readProviderProjection: async () => {
                    slowProjectionCalls += 1;
                    await delayBeyondTransactionTimeout();
                    return projection;
                },
            });
            if (!slowOpen.ok) throw new Error(`expected slow RPC broker open: ${slowOpen.reasonCode}`);
            expect(slowOpen.target.brokerMachineId).toBe(slowExpectedMachineId);
            expect(slowOpen.authority.payload.executionRunOccurrenceId).toBe(`slow-occurrence-${slowExecutionRunId}`);
            expect({ slowCurrentnessCalls, slowEligibilityCalls, slowProjectionCalls }).toEqual({
                slowCurrentnessCalls: 1,
                slowEligibilityCalls: 1,
                slowProjectionCalls: 1,
            });
        } finally {
            if (previousTransactionTimeout === undefined) delete process.env.HAPPIER_DB_TX_TIMEOUT_MS;
            else process.env.HAPPIER_DB_TX_TIMEOUT_MS = previousTransactionTimeout;
            if (previousTransactionRetries === undefined) delete process.env.HAPPIER_DB_TX_MAX_RETRIES;
            else process.env.HAPPIER_DB_TX_MAX_RETRIES = previousTransactionRetries;
        }

        const eligibilityCalls: unknown[] = [];
        let announceEligibility!: () => void;
        let releaseEligibility!: () => void;
        const eligibilityStarted = new Promise<void>((resolve) => { announceEligibility = resolve; });
        const eligibilityReleased = new Promise<void>((resolve) => { releaseEligibility = resolve; });
        const racingOpen = openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async () => {
                announceEligibility();
                await eligibilityReleased;
                return { eligibleMachineIds: new Set([fallback.id]), reasons: new Map() };
            },
            readProviderProjection: async () => projection,
        });
        await eligibilityStarted;
        await db.machinePoolMember.update({
            where: { poolId_machineId: { poolId: pool.id, machineId: fallback.id } },
            data: { enabled: false },
        });
        releaseEligibility();
        await expect(racingOpen).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
        await db.machinePoolMember.update({
            where: { poolId_machineId: { poolId: pool.id, machineId: fallback.id } },
            data: { enabled: true },
        });

        const projectionRacePresence = new Set([primary.id, fallback.id]);
        await expect(openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: projectionRacePresence },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async () => ({
                eligibleMachineIds: new Set([fallback.id]),
                reasons: new Map(),
            }),
            readProviderProjection: async () => {
                projectionRacePresence.delete(fallback.id);
                return projection;
            },
        // Placement is decided once, before projection. A selected member that
        // drops during projection fails the tunnel dial visibly; the next open
        // places again.
        })).resolves.toMatchObject({ ok: true, target: { brokerMachineId: fallback.id } });

        let announceEndpointProjection!: () => void;
        let releaseEndpointProjection!: () => void;
        const endpointProjectionStarted = new Promise<void>(resolve => { announceEndpointProjection = resolve; });
        const endpointProjectionReleased = new Promise<void>(resolve => { releaseEndpointProjection = resolve; });
        const endpointRotationRace = openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: TEST_AUTHENTICATION,
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async () => ({
                eligibleMachineIds: new Set([fallback.id]),
                reasons: new Map(),
            }),
            readProviderProjection: async () => {
                announceEndpointProjection();
                await endpointProjectionReleased;
                return projection;
            },
        });
        await endpointProjectionStarted;
        await db.machine.update({
            where: { id: fallback.id },
            data: {
                operationProtocolCapabilities: brokerCapabilities('6'.repeat(64)),
                operationProtocolCapabilitiesRevision: { increment: 1 },
            },
        });
        releaseEndpointProjection();
        // The grant names the endpoint placement chose; a rotation during
        // projection is seen at the dial and the next open.
        await expect(endpointRotationRace).resolves.toMatchObject({ ok: true,
            target: { brokerMachineId: fallback.id, endpointId: fallbackEndpointId } });
        await db.machine.update({
            where: { id: fallback.id },
            data: {
                operationProtocolCapabilities: brokerCapabilities(fallbackEndpointId),
                operationProtocolCapabilitiesRevision: { increment: 1 },
            },
        });

        let announcePersistedProjection!: () => void;
        let releasePersistedProjection!: () => void;
        const persistedProjectionStarted = new Promise<void>((resolve) => { announcePersistedProjection = resolve; });
        const persistedProjectionReleased = new Promise<void>((resolve) => { releasePersistedProjection = resolve; });
        const persistedProjectionRace = openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async () => ({
                eligibleMachineIds: new Set([fallback.id]),
                reasons: new Map(),
            }),
            readProviderProjection: async () => {
                announcePersistedProjection();
                await persistedProjectionReleased;
                return projection;
            },
        });
        await persistedProjectionStarted;
        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { revision: { increment: 1 } },
        });
        releasePersistedProjection();
        await expect(persistedProjectionRace).resolves.toEqual({ ok: false, reasonCode: 'resource_changed' });
        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: { revision: resource.revision },
        });

        const opened = await observeAdmission(() => openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request,
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            readPoolSourceEligibility: async input => {
                eligibilityCalls.push(input);
                return {
                    eligibleMachineIds: new Set([fallback.id]),
                    reasons: new Map([[primary.id, 'model_unavailable']]),
                };
            },
            readProviderProjection: async input => {
                expect(input.brokerMachineId).toBe(fallback.id);
                return projection;
            },
        }), { account: 1, session: 1, transactions: 2 });
        if (!opened.ok) throw new Error(`expected Pool broker open: ${opened.reasonCode}`);
        expect(opened).toMatchObject({
            ok: true,
            target: { custodianAccountId: custodian.id, brokerMachineId: fallback.id, endpointId: fallbackEndpointId },
        });
        expect(eligibilityCalls).toEqual([expect.objectContaining({
            custodianAccountId: custodian.id,
            machineIds: expect.arrayContaining([primary.id, fallback.id]),
            teamId: team.id,
            resourceId: resource.id,
            resourceRevision: resource.revision,
            source,
            application,
            modelId: request.modelId,
            sourceRevision: request.sourceRevision,
            signal: expect.any(AbortSignal),
        })]);

        // Pool membership is selection input for a new open, not an ongoing ACL:
        // emptying the Pool entirely must leave this established operation — its
        // relayed requests and its renewal alike — on the exact Machine its open
        // selected, and only that Machine's own revocation may end it.
        await db.machinePoolMember.delete({ where: { poolId_machineId: { poolId: pool.id, machineId: fallback.id } } });
        await db.machinePoolMember.delete({ where: { poolId_machineId: { poolId: pool.id, machineId: primary.id } } });
        const admissionRequest: ProviderBrokerRequestAdmissionV1 = {
            v: 1,
            authority: opened.authority,
            expectedResourceRevision: resource.revision,
            sourceMemberKey: providerSourceMemberKey(source.connectionId, source.credentialSlotId),
            requestId: crypto.randomUUID(),
            requestFacts: { generation: false, routeKind: 'openai_responses', modelId: request.modelId, reasoningEffort: null },
        };
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: admissionRequest,
            observedAt: new Date('2026-09-11T10:00:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === opened.authority.payload.grantId,
        })).resolves.toMatchObject({ ok: true, brokerMachineId: fallback.id });

        const refreshed = await openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request: { ...request, refreshAuthority: opened.authority },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([fallback.id]) },
            nowMs: opened.authority.payload.expiresAt + 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            verifyRefreshAuthority: candidate => candidate.payload.grantId === opened.authority.payload.grantId,
            readPoolSourceEligibility: async () => {
                throw new Error('refresh_must_not_rerank_pool');
            },
            readProviderProjection: async input => {
                expect(input.brokerMachineId).toBe(fallback.id);
                return projection;
            },
        });
        if (!refreshed.ok) throw new Error(`expected pinned Pool broker refresh: ${refreshed.reasonCode}`);
        expect(refreshed.authority.payload.grantId).not.toBe(opened.authority.payload.grantId);
        expect(refreshed.authority.payload.expiresAt).toBeGreaterThan(opened.authority.payload.expiresAt);
        expect(refreshed.target.brokerMachineId).toBe(fallback.id);

        await db.machine.update({ where: { id: fallback.id }, data: { revokedAt: new Date() } });
        await expect(openTeamCredentialProviderBroker({
            actorAccountId: requester.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            request: { ...request, refreshAuthority: refreshed.authority },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([fallback.id]) },
            nowMs: refreshed.authority.payload.expiresAt + 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'test-home', secretKey: signingKey.secretKey },
            verifyRefreshAuthority: () => true,
            readPoolSourceEligibility: async () => {
                throw new Error('revoked refresh must not rerank pool');
            },
            readProviderProjection: async () => projection,
        })).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
        await db.machine.update({ where: { id: fallback.id }, data: { revokedAt: null } });

        // A materialized Runner keeps the exact Machine its creator reviewed
        // while renewing the same admitted resource revision.
        await db.session.update({ where: { id: session.id }, data: { primaryTeamId: team.id } });
        const refreshRunner = (
            overrides: Partial<ProviderBrokerOpenRequestV1> = {},
            authority = runnerOpen.authority,
        ) => openRunnerTeamCredentialProviderBroker({
            principal: runnerPrincipal,
            actorAccountId: requester.id,
            authentication: {
                env: process.env,
                authority: 'account_automation',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
                sessionRuntimePrincipal: runnerPrincipal,
            },
            request: { ...request, refreshAuthority: authority, ...overrides },
            initiatorPresence: { state: 'known', machineIds: new Set([worker.id]) },
            brokerPresence: { state: 'known', machineIds: new Set([primary.id, fallback.id]) },
            nowMs: authority.payload.expiresAt + 1,
            grantId: crypto.randomUUID(),
            signingKey: { keyId: 'runner-home', secretKey: signingKey.secretKey },
            verifyRefreshAuthority: candidate => verifyProviderBrokerRouteGrantSignatureV1({
                authority: candidate,
                nowMs: authority.payload.issuedAt,
                trustRoots: [{
                    keyId: 'runner-home',
                    publicKey: Buffer.from(signingKey.publicKey).toString('base64url'),
                    expiresAt: null,
                }],
            }),
            readPoolSourceEligibility: async () => {
                throw new Error('Runner refresh must retain its reviewed Machine');
            },
            readProviderProjection: async input => {
                expect(input.brokerMachineId).toBe(reviewedRunnerMachineId);
                return projection;
            },
        });
        const runnerRefreshed = await refreshRunner();
        expect(runnerRefreshed).toMatchObject({ ok: true, target: { brokerMachineId: reviewedRunnerMachineId } });
        if (!runnerRefreshed.ok) throw new Error(`expected Runner refresh: ${runnerRefreshed.reasonCode}`);
        expect(runnerRefreshed.authority.payload.grantId).not.toBe(runnerOpen.authority.payload.grantId);
        await expect(refreshRunner({}, runnerRefreshed.authority))
            .resolves.toMatchObject({ ok: true, target: { brokerMachineId: reviewedRunnerMachineId } });
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: { ...admissionRequest, authority: runnerRefreshed.authority,
                expectedResourceRevision: resource.revision, requestId: crypto.randomUUID() },
            observedAt: new Date('2026-09-11T10:01:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === runnerRefreshed.authority.payload.grantId,
        })).resolves.toMatchObject({ ok: true, brokerMachineId: reviewedRunnerMachineId });
        await expect(refreshRunner({ modelId: 'forged-model', refreshAuthority: undefined }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(refreshRunner({ sourceRevision: 'replaced-source' }))
            .resolves.toEqual({ ok: false, reasonCode: 'invalid_request' });
        await expect(refreshRunner({ application: { ...application, endpointTemplateId: 'other-endpoint' } }))
            .resolves.toEqual({ ok: false, reasonCode: 'invalid_request' });
        await db.machine.update({ where: { id: reviewedRunnerMachineId }, data: { revokedAt: new Date() } });
        await expect(refreshRunner()).resolves.toEqual(brokerUnavailable('broker_computer_unavailable'));
        await db.machine.update({ where: { id: reviewedRunnerMachineId }, data: { revokedAt: null } });
        await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(refreshRunner()).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await db.account.update({ where: { id: requester.id }, data: { tokenEpoch: requester.tokenEpoch } });

        const policyEdit = await inTx(tx => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: custodian.id,
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            patch: {
                resourceId: resource.id,
                expectedRevision: resource.revision,
                sessionUsePolicy: 'team_context_required',
            },
        }));
        if (!policyEdit.ok) throw new Error(`expected Runner policy edit: ${policyEdit.error}`);
        expect(policyEdit.revision).toBe(resource.revision + 1);
        // The revision-moved job is never renewed; its refresh is decided by the
        // Runner's open admission, which refuses the frozen selection's old revision.
        await expect(refreshRunner()).resolves.toEqual({ ok: false, reasonCode: 'resource_changed' });
        await expect(admitTeamCredentialProviderBrokerRequest({
            authenticatedBrokerAccountId: custodian.id,
            request: { ...admissionRequest, authority: runnerRefreshed.authority,
                expectedResourceRevision: policyEdit.revision, requestId: crypto.randomUUID() },
            observedAt: new Date('2026-09-11T10:01:00.000Z'),
            verifyAuthority: candidate => candidate.payload.grantId === runnerRefreshed.authority.payload.grantId,
        })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        // A new resource revision cannot replace the reviewed activation CAS.
        await expect(refreshRunner({ expectedResourceRevision: policyEdit.revision }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(refreshRunner({ refreshAuthority: undefined }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_changed' });

        const beforeDeleteChange = await db.accountChange.findFirst({
            where: { accountId: requester.id, entityId: 'teams' },
            select: { cursor: true },
        });
        const poolIo: MachineDaemonPresenceSocketServer = { in: () => ({ fetchSockets: async () => [] }) };
        await expect(deleteMachinePool({
            accountId: custodian.id,
            input: { poolId: pool.id, expectedRevision: pool.revision },
            io: poolIo,
        })).resolves.toEqual({ ok: true, value: { poolId: pool.id, deleted: true } });
        await expect(db.teamCredentialResource.findUniqueOrThrow({
            where: { id: resource.id },
            select: { brokerMachineId: true, brokerPoolId: true, revision: true },
        })).resolves.toEqual({ brokerMachineId: null, brokerPoolId: null, revision: policyEdit.revision + 1 });
        const afterDeleteChange = await db.accountChange.findFirst({
            where: { accountId: requester.id, entityId: 'teams' },
            select: { cursor: true },
        });
        // Team invalidations coalesce one entity row; another mutation must
        // advance its cursor rather than create another retained row.
        expect(afterDeleteChange?.cursor).toBeGreaterThan(beforeDeleteChange?.cursor ?? 0);
        // Deleting the Pool ends the admitted job. A request cannot learn the
        // current placement reason by supplying the latest revision.
        for (const [requestId, expectedResourceRevision] of [
            [crypto.randomUUID(), resource.revision],
            [crypto.randomUUID(), policyEdit.revision + 1],
        ] as const) {
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: custodian.id,
                request: { ...admissionRequest, requestId, expectedResourceRevision },
                observedAt: new Date('2026-09-11T10:01:00.000Z'),
                verifyAuthority: candidate => candidate.payload.grantId === opened.authority.payload.grantId,
            })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        }
    });

    it('keeps admitted broker jobs active across qualification drift while fresh opens and token revocation remain enforced', async () => {
        // The requester is a keyed Account, so it keeps a login route after it
        // removes its password through the real Account Security route below.
        const requesterSigning = tweetnacl.sign.keyPair();
        const fixture = await createBrokerFixture('requalify', {
            requesterPublicKeyHex: privacyKit.encodeHex(new Uint8Array(requesterSigning.publicKey)),
        });
        const resource = await fixture.createResource('connection-requalify');
        const session = await fixture.createSession();
        const passwordEvidence = [{ kind: 'home_method', methodId: 'email_password' }] as const;
        // Both Accounts hold a native email/password factor, so a credential
        // that authenticated with it carries current `email_password` evidence.
        const requesterEmail = `requester-${fixture.requester.id}@example.test`;
        await db.accountIdentity.create({ data: {
            accountId: fixture.requester.id, provider: 'email', providerUserId: requesterEmail, profile: {},
        } });
        await db.accountEmail.create({ data: {
            accountId: fixture.requester.id, normalizedEmail: requesterEmail, address: requesterEmail,
        } });
        const field = (length: number) => encodePasswordCredentialFieldV1(new Uint8Array(length));
        await db.accountPasswordCredential.create({ data: { accountId: fixture.requester.id, credential: {
            v: 1,
            kind: 'e2ee_password_envelope',
            authVerifier: { v: 1, hash: await hashPasswordMaterial(new Uint8Array(32)) },
            envelope: {
                v: 1,
                accountSigningPublicKey: encodePasswordCredentialFieldV1(new Uint8Array(requesterSigning.publicKey)),
                kdf: { algorithm: 'argon2id13', salt: field(16), opsLimit: 3, memLimitBytes: 67108864, outputBytes: 32 },
                cipher: { algorithm: 'aes256gcm', nonce: field(12), ciphertext: field(48) },
            },
        } } });
        await db.accountIdentity.create({ data: {
            accountId: fixture.custodian.id,
            provider: 'email',
            providerUserId: `custodian-${fixture.custodian.id}@example.test`,
            profile: {},
        } });
        await db.accountPasswordCredential.create({ data: { accountId: fixture.custodian.id, credential: {
            v: 1,
            kind: 'password_verifier',
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode('custodian password factor')) },
        } } });
        // The requester's password-authenticated credential, and the evidence
        // the Home verified on it.
        const requesterToken = await auth.createToken(fixture.requester.id, undefined, { signIn: 'new',
            kind: 'account',
            authority: 'present_user',
            authenticationEvidence: [...passwordEvidence],
        });
        const withPassword = {
            env: process.env,
            authority: 'present_user',
            authenticationEvidence: passwordEvidence,
        } as const;
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);

        // Two credentials of the same Account open two operations while the
        // Team still inherits the Home's methods.
        const unqualifiedOpen = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        const qualifiedOpen = await fixture.open({ resource, sessionId: session.id, authentication: withPassword });
        if (!unqualifiedOpen.ok || !qualifiedOpen.ok) throw new Error('expected both broker opens');
        expect(unqualifiedOpen.authority.payload.verifiedCredentialEvidence).toBeUndefined();
        expect(qualifiedOpen.authority.payload.verifiedCredentialEvidence).toEqual({
            v: 1,
            evidence: passwordEvidence,
        });
        const usage = () => db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } });
        await expect(fixture.admit({ authority: unqualifiedOpen.authority, resource, requestId: 'unqualified-1' }))
            .resolves.toMatchObject({ ok: true, operation: { kind: 'session', sessionId: session.id } });
        await expect(fixture.admit({ authority: qualifiedOpen.authority, resource, requestId: 'qualified-1' }))
            .resolves.toMatchObject({ ok: true, operation: { kind: 'session', sessionId: session.id } });
        expect(await usage()).toBe(2);

        // The Team owner restricts the Team to email/password through the real
        // Team policy owner. Existing jobs consume their signed admission;
        // this changed qualification applies to fresh opens, not another
        // permission evaluation for each request of an admitted job.
        await expect(inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: fixture.custodian.id,
            teamId: fixture.team.id,
            previousAuthenticationPolicy: null,
            authenticationPolicy: {
                v: 1,
                mode: 'restricted',
                accepted: [{ kind: 'home_method', methodId: 'email_password' }],
            },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [...passwordEvidence] },
        }))).resolves.toMatchObject({ ok: true });
        await expect(fixture.admit({ authority: unqualifiedOpen.authority, resource, requestId: 'unqualified-2' }))
            .resolves.toMatchObject({ ok: true });
        await expect(fixture.catalog({ authority: unqualifiedOpen.authority, resource }))
            .resolves.toEqual({ ok: true });
        await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION,
            refreshAuthority: unqualifiedOpen.authority })).resolves.toMatchObject({ ok: true });
        await expect(fixture.admit({ authority: qualifiedOpen.authority, resource, requestId: 'qualified-2' }))
            .resolves.toMatchObject({ ok: true });
        await expect(fixture.catalog({ authority: qualifiedOpen.authority, resource }))
            .resolves.toEqual({ ok: true });
        expect(await usage()).toBe(4);

        // The requester removes the qualifying password factor through the
        // real Account Security route. Qualification is decided at admission,
        // so the admitted route runs on, while the next admission with that
        // credential (fresh open or turn) is refused. Transport renewal keeps
        // the admitted job and does not re-qualify that factor.
        const challenge = await issuePasswordMutationKeyChallengeV1({ env: process.env, mutation: {
            v: 1, action: 'remove', accountId: fixture.requester.id, expectedCredentialRevision: 1,
            normalizedNativeEmail: requesterEmail, newCredentialDigest: null,
        } });
        if (!challenge) throw new Error('password mutation challenge unavailable');
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        emailPasswordAuthMethodModule.registerRoutes(app);
        await app.ready();
        const originalHomePolicy = await db.homeGovernancePolicy.findUnique({ where: { id: HOME_GOVERNANCE_POLICY_ID } });
        const homePolicy = { v: 1, enabledMethodIds: ['email_password', 'key_challenge'] };
        const passwordOnlyPolicy = {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'email_password' }],
        } as const;
        try {
            await db.homeGovernancePolicy.upsert({
                where: { id: HOME_GOVERNANCE_POLICY_ID },
                create: { id: HOME_GOVERNANCE_POLICY_ID, authenticationPolicy: homePolicy },
                update: { authenticationPolicy: homePolicy },
            });
            const remove = () => app.inject({
                method: 'POST',
                url: '/v1/account/password/remove',
                headers: { authorization: `Bearer ${requesterToken}` },
                payload: {
                    v: 1,
                    kind: 'e2ee',
                    expectedCredentialRevision: 1,
                    proof: {
                        challengeId: challenge.challengeId,
                        publicKey: encodePasswordCredentialFieldV1(new Uint8Array(requesterSigning.publicKey)),
                        signature: encodePasswordCredentialFieldV1(new Uint8Array(tweetnacl.sign.detached(
                            createPasswordMutationChallengeSigningInputV1(challenge),
                            requesterSigning.secretKey,
                        ))),
                    },
                },
            });
            const lastMethod = await remove();
            expect(lastMethod.statusCode, lastMethod.body).toBe(409);
            expect(lastMethod.json()).toEqual({ error: 'last_login_method' });
            await expect(db.accountPasswordCredential.count({ where: { accountId: fixture.requester.id } })).resolves.toBe(1);

            await expect(inTx(tx => setTeamPolicyInTx(tx, {
                actorAccountId: fixture.custodian.id,
                teamId: fixture.team.id,
                previousAuthenticationPolicy: { ...passwordOnlyPolicy, accepted: [...passwordOnlyPolicy.accepted] },
                authenticationPolicy: {
                    ...passwordOnlyPolicy,
                    accepted: [...passwordOnlyPolicy.accepted, { kind: 'home_method', methodId: 'key_challenge' }],
                },
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [...passwordEvidence] },
            }))).resolves.toMatchObject({ ok: true });
            const removed = await remove();
            expect(removed.statusCode, removed.body).toBe(200);
        } finally {
            await app.close();
            if (originalHomePolicy) {
                await db.homeGovernancePolicy.update({
                    where: { id: HOME_GOVERNANCE_POLICY_ID },
                    data: { authenticationPolicy: originalHomePolicy.authenticationPolicy ?? Prisma.DbNull },
                });
            } else {
                await db.homeGovernancePolicy.delete({ where: { id: HOME_GOVERNANCE_POLICY_ID } });
            }
        }
        await expect(fixture.admit({ authority: qualifiedOpen.authority, resource, requestId: 'qualified-3' }))
            .resolves.toMatchObject({ ok: true });
        await expect(fixture.catalog({ authority: qualifiedOpen.authority, resource }))
            .resolves.toEqual({ ok: true });
        await expect(fixture.open({ resource, sessionId: session.id, authentication: withPassword }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(fixture.open({ resource, sessionId: session.id, authentication: withPassword,
            refreshAuthority: qualifiedOpen.authority })).resolves.toMatchObject({ ok: true });
        expect(await usage()).toBe(5);

        // Revoking the credential itself (sign out everywhere through the real
        // auth owner) ends the admitted route on its next request and at the
        // retained check, before any usage is recorded.
        await auth.signOutEverywhere(fixture.requester.id);
        await expect(fixture.admit({ authority: qualifiedOpen.authority, resource, requestId: 'qualified-4' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(fixture.catalog({ authority: qualifiedOpen.authority, resource }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await usage()).toBe(5);
    });

    it.each(['provider_connection', 'qualified_connected_account'] as const)(
        'admits a %s broker job once at its open and serves each later request through the active-job lookup only', async sourceKind => {
        // Owner rulings 10-29/10-30: check once at admission; each later call
        // is a cheap "this admitted job is still active" lookup. Revocation
        // withdraws the custodian's route (the Team-change wake below), so the
        // NEXT request cannot reach the source; the Home does not re-run the
        // requester's permission evaluation per model request.
        const application = sourceKind === 'qualified_connected_account' ? {
            ...FIXTURE_APPLICATION,
            implementationIdentity: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' },
            endpointTemplateId: 'vercel-responses',
        } : FIXTURE_APPLICATION;
        const fixture = await createBrokerFixture(`admitted-job-${sourceKind}`, { application });
        const initial = await fixture.createResource('connection-admitted-job');
        let resource = initial;
        let sourceMemberKey = providerSourceMemberKey('connection-admitted-job', 'apiKey');
        if (sourceKind === 'qualified_connected_account') {
            const service = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' };
            const ref = { service, accountId: 'admitted-job-source' };
            const credential = await db.serviceAccountToken.create({ data: {
                accountId: fixture.custodian.id,
                ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'oauth' }),
                token: Buffer.from('constructed-private-token'),
                metadata: { v: 4, storage: 'stored_envelope_v1', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', values: {} },
            } });
            resource = await db.teamCredentialResource.update({ where: { id: initial.id }, data: {
                sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                    credentialIncarnation: credential.id,
                    providerPurpose: { consumer: application.implementationIdentity, purpose: 'model-inference' },
                }),
            } });
            sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({
                kind: 'connected_account', service, connectedAccountId: ref.accountId,
            });
        }
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const statements: string[] = [];
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        const original = db.$transaction;
        // Observe the native DB transport; every admission owner and query stays real.
        db.$transaction = new Proxy(original, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
        // Tables only the requester-permission evaluation reads: credential
        // grants, the Session-binding witness, Machine access and the
        // broker/initiator Machine endpoints. (Team/TeamMembership are also read
        // by the usage-change publication to the Team's administrators, an
        // accounting effect every admitted request keeps.)
        const authorityTables = /["`](TeamGroupMembership|TeamCredentialMemberGrant|TeamCredentialGroupGrant|SessionTeamCredentialBinding|Machine|AccessKey|MachineGrant)["`]/;
        const authorityReads = async <T>(run: () => Promise<T>) => {
            statements.length = 0;
            const result = await run();
            const selects = statements.filter(sql => /^\s*SELECT/i.test(sql));
            return { result, reads: selects.filter(sql => authorityTables.test(sql)).length,
                activeJobReads: selects.filter(sql => /JOIN "TeamCredentialResource" r\b/.test(sql)
                    && /JOIN "Session" s\b/.test(sql)).length,
                policyReads: selects.filter(sql => sql.includes('"requestPolicyJson"')).length,
                statements: statements.length };
        };
        try {
            const opened = await authorityReads(() => fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }));
            if (!opened.result.ok) throw new Error(`expected the broker open to succeed: ${opened.result.reasonCode}`);
            const authority = opened.result.authority;
            // The open is the job's one admission.
            expect(opened.reads).toBeGreaterThan(0);
            const usage = () => db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } });
            const perRequest = [];
            for (const requestId of ['job-1', 'job-2', 'job-3']) {
                const { result, ...counts } = await authorityReads(() => fixture.admit({ authority, resource, sourceMemberKey, requestId }));
                expect(result).toMatchObject({ ok: true, operation: { kind: 'session', sessionId: session.id } });
                expect(counts).toMatchObject({ activeJobReads: 1, reads: 0, policyReads: 0 });
                perRequest.push(counts);
            }
            console.info('BROKER_ADMISSION_AUTHORITY_READS', JSON.stringify({ open: opened.reads, openStatements: opened.statements, perRequest }));
            expect(await usage()).toBe(3);

            // The per-request protocol check rejects mismatched facts before the active-job lookup or usage.
            const wrongRoute = await authorityReads(() => admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: fixture.custodian.id,
                request: { v: 1, authority, expectedResourceRevision: resource.revision,
                    sourceMemberKey, requestId: 'admitted-job-wrong-route',
                    requestFacts: { generation: true, routeKind: 'anthropic_messages', modelId: 'model-1', reasoningEffort: null } },
                observedAt: new Date(),
                verifyAuthority: () => true,
            }));
            expect(wrongRoute).toMatchObject({ result: { ok: false, reasonCode: 'invalid_request' },
                activeJobReads: 0, reads: 0, policyReads: 0 });
            expect(await usage()).toBe(3);

            // The wrong Account and a foreign Home signature are refused.
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: fixture.requester.id,
                request: { v: 1, authority, expectedResourceRevision: resource.revision,
                    sourceMemberKey, requestId: 'admitted-job-wrong-account',
                    requestFacts: { generation: false, routeKind: 'openai_responses', modelId: 'model-1', reasoningEffort: null } },
                observedAt: new Date(),
                verifyAuthority: () => true,
            })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
            await expect(admitTeamCredentialProviderBrokerRequest({
                authenticatedBrokerAccountId: fixture.custodian.id,
                request: { v: 1, authority, expectedResourceRevision: resource.revision,
                    sourceMemberKey, requestId: 'admitted-job-foreign-home',
                    requestFacts: { generation: false, routeKind: 'openai_responses', modelId: 'model-1', reasoningEffort: null } },
                observedAt: new Date(),
                verifyAuthority: () => false,
            })).resolves.toEqual({ ok: false, reasonCode: 'invalid_request' });

            // The custodian revokes the member through the real audience owner.
            // That write advances the job's resource revision and wakes the
            // custodian; catalog/request activity and fresh opens refuse it.
            const custodianSeq = async () => (await db.account.findUniqueOrThrow({ where: { id: fixture.custodian.id }, select: { seq: true } })).seq;
            const seqBefore = await custodianSeq();
            await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: fixture.custodian.id,
                input: { resourceId: resource.id, expectedRevision: resource.revision,
                    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [] },
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            }))).resolves.toMatchObject({ ok: true });
            expect(await custodianSeq()).toBeGreaterThan(seqBefore);
            const current = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
            await expect(fixture.catalog({ authority, resource: current })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            await expect(fixture.open({ resource: current, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
                .resolves.toMatchObject({ ok: false });
            await expect(fixture.admit({ authority, resource: current, sourceMemberKey, requestId: 'job-after-audience-withdrawal' }))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
            expect(await usage()).toBe(3);

            // A withdrawn resource ends the admitted job on its next request.
            await expect(inTx(tx => deleteTeamCredentialResourceInTx(tx, {
                actorAccountId: fixture.custodian.id, resourceId: resource.id, expectedRevision: current.revision,
                authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            }))).resolves.toEqual({ ok: true });
            await expect(fixture.admit({ authority, resource: current, sourceMemberKey, requestId: 'job-after-delete' }))
                .resolves.toMatchObject({ ok: false });
            expect(await usage()).toBe(3);
        } finally {
            db.$transaction = original;
            await client.$disconnect();
        }
    });

    it('decides a refresh whose job the resource moved past through the open admission: withdrawal refuses, restoration re-admits', async () => {
        // A Session tunnel refreshes its signed job before each carrier stream,
        // so that refresh is the consumer's next admission boundary. A job the
        // resource revision moved past is over; the ordinary open admission
        // decides the refresh against the current grant for the same requester.
        const fixture = await createBrokerFixture('restore-admission');
        const resource = await fixture.createResource('connection-restore-admission');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const member = await db.teamMembership.findFirstOrThrow({
            where: { teamId: fixture.team.id, accountId: fixture.requester.id }, select: { id: true } });
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
        const refresh = (
            current: Readonly<{ id: string; revision: number; sourceBindingJson: string }>,
            refreshAuthority = opened.authority,
        ) => fixture.open({ resource: current, sessionId: session.id, authentication: TEST_AUTHENTICATION, refreshAuthority });
        const setAudience = async (expectedRevision: number, granted: boolean) => await inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            input: { resourceId: resource.id, expectedRevision, allMembersAllowedRoutes: null, groupGrants: [],
                memberGrants: granted ? [{ teamMembershipId: member.id, allowedRoutes: ['brokered'] }] : [] },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }));
        const usage = () => db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } });

        // Control: an unchanged resource renews the same admitted job.
        const renewed = await refresh(resource);
        expect(renewed).toMatchObject({ ok: true });
        if (!renewed.ok) return;
        expect(renewed.authority.payload.brokerPlacementFingerprint).toBe(opened.authority.payload.brokerPlacementFingerprint);

        // Withdrawal ends the job at its next request and refuses the next
        // refresh as the withdrawal it is, not as a stale operation.
        await expect(setAudience(resource.revision, false)).resolves.toMatchObject({ ok: true });
        const withdrawn = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        await expect(fixture.admit({ authority: opened.authority, resource: withdrawn, requestId: 'after-withdrawal' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(refresh(resource)).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
        await expect(refresh(withdrawn)).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
        await expect(refresh(resource, {
            ...opened.authority,
            payload: { ...opened.authority.payload, grantId: crypto.randomUUID() },
        })).resolves.toEqual({ ok: false, reasonCode: 'invalid_request' });
        await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });

        const setEnabled = (expectedRevision: number, enabled: boolean) => inTx(tx => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
            patch: { resourceId: resource.id, expectedRevision, enabled },
        }));
        await expect(setEnabled(withdrawn.revision, false)).resolves.toMatchObject({ ok: true });
        const disabled = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        await expect(fixture.admit({ authority: opened.authority, resource: disabled, requestId: 'after-withdrawal-and-disable' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(refresh(disabled)).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
        await expect(fixture.open({ resource: disabled, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
            .resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        await expect(setEnabled(disabled.revision, true)).resolves.toMatchObject({ ok: true });
        const enabled = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });

        // The idle Session still has its original selection revision after
        // the custodian's writes. The current grant permits that model again.
        await expect(setAudience(enabled.revision, true)).resolves.toMatchObject({ ok: true });
        const restored = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        expect(restored.revision).toBe(enabled.revision + 1);
        const readmitted = await refresh(resource);
        expect(readmitted).toMatchObject({ ok: true });
        if (!readmitted.ok) return;
        expect(readmitted.authority.payload.brokerPlacementFingerprint)
            .not.toBe(opened.authority.payload.brokerPlacementFingerprint);
        const usageBefore = await usage();
        await expect(fixture.admit({ authority: readmitted.authority, resource: restored, requestId: 'after-restore' }))
            .resolves.toMatchObject({ ok: true, operation: { kind: 'session', sessionId: session.id } });
        // The superseded job stays over.
        await expect(fixture.admit({ authority: opened.authority, resource: restored, requestId: 'old-job-after-restore' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        expect(await usage()).toBe(usageBefore + 1);

        await db.teamCredentialResource.update({
            where: { id: resource.id },
            data: {
                revision: { increment: 1 },
                requestPolicyJson: JSON.stringify({ allowedModelIds: ['model-2'], allowedProtocolKinds: null, reasoningEffort: null }),
            },
        });
        await expect(refresh(resource, readmitted.authority)).resolves.toEqual({ ok: false, reasonCode: 'model_not_allowed' });
    });

    it.each(['all-members', 'group-derived'] as const)(
        'withdraws a %s broker job when its Team membership is removed', async audience => {
        const fixture = await createBrokerFixture(`${audience}-withdrawal`);
        const created = await fixture.createResource(`connection-${audience}-withdrawal`);
        const member = await db.teamMembership.findFirstOrThrow({
            where: { teamId: fixture.team.id, accountId: fixture.requester.id }, select: { id: true },
        });
        await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: created.id } });
        if (audience === 'all-members') {
            await db.teamCredentialResource.update({
                where: { id: created.id }, data: { allMembersDeliveryMode: 'brokered' },
            });
        } else {
            const group = await db.teamGroup.create({ data: {
                teamId: fixture.team.id, name: 'Broker group',
            } });
            await db.teamGroupMembership.create({ data: {
                teamId: fixture.team.id, teamGroupId: group.id,
                teamMembershipId: member.id, nativeContribution: true,
            } });
            await db.teamCredentialGroupGrant.create({ data: {
                resourceId: created.id, teamGroupId: group.id, deliveryMode: 'brokered',
            } });
        }
        const resource = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: created.id } });
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'before-withdrawal' }))
            .resolves.toMatchObject({ ok: true });
        await inTx(async tx => {
            await revokeTeamCredentialAudienceForMembershipInTx(tx, {
                teamId: fixture.team.id, teamMembershipId: member.id, accountId: fixture.requester.id,
                actor: { kind: 'account', accountId: fixture.custodian.id },
            });
            await tx.teamMembership.delete({ where: { id: member.id } });
        });
        const current = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        expect(current.revision).toBe(resource.revision + 1);
        await expect(fixture.admit({ authority: opened.authority, resource: current, requestId: 'after-withdrawal' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        },
    );

    it.each(['last group contribution', 'group archive', 'Team archive'] as const)(
        'ends an admitted broker job after %s', async withdrawal => {
            const fixture = await createBrokerFixture(`withdraw-${withdrawal.replaceAll(' ', '-')}`);
            const created = await fixture.createResource(`connection-${withdrawal.replaceAll(' ', '-')}`);
            const membership = await db.teamMembership.findFirstOrThrow({
                where: { teamId: fixture.team.id, accountId: fixture.requester.id }, select: { id: true },
            });
            const group = withdrawal === 'Team archive' ? null : await db.teamGroup.create({ data: {
                teamId: fixture.team.id, name: `Group ${withdrawal}`,
            } });
            if (group) {
                await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: created.id } });
                await db.teamGroupMembership.create({ data: {
                    teamId: fixture.team.id, teamGroupId: group.id,
                    teamMembershipId: membership.id, nativeContribution: true,
                } });
                await db.teamCredentialGroupGrant.create({ data: {
                    resourceId: created.id, teamGroupId: group.id, deliveryMode: 'brokered',
                } });
            }
            const resource = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: created.id } });
            const session = await fixture.createSession();
            await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
            const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
            if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
            await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'before-withdrawal' }))
                .resolves.toMatchObject({ ok: true });

            if (withdrawal === 'last group contribution' && group) {
                await expect(inTx(tx => applyTeamGroupContributionInTx(tx, {
                    teamId: fixture.team.id, teamGroupId: group.id, teamMembershipId: membership.id,
                    contribution: { kind: 'native' }, desired: 'absent', historyAccess: 'from_membership',
                }))).resolves.toMatchObject({ outcome: 'removed' });
            } else if (withdrawal === 'group archive' && group) {
                await expect(inTx(tx => archiveTeamGroupForActorInTx(tx, {
                    teamId: fixture.team.id, actorAccountId: fixture.custodian.id, groupId: group.id,
                    authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
                }))).resolves.toMatchObject({ ok: true });
            } else {
                await expect(inTx(tx => archiveTeamInTx(tx, {
                    teamId: fixture.team.id, actorAccountId: fixture.custodian.id,
                    authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
                }))).resolves.toMatchObject({ ok: true });
            }
            const current = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
            expect(current.revision).toBe(resource.revision + 1);
            await expect(fixture.admit({ authority: opened.authority, resource: current, requestId: 'after-withdrawal' }))
                .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        },
    );

    it.each(['session', 'execution_run'] as const)('uses the upstream broker for a %s requester when a borrowed Pool member changes', async kind => {
        const fixture = await createBrokerFixture(`borrowed-pool-${kind}`);
        const sourceOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const upstreamTeam = await db.team.create({ data: { name: 'Borrowed pool upstream' } });
        await db.teamMembership.create({ data: { teamId: upstreamTeam.id, accountId: sourceOwner.id, role: 'owner' } });
        const borrower = await db.teamMembership.create({ data: { teamId: upstreamTeam.id,
            accountId: fixture.custodian.id, role: 'member' } });
        const upstreamBroker = await db.machine.create({ data: {
            id: `upstream-machine-${sourceOwner.id}`, accountId: sourceOwner.id, metadata: '{}', kind: 'persistent', active: true,
            operationProtocolCapabilities: {
                providerBrokerIngress: { protocolVersions: [1] },
                irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) },
            }, operationProtocolCapabilitiesRevision: 1,
        } });
        const upstreamPlacementPool = kind === 'execution_run' ? await db.machinePool.create({ data: {
            id: crypto.randomUUID(), accountId: sourceOwner.id, name: 'Upstream placements',
            members: { create: { machineId: upstreamBroker.id, priorityTier: 0, enabled: true } },
        } }) : null;
        const service = { pluginId: 'example.connected-accounts', localId: 'service' };
        const metadata = { v: 4, storage: 'stored_envelope_v1', credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', values: {} };
        const credential = async (accountId: string, localId: string) => {
            const ref = { service, accountId: localId };
            const token = await db.serviceAccountToken.create({ data: {
                accountId, ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'device' }),
                token: Buffer.from('constructed-private-token'), metadata,
            } });
            return { ref, token };
        };
        const own = await credential(fixture.custodian.id, 'pool-owned-leaf');
        const borrowed = await credential(sourceOwner.id, 'upstream-borrowed-leaf');
        const upstream = await db.teamCredentialResource.create({ data: {
            teamId: upstreamTeam.id, custodianAccountId: sourceOwner.id, displayName: 'Upstream', enabled: true,
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            ...(upstreamPlacementPool ? { brokerPoolId: upstreamPlacementPool.id } : { brokerMachineId: upstreamBroker.id }),
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_account',
                target: { kind: 'account', account: borrowed.ref }, credentialIncarnation: borrowed.token.id }),
            memberGrants: { create: { teamMembershipId: borrower.id, deliveryMode: 'brokered' } },
        } });
        const groupId = 'mixed-borrowed-pool';
        const digests = { qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }) };
        const group = await db.connectedServiceAuthGroup.create({ data: { accountId: fixture.custodian.id, ...digests,
            servicePluginId: service.pluginId, serviceLocalId: service.localId, groupId, policyJson: '{}',
            activeConnectedAccountId: own.ref.accountId } });
        await db.connectedServiceAuthGroupMember.create({ data: { accountId: fixture.custodian.id, ...digests,
            groupDbId: group.id, credentialId: own.token.id,
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(own.ref) } });
        const shared = await fixture.createResource('mixed-borrowed-pool');
        const pool = await db.teamCredentialResource.update({ where: { id: shared.id }, data: {
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_pool', target: { kind: 'group', service, groupId },
                poolIncarnation: group.id }),
        } });
        const session = kind === 'session' ? await fixture.createSession() : null;
        if (session) {
            await fixture.selectForSession(session.id, pool, TEST_AUTHENTICATION);
        }
        const consumer = session ? { kind: 'session' as const, sessionId: session.id }
            : { kind: 'execution_run' as const, executionRunId: 'detached-borrowed-pool-run' };
        const resolveExecutionRunCurrentness: NonNullable<OpenInput['resolveExecutionRunCurrentness']> = async input => {
            expect(input.requestingAccountId).toBe(fixture.requester.id);
            expect(input.workerMachineId).toBe(fixture.worker.id);
            return {
                ok: true, parentSessionId: null, occurrenceId: 'detached-borrowed-pool-occurrence',
                intent: 'agent', runtimeState: 'active_turn', activeTurnId: 'borrowed-pool-turn',
                teamCredentialProviderModel: { resourceId: pool.id, deliveryMode: 'brokered' },
            };
        };
        const open = async (extra: Pick<Parameters<typeof fixture.open>[0], 'poolMember' | 'readProviderProjection' | 'readCurrentPresence' | 'readPoolSourceEligibility'> = {}) =>
            await fixture.open({ resource: pool, consumer, authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness, ...extra });
        const poolOpen = await open();
        if (!poolOpen.ok) throw new Error(`expected pool open: ${poolOpen.reasonCode}`);
        await expect(fixture.admit({ authority: poolOpen.authority, resource: pool, requestId: 'owned-before-switch', resolveExecutionRunCurrentness,
            sourceMemberKey: computeTeamCredentialSourceMemberKeyV1({ kind: 'connected_account', service, connectedAccountId: own.ref.accountId }),
        })).resolves.toMatchObject({ ok: true, quotaVisible: false });
        const member = await db.connectedServiceAuthGroupMember.create({ data: { accountId: fixture.custodian.id, ...digests,
            groupDbId: group.id, teamCredentialResourceId: upstream.id } });
        await db.connectedServiceAuthGroup.update({ where: { id: group.id }, data: {
            activeConnectedAccountId: null, activeTeamCredentialMemberKey: member.id,
        } });
        const route = async (requestId: string, memberKey = member.id) => {
            const admitted = await fixture.admit({ authority: poolOpen.authority, resource: pool, requestId, generation: true, sourceMemberKey: memberKey, resolveExecutionRunCurrentness });
            if (!admitted.ok || !admitted.usageEventId) throw new Error('expected shared pool admission');
            return admitted.usageEventId;
        };
        let upstreamProjections = 0;
        const reopen = async (usageEventId: string, resourceId = upstream.id, connectedAccountId = borrowed.ref.accountId) => await open({
            poolMember: { authority: poolOpen.authority, usageEventId },
            async readPoolSourceEligibility(eligibility) {
                expect(eligibility).toMatchObject({ resourceId, modelId: 'model-1', application: poolOpen.authority.payload.application });
                expect(eligibility.sourceRevision).toBeUndefined();
                return { eligibleMachineIds: new Set([upstreamBroker.id]), reasons: new Map() };
            },
            async readProviderProjection({ custodianAccountId }) {
                expect(custodianAccountId).toBe(sourceOwner.id);
                upstreamProjections += 1;
                return fixtureProviderProjection(connectedAccountId, ['model-1', 'model-2']);
            },
            async readCurrentPresence({ initiatorAccountId, brokerAccountId }) {
                expect(initiatorAccountId).toBe(fixture.requester.id);
                expect(brokerAccountId).toBe(sourceOwner.id);
                return {
                    initiatorPresence: { state: 'partial', machineIds: new Set([fixture.worker.id]) },
                    brokerPresence: { state: 'partial', machineIds: new Set([upstreamBroker.id]) },
                };
            },
        });
        const inaccessible = await reopen(await route('borrowed-without-access'));
        expect(inaccessible).toEqual({ ok: false, reasonCode: 'access_removed' });
        await db.teamCredentialResource.update({ where: { id: upstream.id }, data: {
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'provider_connection', connectionId: 'private-replacement',
                connectionSecurityFingerprint: 'replacement-fingerprint', credentialSlotId: 'apiKey' }),
        } });
        await expect(reopen(await route('borrowed-without-access-after-source-change'))).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
        await db.teamCredentialResource.update({ where: { id: upstream.id }, data: { sourceBindingJson: upstream.sourceBindingJson } });
        expect(upstreamProjections).toBe(0);
        const recipient = await db.teamMembership.create({ data: { teamId: upstreamTeam.id,
            accountId: fixture.requester.id, role: 'member' } });
        await db.teamCredentialResource.update({ where: { id: upstream.id }, data: {
            memberGrants: { create: { teamMembershipId: recipient.id, deliveryMode: 'brokered' } },
        } });
        await db.teamCredentialUsageLimit.create({ data: {
            resourceId: upstream.id, subjectKind: 'team_member', subjectId: fixture.requester.id,
            period: 'day', metric: 'inference_requests', maximum: '1', createdAt: new Date('2026-09-23T09:00:00Z'),
        } });
        if (session) await expect(applySessionTurnMutation({ actorUserId: fixture.requester.id, authentication: TEST_AUTHENTICATION,
            mutation: { v: 1, sessionId: session.id, mutationId: 'begin-borrowed-pool-turn', turnId: 'borrowed-pool-turn',
                action: 'begin', observedAt: 1 } })).resolves.toMatchObject({ ok: true, didApply: true });
        const firstReceipt = await route('borrowed-with-access');
        const opened = await reopen(firstReceipt);
        if (!opened.ok) throw new Error(`expected requester upstream open: ${opened.reasonCode}`);
        expect(opened.authority.payload).toMatchObject({ resourceId: upstream.id, poolRequest: { resourceId: pool.id, usageEventId: firstReceipt },
            initiator: { accountId: fixture.requester.id }, consumer: poolOpen.authority.payload.consumer });
        const admit = (authority: SignedProviderBrokerModelRouteGrantV1, requestId: string) => fixture.admit({ authority, resource: upstream,
            requestId, generation: true, brokerAccountId: sourceOwner.id, resolveExecutionRunCurrentness,
            sourceMemberKey: computeTeamCredentialSourceMemberKeyV1({ kind: 'connected_account', service,
                connectedAccountId: borrowed.ref.accountId }),
        });
        await expect(admit(opened.authority, 'borrowed-accepted')).resolves.toMatchObject({ ok: true, resourceId: upstream.id, quotaVisible: false });
        await expect(admit(opened.authority, 'borrowed-replay')).resolves.toMatchObject({ ok: false, reasonCode: 'duplicate_request' });
        const secondOpen = await reopen(await route('borrowed-over-limit'));
        if (!secondOpen.ok) throw new Error(`expected next upstream open: ${secondOpen.reasonCode}`);
        await expect(admit(secondOpen.authority, 'borrowed-over-limit')).resolves.toMatchObject({ ok: false, reasonCode: 'team_credential_usage_limit' });
        expect(await db.usageEvent.findMany({ where: { teamCredentialResourceId: upstream.id },
            select: { teamCredentialActorAccountId: true, teamCredentialResourceId: true, sessionId: true, executionRunId: true, turnId: true } })).toEqual([
            { teamCredentialActorAccountId: fixture.requester.id, teamCredentialResourceId: upstream.id, sessionId: session?.id ?? null,
                executionRunId: consumer.kind === 'execution_run' ? consumer.executionRunId : null, turnId: 'borrowed-pool-turn' },
        ]);
        await db.teamCredentialResource.update({ where: { id: upstream.id }, data: { enabled: false } });
        const withdrawnReceipt = await route('borrowed-while-disabled');
        await expect(reopen(withdrawnReceipt)).resolves.toEqual({ ok: false, reasonCode: 'disabled' });

        const next = await credential(sourceOwner.id, 'upstream-surviving-leaf');
        const survivor = await db.teamCredentialResource.create({ data: {
            teamId: upstreamTeam.id, custodianAccountId: sourceOwner.id, displayName: 'Surviving source', enabled: true,
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            ...(upstreamPlacementPool ? { brokerPoolId: upstreamPlacementPool.id } : { brokerMachineId: upstreamBroker.id }),
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_account',
                target: { kind: 'account', account: next.ref }, credentialIncarnation: next.token.id }),
            memberGrants: { create: [borrower.id, recipient.id].map(teamMembershipId => ({ teamMembershipId, deliveryMode: 'brokered' })) },
        } });
        const survivorMember = await db.connectedServiceAuthGroupMember.create({ data: {
            accountId: fixture.custodian.id, ...digests, groupDbId: group.id,
            teamCredentialResourceId: survivor.id, priority: 0,
        } });
        const withdrawn = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: upstream.id } });
        await withAuthenticatedTestApp(registerTeamCredentialResourceRoutes, async app => {
            const response = await app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('teams.credentials.delete', 'POST'),
                headers: { 'x-test-user-id': sourceOwner.id },
                payload: { resourceId: upstream.id, expectedRevision: withdrawn.revision },
            });
            expect(response.statusCode, response.body).toBe(200);
        });
        expect(await db.connectedServiceAuthGroup.findUnique({ where: { id: group.id } }))
            .toMatchObject({ activeTeamCredentialMemberKey: member.id });
        await expect(reopen(withdrawnReceipt)).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
        const survivorReceipt = await route('borrowed-survivor', survivorMember.id);
        await expect(reopen(survivorReceipt, survivor.id, next.ref.accountId)).resolves.toMatchObject({
            ok: true, authority: { payload: { resourceId: survivor.id,
                poolRequest: { resourceId: pool.id, usageEventId: survivorReceipt },
                initiator: { accountId: fixture.requester.id } } },
        });
    });

    it('ends an admitted broker job when its Team membership is suspended', async () => {
        const fixture = await createBrokerFixture('suspended-member');
        const resource = await fixture.createResource('connection-suspended-member');
        const membership = await db.teamMembership.findFirstOrThrow({
            where: { teamId: fixture.team.id, accountId: fixture.requester.id }, select: { id: true },
        });
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
        await inTx(tx => setTeamMembershipStatusInTx(tx, {
            teamId: fixture.team.id, membershipId: membership.id,
            accountId: fixture.requester.id, status: 'suspended',
        }));
        const current = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
        expect(current.revision).toBe(resource.revision + 1);
        await expect(fixture.admit({ authority: opened.authority, resource: current, requestId: 'after-suspension' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
    });

    it.each(['deleted', 'disabled'] as const)('ends an active broker job when its credential resource is %s', async change => {
        // The composed TH.J3 journey owns limit edits and member withdrawal.
        // Keep deletion independent: this job has not already been withdrawn.
        const fixture = await createBrokerFixture('active-resource-delete');
        const resource = await fixture.createResource('connection-active-resource-delete');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'before-delete' }))
            .resolves.toMatchObject({ ok: true });
        const usage = () => db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } });
        const usageBefore = await usage();
        const refresh = () => fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION,
            refreshAuthority: opened.authority });
        await expect(refresh()).resolves.toMatchObject({ ok: true });
        const authentication = { authenticationAuthority: 'present_user', authenticationEvidence: [] } as const;
        const changeResource = change === 'deleted'
            ? inTx(tx => deleteTeamCredentialResourceInTx(tx, {
                actorAccountId: fixture.custodian.id, resourceId: resource.id, expectedRevision: resource.revision, authentication,
            }))
            : inTx(tx => updateTeamCredentialResourceInTx(tx, { actorAccountId: fixture.custodian.id, authentication,
                patch: { resourceId: resource.id, expectedRevision: resource.revision, enabled: false },
            }));
        await expect(changeResource).resolves.toMatchObject({ ok: true });
        const reasonCode = change === 'deleted' ? 'resource_forbidden' : 'disabled';
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'after-resource-change' }))
            .resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(refresh()).resolves.toEqual({ ok: false, reasonCode });
        expect(await usage()).toBe(usageBefore);
    });

    it('serves each request of an admitted turn with one active-job read and accounting, independent of source and roster', async () => {
        // Route row 17 (P15 + P7): the per-request work is the admitted job's
        // own liveness (signed credential, resource, Session turn) plus the
        // usage fact and limits. Source and member currentness are not re-read
        // per request: a changed source withdraws the route through the
        // custodian's retained check and re-admits at the next acquisition.
        const fixture = await createBrokerFixture('active-job-reads');
        const service = { pluginId: 'example.connected-accounts', localId: 'service' };
        const ref = { service, accountId: 'active-job-source' };
        const metadata = { v: 4, storage: 'stored_envelope_v1', credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', values: {} };
        const credential = await db.serviceAccountToken.create({ data: {
            accountId: fixture.custodian.id, ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'device' }),
            token: Buffer.from('constructed-private-token'), metadata,
        } });
        const initial = await fixture.createResource('active-job-resource');
        const resource = await db.teamCredentialResource.update({ where: { id: initial.id }, data: {
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                credentialIncarnation: credential.id }),
        } });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1({ kind: 'connected_account', service, connectedAccountId: ref.accountId });
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        await expect(applySessionTurnMutation({
            actorUserId: fixture.requester.id,
            authentication: TEST_AUTHENTICATION,
            mutation: { v: 1, sessionId: session.id, mutationId: 'begin-active-job-turn', turnId: 'active-job-turn', action: 'begin', observedAt: 1 },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);

        const statements: string[] = [];
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        const original = db.$transaction;
        // Observe the native DB transport; every admission owner and query stays real.
        db.$transaction = new Proxy(original, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
        const sourceTables = /["`](ServiceAccountToken|ConnectedServiceAuthGroup|ConnectedServiceAuthGroupMember)["`]/;
        const measure = async (requestId: string) => {
            statements.length = 0;
            const result = await fixture.admit({ authority: opened.authority, resource, requestId, generation: true, sourceMemberKey });
            const selects = statements.filter(sql => /^\s*SELECT/i.test(sql));
            const accountingStart = selects.findIndex(sql => /["`]UsageEvent["`]/.test(sql));
            return { result, total: statements.length, sourceReads: selects.filter(sql => sourceTables.test(sql)).length,
                activeJobReads: selects.slice(0, accountingStart).length };
        };
        try {
            const small = [await measure('active-job-1'), await measure('active-job-2')];
            // Twenty more Team members with credential grants: per-request work
            // must not grow with the Team roster.
            for (let index = 0; index < 20; index += 1) {
                const member = await db.account.create({ data: { encryptionMode: 'plain' } });
                const membership = await db.teamMembership.create({ data: { teamId: fixture.team.id, accountId: member.id, role: 'member' } });
                await db.teamCredentialMemberGrant.create({ data: { resourceId: resource.id, teamMembershipId: membership.id, deliveryMode: 'brokered' } });
            }
            const large = [await measure('active-job-3'), await measure('active-job-4')];
            const all = [...small, ...large];
            console.info('BROKER_ACTIVE_JOB_STATEMENTS', JSON.stringify(all.map(({ total, sourceReads, activeJobReads }) => ({ total, sourceReads, activeJobReads }))));
            for (const measured of all) {
                expect(measured.result).toMatchObject({ ok: true, operation: { kind: 'session', sessionId: session.id } });
                expect(measured.sourceReads).toBe(0);
                expect(measured.activeJobReads).toBe(1);
            }
            // The same shape for every request, whatever the roster size.
            expect(new Set(all.map(({ total }) => total)).size).toBe(1);
            // One usage fact per request, attributed to the exact source member.
            await expect(db.usageEvent.findMany({ where: { teamCredentialResourceId: resource.id },
                select: { teamCredentialSourceCredentialId: true, turnId: true } }))
                .resolves.toEqual(Array.from({ length: 4 }, () => ({ teamCredentialSourceCredentialId: sourceMemberKey, turnId: 'active-job-turn' })));
        } finally {
            db.$transaction = original;
            await client.$disconnect();
        }

        // Source change control: an admitted job stays active until its resource
        // revision changes. A fresh open re-admits against the current source.
        await db.serviceAccountToken.delete({ where: { id: credential.id } });
        await db.serviceAccountToken.create({ data: {
            accountId: fixture.custodian.id, ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: 'device' }),
            token: Buffer.from('constructed-replacement-token'), metadata,
        } });
        await expect(fixture.catalog({ authority: opened.authority, resource })).resolves.toEqual({ ok: true });
        const renewed = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION,
            refreshAuthority: opened.authority });
        expect(renewed).toMatchObject({ ok: true });
        if (!renewed.ok) throw new Error(`expected admitted-job transport renewal: ${renewed.reasonCode}`);
        expect(renewed.authority.payload).toEqual({ ...opened.authority.payload,
            grantId: renewed.authority.payload.grantId,
            issuedAt: renewed.authority.payload.issuedAt,
            expiresAt: renewed.authority.payload.expiresAt,
        });
        expect(renewed.authority.payload.grantId).not.toBe(opened.authority.payload.grantId);
        await expect(fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }))
            .resolves.toMatchObject({ ok: false });
        // (The recipient-change control — audience removal → retained check
        // withdraws, fresh open refused — is in "admits a broker job once…".)
    });

    it('authorizes an attached Run against its own selection, never its parent Session selection', async () => {
        const fixture = await createBrokerFixture('attached-run');
        const parentResource = await fixture.createResource('connection-parent-a');
        const runResource = await fixture.createResource('connection-run-b');
        const laterParentResource = await fixture.createResource('connection-parent-c');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, parentResource, TEST_AUTHENTICATION);
        let runCurrent = true;
        const resolveRun: NonNullable<OpenInput['resolveExecutionRunCurrentness']> = async () => runCurrent
            ? {
                ok: true,
                parentSessionId: session.id,
                occurrenceId: 'run-b-occurrence',
                intent: 'agent',
                runtimeState: 'active_turn',
                teamCredentialProviderModel: { resourceId: runResource.id, deliveryMode: 'brokered' as const },
                activeTurnId: 'run-b-turn',
            }
            : { ok: false, reasonCode: 'execution_run_terminal' };

        // The Run independently selected B while its parent Session uses A.
        const opened = await fixture.open({
            resource: runResource,
            consumer: { kind: 'execution_run', executionRunId: 'run-b' },
            authentication: TEST_AUTHENTICATION,
            resolveExecutionRunCurrentness: resolveRun,
        });
        if (!opened.ok) throw new Error(`expected the attached Run to open its own selection: ${opened.reasonCode}`);
        await expect(fixture.admit({
            authority: opened.authority,
            resource: runResource,
            requestId: 'run-b-1',
            generation: true,
            resolveExecutionRunCurrentness: resolveRun,
        })).resolves.toMatchObject({ ok: true, operation: { kind: 'execution_run', executionRunId: 'run-b' } });

        // The parent later switches A → C. The Run keeps its own selection, and
        // its parent's accepted selection is never rewritten to B.
        await fixture.selectForSession(session.id, laterParentResource, TEST_AUTHENTICATION);
        await expect(fixture.admit({
            authority: opened.authority,
            resource: runResource,
            requestId: 'run-b-2',
            generation: true,
            resolveExecutionRunCurrentness: resolveRun,
        })).resolves.toMatchObject({ ok: true, operation: { kind: 'execution_run', executionRunId: 'run-b' } });
        await expect(inTx(tx => readSessionTeamCredentialBindingInTx(tx, {
            sessionId: session.id,
            slot: { kind: 'provider_model' },
            deliveryMode: 'brokered',
        }))).resolves.toMatchObject({ resourceId: laterParentResource.id });

        // The Run's own authority still ends: once it is terminal, its next
        // request is refused before usage.
        runCurrent = false;
        await expect(fixture.admit({
            authority: opened.authority,
            resource: runResource,
            requestId: 'run-b-3',
            generation: true,
            resolveExecutionRunCurrentness: resolveRun,
        })).resolves.toEqual({ ok: false, reasonCode: 'execution_run_terminal' });
        runCurrent = true;
        // Losing the grant to B, whatever the parent selected, withdraws the
        // Run's route: the custodian's retained revalidation (catalog) and a
        // fresh open refuse it. The grant is removed through the real audience
        // owner.
        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: fixture.custodian.id,
            input: {
                resourceId: runResource.id,
                expectedRevision: runResource.revision,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: [],
            },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });
        await expect(fixture.catalog({
            authority: opened.authority,
            resource: await db.teamCredentialResource.findUniqueOrThrow({ where: { id: runResource.id } }),
        })).resolves.toEqual({ ok: false, reasonCode: 'operation_not_current' });
        await expect(fixture.open({
            resource: await db.teamCredentialResource.findUniqueOrThrow({ where: { id: runResource.id } }),
            consumer: { kind: 'execution_run', executionRunId: 'run-b' },
            authentication: TEST_AUTHENTICATION,
            resolveExecutionRunCurrentness: resolveRun,
        })).resolves.toMatchObject({ ok: false });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: runResource.id } })).toBe(2);
    });

    it('serves every model its resource allows on one signed open: the model is a request fact, never signed', async () => {
        // L10/04:270 — "Do not add model ids ... those are current request/
        // placement facts and signing copies would go stale." The model policy
        // itself is the broker's one request-policy owner (PLAN.md:438 "Home
        // does not become another model/effort/cap evaluator").
        const fixture = await createBrokerFixture('model-request-fact');
        const resource = await fixture.createResource('connection-models');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await observeAdmission(() =>
            fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION }),
        { account: 1, session: 1, transactions: 2, credentialResource: 2, sessionContext: 1 });
        if (!opened.ok) throw new Error(`expected the broker open to succeed: ${opened.reasonCode}`);
        expect(opened.authority.payload).not.toHaveProperty('modelId');

        // One stream's requests name different models; each is admitted on the
        // same signed operation.
        for (const modelId of ['model-1', 'model-2']) {
            await expect(fixture.admit({ authority: opened.authority, resource, requestId: `request-${modelId}`, modelId }))
                .resolves.toMatchObject({ ok: true, resourceId: resource.id });
        }
        // The Session later selects model-2 of the same resource: renewing the
        // carrier presents the claim it holds, and the Home re-signs it.
        const renewed = await fixture.open({
            resource,
            sessionId: session.id,
            authentication: TEST_AUTHENTICATION,
            modelId: 'model-2',
            refreshAuthority: opened.authority,
        });
        expect(renewed).toMatchObject({ ok: true, target: { brokerMachineId: opened.target.brokerMachineId } });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: resource.id } })).toBe(2);
    });

    it('admits detached reviewers in the assigned Workflow Session and preserves personal access without an origin', async () => {
        const fixture = await createBrokerFixture('detached-reviewers');
        const origin = await fixture.createSession();
        const outsideTeam = await fixture.createSession('-outside-team');
        const ownerSession = await db.session.create({ data: {
            accountId: fixture.custodian.id, tag: 'detached-review-machine-owner',
            metadata: '{}', primaryTeamId: fixture.team.id,
        } });
        await db.session.update({ where: { id: origin.id }, data: {
            active: false, primaryTeamId: fixture.team.id, encryptionMode: 'plain',
            currentStorageState: 'hosted',
        } });
        const installationId = crypto.randomUUID();
        await db.machine.update({ where: { id: fixture.worker.id }, data: {
            accountId: fixture.custodian.id, installationId,
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: fixture.custodian.id, machineId: fixture.worker.id,
            principal: { kind: 'account', accountId: fixture.requester.id }, level: 'view',
        }))).resolves.toMatchObject({ kind: 'saved' });
        const createWorkflow = (session: typeof origin, assignmentInstallationId: string, state: 'running' | 'succeeded' = 'running') =>
            db.automationRun.create({ data: {
                id: crypto.randomUUID(), accountId: session.accountId, linkedAccountId: session.accountId, originKind: 'direct', causeKind: null,
                originSessionId: session.id, claimedByMachineId: fixture.worker.id, state,
                scheduledAt: new Date(0), dueAt: new Date(0),
                workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: '{}',
                assignments: { create: { machineId: fixture.worker.id, admittedMachineInstallationId: assignmentInstallationId } },
            } });
        const workflow = await createWorkflow(origin, installationId);
        const automation = await db.automation.create({ data: {
            accountId: fixture.requester.id, name: 'Account-scoped Automation', templateCiphertext: '{}',
        } });
        const automationWithoutOrigin = await db.automationRun.create({ data: {
            id: crypto.randomUUID(), accountId: fixture.requester.id, linkedAccountId: fixture.requester.id, automationId: automation.id,
            originKind: 'automation', causeKind: 'manual', causeOccurredAt: new Date(0),
            claimedByMachineId: fixture.worker.id, state: 'running',
            scheduledAt: new Date(0), dueAt: new Date(0),
            workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: '{}',
            assignments: { create: { machineId: fixture.worker.id, admittedMachineInstallationId: installationId } },
        } });
        const personal = await fixture.createResource('personal-automation');
        const unrelated = await createWorkflow(outsideTeam, installationId);
        const otherAccount = await createWorkflow(ownerSession, installationId);
        const otherInstallation = await createWorkflow(origin, crypto.randomUUID());
        const terminal = await createWorkflow(origin, installationId, 'succeeded');

        const [visibility, context] = await Promise.all(
            (['team_visibility_required', 'team_context_required'] as const).map(async policy => {
                const resource = await fixture.createResource(policy);
                return db.teamCredentialResource.update({ where: { id: resource.id }, data: { sessionUsePolicy: policy } });
            }),
        );
        await expect(inTx(tx => grantRequiredTeamVisibilityAndValidateBindingInTx(tx, {
            accountId: fixture.requester.id, sessionId: origin.id, consentTeamId: fixture.team.id,
            intent: { v: 1, slot: { kind: 'provider_model' }, resourceId: visibility.id,
                expectedResourceRevision: visibility.revision, deliveryMode: 'brokered' },
            authentication: TEST_AUTHENTICATION,
        }))).resolves.toMatchObject({ ok: true });

        const openReviewer = async (resource: typeof visibility, workflowRunId: string | undefined, verified = true) => {
            const executionRunId = crypto.randomUUID();
            const io = new Server();
            // Substitute the authenticated socket and its worker ACK. Home
            // still selects the socket and reads the installation from its data.
            const target = {
                id: crypto.randomUUID(), connected: true,
                data: { clientType: 'machine-scoped', machineId: fixture.worker.id, userId: fixture.custodian.id,
                    ...(verified ? { verifiedMachineInstallationId: installationId } : {}) },
                timeout: () => ({
                    emitWithAck: async (_event: string, request: { params: unknown }) => {
                        const params = DaemonExecutionRunBrokerAuthorityRequestV1Schema.parse(request.params);
                        return {
                            status: 'current', requestNonce: params.requestNonce, serverIdentityId: params.serverIdentityId,
                            workerMachineId: params.workerMachineId, requestingAccountId: params.requestingAccountId,
                            executionRunId: params.executionRunId, occurrenceId: executionRunId, parentSessionId: null,
                            workflowRunId, intent: 'agent', runtimeState: 'active_turn',
                            teamCredentialProviderModel: { resourceId: resource.id, deliveryMode: 'brokered' },
                        };
                    },
                }),
            };
            qualifyCurrentAccountStoredContentSocket(target);
            const method = `${fixture.worker.id}:${RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE}`;
            const room = buildRpcMethodRoom({ userId: fixture.custodian.id, method });
            io.sockets.sockets.set(target.id, target as unknown as Socket);
            io.sockets.adapter.rooms.set(room, new Set([target.id]));
            try {
                const resolveExecutionRunCurrentness = createExecutionRunBrokerCurrentnessResolver({
                    app: { forwardRpcForUser: createServerRpcForwarder({ io }) },
                    resolveServerIdentityId: async () => 'srv_detached_reviewers', createNonce: () => crypto.randomUUID(),
                });
                return await fixture.open({ resource, consumer: { kind: 'execution_run', executionRunId },
                    authentication: TEST_AUTHENTICATION, resolveExecutionRunCurrentness });
            } finally {
                io.sockets.sockets.delete(target.id);
                io.sockets.adapter.rooms.delete(room);
            }
        };
        for (const resource of [visibility, context]) {
            await expect(openReviewer(resource, workflow.id)).resolves.toMatchObject({ ok: true });
            await expect(openReviewer(resource, unrelated.id)).resolves.toMatchObject({
                ok: false, reasonCode: 'resource_forbidden', failureCause: { errorCode: resource.sessionUsePolicy },
            });
        }
        await expect(openReviewer(personal, automationWithoutOrigin.id)).resolves.toMatchObject({ ok: true });
        await expect(openReviewer(personal, workflow.id, false)).resolves.toMatchObject({ ok: true });
        for (const denied of [otherInstallation, otherAccount, terminal]) {
            await expect(openReviewer(context, denied.id)).resolves.toMatchObject({
                ok: false, reasonCode: 'resource_forbidden', failureCause: { errorCode: 'team_context_required' },
            });
        }
        await expect(openReviewer(context, workflow.id, false)).resolves.toMatchObject({
            ok: false, reasonCode: 'resource_forbidden', failureCause: { errorCode: 'team_context_required' },
        });
        await expect(openReviewer(context, undefined)).resolves.toMatchObject({
            ok: false, reasonCode: 'resource_forbidden', failureCause: { errorCode: 'team_context_required' },
        });
        await fixture.suspendRequester();
        await expect(openReviewer(context, workflow.id)).resolves.toMatchObject({
            ok: false, reasonCode: 'resource_forbidden',
        });
    });

    it('admits an attached Run only on the selection its own Run owner attests, or its parent Session selection when it inherits', async () => {
        // L10/PLAN §2.3 — "one open ... per independently owned Execution Run
        // binding"; L10/01 principle 3 — the Run mutation owns its own intent.
        const fixture = await createBrokerFixture('run-owner-selection');
        const parentResource = await fixture.createResource('connection-owner-parent');
        const runResource = await fixture.createResource('connection-owner-run');
        const otherResource = await fixture.createResource('connection-owner-other');
        const session = await fixture.createSession();
        await fixture.selectForSession(session.id, parentResource, TEST_AUTHENTICATION);
        let attested: Readonly<{ resourceId: string; deliveryMode: 'brokered' | 'direct' }> | null = {
            resourceId: runResource.id,
            deliveryMode: 'brokered',
        };
        // The real Home resolver; only the worker daemon RPC is the boundary.
        const resolveRun = createExecutionRunBrokerCurrentnessResolver({
            app: {
                forwardRpcForUser: async ({ params }: Readonly<{ params: Record<string, unknown> }>) => ({
                    ok: true as const,
                    result: {
                        status: 'current',
                        requestNonce: params.requestNonce,
                        serverIdentityId: params.serverIdentityId,
                        requestingAccountId: params.requestingAccountId,
                        workerMachineId: params.workerMachineId,
                        executionRunId: params.executionRunId,
                        occurrenceId: 'run-owner-occurrence',
                        parentSessionId: session.id,
                        intent: 'agent',
                        runtimeState: 'active_turn',
                        activeTurnId: 'run-owner-turn',
                        teamCredentialProviderModel: attested,
                    },
                }),
            } as never,
            resolveServerIdentityId: async () => 'srv_home_run_owner',
            createNonce: () => crypto.randomUUID(),
        });
        const openFor = async (resource: typeof runResource) => await fixture.open({
            resource,
            consumer: { kind: 'execution_run', executionRunId: 'run-owner' },
            authentication: TEST_AUTHENTICATION,
            resolveExecutionRunCurrentness: resolveRun,
        });

        const opened = await openFor(runResource);
        if (!opened.ok) throw new Error(`expected the Run to open its own selection: ${opened.reasonCode}`);
        await expect(fixture.admit({
            authority: opened.authority,
            resource: runResource,
            requestId: 'run-owner-1',
            generation: true,
            resolveExecutionRunCurrentness: resolveRun,
        })).resolves.toMatchObject({ ok: true, operation: { kind: 'execution_run', executionRunId: 'run-owner' } });
        // Another resource the requester is entitled to is not this Run's
        // selection, and neither is its parent Session's.
        await expect(openFor(otherResource)).resolves.toMatchObject({ ok: false });
        await expect(openFor(parentResource)).resolves.toMatchObject({ ok: false });
        // A Run whose own selection moved off this resource loses the claim on
        // its next request.
        attested = { resourceId: otherResource.id, deliveryMode: 'brokered' };
        await expect(fixture.admit({
            authority: opened.authority,
            resource: runResource,
            requestId: 'run-owner-2',
            generation: true,
            resolveExecutionRunCurrentness: resolveRun,
        })).resolves.toMatchObject({ ok: false });
        // A direct selection is not a brokered one.
        attested = { resourceId: runResource.id, deliveryMode: 'direct' };
        await expect(openFor(runResource)).resolves.toMatchObject({ ok: false });
        // A Run that selected nothing inherits its parent Session's accepted
        // selection, and only that.
        attested = null;
        await expect(openFor(parentResource)).resolves.toMatchObject({ ok: true });
        await expect(openFor(runResource)).resolves.toMatchObject({ ok: false });
        expect(await db.usageEvent.count({ where: { teamCredentialResourceId: runResource.id } })).toBe(1);
    });

    it('serves a source its custodian shares only with Bob: the broker reads its own resource, never a recipient catalog', async () => {
        // The custodian (a Team owner) offers its source to the requester only
        // and never grants itself recipient rights.
        const fixture = await createBrokerFixture('source-only-bob');
        const policy = { allowedProtocolKinds: ['openai_responses'], allowedModelIds: ['model-1'], reasoningEffort: null };
        const createdResource = await fixture.createResource('connection-source-only-bob');
        const resource = await db.teamCredentialResource.update({
            where: { id: createdResource.id }, data: { requestPolicyJson: JSON.stringify(policy) },
        });
        const session = await fixture.createSession();
        const custodianAuthentication = { authenticationAuthority: 'present_user', authenticationEvidence: [] } as const;

        // Source ownership is not recipient entitlement: the custodian's
        // recipient catalog does not list the resource...
        const custodianCatalog = await inTx(tx => readTeamCredentialCatalogInTx(tx, {
            teamId: fixture.team.id,
            actorAccountId: fixture.custodian.id,
            authentication: custodianAuthentication,
        }));
        if (!custodianCatalog.ok) throw new Error(`expected the custodian catalog read: ${custodianCatalog.error}`);
        expect(custodianCatalog.page.resources.map(entry => entry.id)).not.toContain(resource.id);
        // ...although Bob's recipient catalog does.
        const recipientCatalog = await inTx(tx => readTeamCredentialCatalogInTx(tx, {
            teamId: fixture.team.id,
            actorAccountId: fixture.requester.id,
            authentication: custodianAuthentication,
        }));
        if (!recipientCatalog.ok) throw new Error(`expected the recipient catalog read: ${recipientCatalog.error}`);
        expect(recipientCatalog.page.resources.map(entry => entry.id)).toContain(resource.id);
        // ...while the resource read its broker uses (`teams.credentials.get`)
        // gives the custodian its own source, from which the broker projects
        // the canonical source catalog.
        const administration = await inTx(tx => readTeamCredentialResourceAdministrationInTx(tx, {
            resourceId: resource.id,
            actorAccountId: fixture.custodian.id,
            authentication: custodianAuthentication,
        }));
        if (!administration.ok) throw new Error(`expected the custodian resource read: ${administration.error}`);
        expect(administration.resource).toMatchObject({
            id: resource.id,
            revision: resource.revision,
            source: JSON.parse(resource.sourceBindingJson),
        });

        // Bob, the only recipient, opens and is admitted per request by the Home.
        await fixture.selectForSession(session.id, resource, TEST_AUTHENTICATION);
        const opened = await fixture.open({ resource, sessionId: session.id, authentication: TEST_AUTHENTICATION });
        if (!opened.ok) throw new Error(`expected Bob's broker open: ${opened.reasonCode}`);
        await expect(fixture.catalog({ authority: opened.authority, resource })).resolves.toEqual({ ok: true });
        await expect(fixture.admit({ authority: opened.authority, resource, requestId: 'bob-1' }))
            .resolves.toMatchObject({ ok: true, resourceId: resource.id });

        const issuedAt = Date.now();
        const signingKey = resolvePeerMediationGrantSigningConfig(process.env);
        if (!signingKey.ok) throw new Error(signingKey.reasonCode);
        const routeAuthority = signProviderBrokerRouteGrantV1({
            signingKey,
            payload: { ...opened.authority.payload, issuedAt, expiresAt: issuedAt + PROVIDER_BROKER_ROUTE_GRANT_TTL_MS },
        });
        const brokerToken = await auth.createToken(fixture.custodian.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation',
        });
        const requesterToken = await auth.createToken(fixture.requester.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation',
        });
        await withAuthenticatedTestApp(registerTeamCredentialProviderBrokerRoutes, async (app) => {
            const authorize = (token: string, selection: { expectedResourceRevision: number } | { includeRequestPolicy: true }) => app.inject({
                method: 'POST',
                url: PROVIDER_BROKER_MODEL_CATALOG_AUTHORIZE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, authority: routeAuthority, ...selection },
            });
            const control = await authorize(brokerToken, { expectedResourceRevision: resource.revision });
            expect({ status: control.statusCode, body: control.json() }).toEqual({ status: 200, body: { ok: true } });
            const projection = await authorize(brokerToken, { includeRequestPolicy: true });
            expect({ status: projection.statusCode, body: projection.json() }).toEqual({
                status: 200,
                body: { ok: true, requestPolicySnapshot: {
                    resourceRevision: resource.revision, source: JSON.parse(resource.sourceBindingJson), policy,
                } },
            });
            expect((await authorize(requesterToken, { includeRequestPolicy: true })).json())
                .toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
            await fixture.suspendRequester();
            expect((await authorize(brokerToken, { includeRequestPolicy: true })).json())
                .toMatchObject({ ok: false, reasonCode: 'operation_not_current' });
        }, { authentication: 'real' });
    });
});
