import type { SessionTeamCredentialBindingConsequenceV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import tweetnacl from 'tweetnacl';
import {
    type AccountDisplayProfileV1} from '@happier-dev/protocol/account/accountDisplayProfileV1';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    encodeSessionDataKeyEnvelopeCursorV1} from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import {
    signAccountContentKeyBindingV1} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitRequestV1Schema, AutomationActionAdmitResultV1Schema } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import {
    tryWriteServerEnabledBitInPlace,
} from '@happier-dev/protocol/features/serverEnabledBit';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { Modal } from '@/modal';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { AuthProvider } from '@/auth/context/AuthContext';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { teamGroupFixture, teamMembershipFixture, teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { decodeHex, encodeHex } from '@/encryption/hex';
import { createAccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { sealLegacySessionDataKeyEnvelopeFixtureV1 as encryptDataKeyForRecipientV0 } from '@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { createDataKeyAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';

import { t } from '@/text';
import { useLiveSessionAccessEditorController } from './useLiveSessionAccessEditorController';
import type { SessionAccessEditorController } from './sessionAccessEditorTypes';

// The real Action presenter runs up to the modal host, where the test supplies the person's answer.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation }).module);

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

/** The manager's real content key pair; persisted credentials carry its secret as `machineKey`. */
const MANAGER = vi.hoisted(() => ({ accountId: 'manager', keys: null as null | { publicKey: Uint8Array; secretKey: Uint8Array },
    /** Recovery secret of an Account whose own current key is signed, so it can seal its own content. */
    secret: null as null | Uint8Array }));
const TEAM_DIRECTORY = vi.hoisted(() => ({ items: [] as Array<{
    id: string;
    name: string;
    logo?: ReturnType<typeof teamSummaryFixture>['logo'];
    policy: { sessionCreationPolicy: 'private_default' | 'team_default' | 'team_required'; externalSharingPolicy: 'allowed' | 'team_admins_only' | 'disabled' };
}>, failed: false }));

const TEAM_MEMBER_LOOKUPS = vi.hoisted(() => ({
    queries: [] as string[],
    members: [] as Array<{ accountId: string; account: AccountDisplayProfileV1 }>,
    principalBatches: [] as string[][],
    principalSignals: [] as (AbortSignal | undefined)[],
    principalGate: null as Promise<void> | null,
}));

installDisconnectedServerSocketBoundary();
let webLocks: ReturnType<typeof installWebLockManagerMock>;
let disposeConnection: (() => Promise<void>) | undefined;

const SESSION_ID = 'collaboration-session';
const CAPABILITIES = {
    readTranscript: true, submitAgentInput: true, editSessionRecords: true,
    approveRuntimePermissions: true, manageAccess: true, managePermissionDelegation: true,
    managePublicLink: true, archiveSession: true, renameSession: true,
    assignResponsibility: true, stopSession: true, deleteSession: true,
};
const OWNER = { kind: 'account', accountId: 'manager', firstName: null, lastName: null, username: 'manager', avatarUrl: null };
const RECIPIENT_ID = 'alice';
const GRANT_ROW = {
    grant: { subject: { kind: 'account' as const, accountId: RECIPIENT_ID }, accessLevel: 'view', canApprovePermissions: false },
    principal: { kind: 'account', accountId: RECIPIENT_ID, firstName: 'Alice', lastName: null, username: 'alice', avatarUrl: null },
    allowedTransitions: { accessLevels: ['view', 'edit', 'admin'], canChangePermissionDelegation: true, canRemove: true },
};
const TEAM_GRANT_ROW = {
    grant: { subject: { kind: 'team' as const, teamId: 'team-acme' }, accessLevel: 'edit', canApprovePermissions: false, requiredByTeamPolicy: true },
    principal: { kind: 'team', teamId: 'team-acme', name: 'Acme' },
    allowedTransitions: { accessLevels: ['edit', 'admin'], canChangePermissionDelegation: false, canRemove: false, reason: 'session_access_team_policy_required' },
};

type EnvelopePage = Readonly<{
    summary: Readonly<{ prepared: number; pending: number; invalid: number; recipientKeyUnavailable: number }>;
    items: readonly unknown[];
    nextCursor?: string | null;
}>;

const HOME_IDENTITY_ID = 'srv_session_access_home';
/** Each person's signed current key, as this Home publishes it; Session keys are only sealed to one of these. */
const CURRENT_RECIPIENTS = new Map(await Promise.all([RECIPIENT_ID, 'first', 'second', 'carol'].map(async (accountId) => {
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: HOME_IDENTITY_ID, accountId, recoverySecret: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes });
    return [accountId, { recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk, signedXWingRecipient }] as const;
})));

function createRecipientEnvelopeItem(recipientAccountId = RECIPIENT_ID) {
    const content = tweetnacl.box.keyPair();
    const signing = tweetnacl.sign.keyPair();
    return {
        recipientAccountId,
        envelopeState: 'missing',
        currentRecipient: CURRENT_RECIPIENTS.get(recipientAccountId),
        contentKey: {
            status: 'available',
            accountSigningPublicKey: encodeHex(signing.publicKey),
            contentPublicKey: encodeBase64(content.publicKey, 'base64'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            }), 'base64'),
        },
    };
}

/** Ordinary present-user writes exercise the real direct policy without a fixture waiver. */
function initializeActionSettings(scope: Readonly<{ serverId: string; accountId: string }>) {
    const settingsScope = createAccountSettingsScope(scope.serverId, scope.accountId);
    if (!settingsScope) throw new Error('The settings scope owner rejected this Home/Account pair');
    storage.getState().applySettingsForScope(
        settingsScope,
        {
            ...settingsParse({}),
            actionsSettingsV1: {
                v: 1,
                actions: {},
            },
        },
        1,
    );
}

/** This person's own check before one Action. It fails and then asks, so the Action waits in the Inbox. */
function createFailedBeforeCheckHome(actionId: string) {
    const check = { automationId: 'access-check', triggerId: AutomationTriggerIdSchema.parse('before-access') };
    const runId = 'access-check-run';
    const matching = { actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const, onFailure: 'ask' as const };
    return (path: string, init?: RequestInit): Response | null => {
        if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [{
            ...check, ...matching, triggerRevision: 1, workflowId: 'check-workflow', workflowRevision: 1, ownerAccountId: MANAGER.accountId,
            ownDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, ...check, triggerRevision: 1, triggerKind: 'action' }, definition: { kind: 'action', ...matching } }),
        }] }));
        if (path === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1) {
            const { triggers } = AutomationActionAdmitRequestV1Schema.parse(JSON.parse(String(init?.body)));
            return Response.json(AutomationActionAdmitResultV1Schema.parse({ results: triggers.map(({ automationId, triggerId }) => ({
                automationId, triggerId, kind: 'admitted', runId })) }));
        }
        if (path === '/v3/automations/runs/workflow-storage') return Response.json({ observation: 'terminal',
            run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: MANAGER.accountId,
                origin: { kind: 'automation', automationId: check.automationId },
                state: 'failed', workflowCustodyState: 'settled', finishedAt: '2026-09-08T10:01:00.000Z' }) });
        return null;
    };
}

async function setupHome(options: Readonly<{ sharing: boolean; encrypted: boolean; sessionEncrypted?: boolean; sharedWith?: readonly string[]; sealsOwnContent?: true; checkedActionId?: string }>) {
    const sessionEncrypted = options.sessionEncrypted ?? options.encrypted;
    TEAM_DIRECTORY.items = [];
    MANAGER.secret = options.sealsOwnContent ? tweetnacl.randomBytes(32) : null;
    MANAGER.keys = options.encrypted && !MANAGER.secret ? tweetnacl.box.keyPair() : null;

    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'teams', true)) throw new Error('Expected the canonical Teams feature bit');
    if (!tryWriteServerEnabledBitInPlace(features, 'sharing.session', options.sharing)) {
        throw new Error('The Session sharing feature bit could not be written by its own writer');
    }

    if (options.checkedActionId && !tryWriteServerEnabledBitInPlace(features, 'workflows', true)) throw new Error('Expected the canonical Workflows feature bit');
    const checkHome = options.checkedActionId ? createFailedBeforeCheckHome(options.checkedActionId) : null;

    // Only Session-scoped requests are recorded. Direct Account sealing precedes
    // the atomic grant request; the broader audience pass follows acknowledgement.
    const paths: string[] = [];
    const teamPaths: string[] = [];
    const candidatePaths: string[] = [];
    const inspectedCandidateSubjects: unknown[] = [];
    /** The exact collection view each envelope GET asked for, in order. */
    const envelopeStates: string[] = [];
    const recipientEnvelopeItem = createRecipientEnvelopeItem();
    const state = {
        granted: false,
        grantAccessLevel: 'view' as 'view' | 'edit' | 'admin',
        grantMode: 'normal' as 'normal' | 'malformed_after_commit' | 'malformed_without_commit',
        grantListFailure: null as null | Readonly<{ status: number; code: string; signInTeamId?: string }>,
        grantFailure: null as null | Readonly<{ status: number; code: string }>,
        removeFailure: null as null | Readonly<{ status: number; code: string }>,
        mutationChanged: true,
        mutationGate: null as Promise<void> | null,
        /** Holds the next grant lists back, in order. */
        grantListGates: [] as Promise<void>[],
        primaryTeamId: null as string | null,
        includeRequiredTeamGrant: false,
        additionalTeamIds: [] as string[],
        removableTeamId: null as string | null,
        credentialBindingConsequences: undefined as SessionTeamCredentialBindingConsequenceV1[] | undefined,
        includeContextGroupGrant: false,
        directoryGroups: [] as ReturnType<typeof teamGroupFixture>[],
        directoryGroupReads: 0,
        contextMode: 'normal' as 'normal' | 'denied' | 'malformed_after_commit' | 'malformed_without_commit',
        contextArchived: false,
        candidatePolicyUnavailable: false,
        contextAuthenticationRefusal: null as null | 'session_access_authentication_required' | 'session_access_authentication_unavailable',
        candidatePolicyFailure: null as null | Readonly<{ status: number; code: string }>,
        candidatePolicyGate: null as Promise<void> | null,
        envelopePages: sessionEncrypted ? [{ summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] }] as EnvelopePage[] : [],
        envelopeStatus: 200,
        envelopeReadGate: null as Promise<void> | null,
        uploaded: null as null | { recipientAccountId: string; encryptedDataKey: string },
        directEnvelope: null as null | string,
        sessionSnapshotGates: new Map<string, Promise<void>>(),
        /** A Session row exactly as a Home stores one a 0.2 client created (layout 0). */
        predecessorSession: null as null | Record<string, unknown>,
        metadataPatches: [] as Array<Record<string, unknown>>,
    };
    /**
     * This Home's Artifact rows, answered statefully with the Home's versioned
     * compare-and-set. The client's real codec seals and opens them, so an E2EE
     * Account's approval is stored encrypted exactly as it is in production.
     */
    const artifacts = createArtifactStoreBoundary({
        ownerAccountId: () => MANAGER.accountId,
        encryptionMode: options.encrypted ? 'e2ee' : 'plain',
    });
    const sessionDataKey = new Uint8Array(32).fill(11);
    // The Home stores the fingerprint of the content key this Account published:
    // the one its persisted credentials derive, exactly as the client derives it.
    const managerCredentials = readManagerCredentials();
    const currentSession = createPlainSessionCurrentProjectionRecordFixture({ id: SESSION_ID, metadata: null, metadataVersion: 4, agentStateVersion: 5 });
    if (currentSession.ownerMetadata?.t !== 'plain') throw new Error('Expected the canonical plain owner fixture');
    const currentOwnerMetadata = options.encrypted ? sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: resolveAccountScopedCryptoMaterialFromCredentials(managerCredentials),
        ownerMetadata: currentSession.ownerMetadata.v, randomBytes: tweetnacl.randomBytes,
    }) : currentSession.ownerMetadata;
    const [currentSharedMetadata] = sessionEncrypted ? await new AES256Encryption(sessionDataKey).encrypt([{ v: 1,
        // Whom the owner already shared this Session with. Only they are sent its key without a new share.
        ...(options.sharedWith ? { teamShareStatementV1: { v: 1, teamIds: [], accountIds: options.sharedWith } } : {}) }]) : [];
    // The Home's stored tuple for this Session. Sharing seals whom it was shared with into it first.
    let storedTuple = {
        metadata: currentSharedMetadata ? encodeBase64(currentSharedMetadata, 'base64') : currentSession.metadata, metadataVersion: 4,
        ownerMetadata: currentOwnerMetadata, agentState: null as string | null, agentStateVersion: 5,
    };

    const request: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']> = async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v2/cursor') return Response.json({ cursor: '0' });
        const checkResponse = checkHome?.(path, init);
        if (checkResponse) return checkResponse;
        if (path === '/v1/session-access/principals/resolve') {
            const body = JSON.parse(String(init?.body)) as { subjects: Array<{ kind: string; accountId?: string }> };
            const accountIds = body.subjects.flatMap(subject => subject.kind === 'account' ? [subject.accountId!] : []);
            TEAM_MEMBER_LOOKUPS.principalBatches.push(accountIds);
            TEAM_MEMBER_LOOKUPS.principalSignals.push(init?.signal ?? undefined);
            await TEAM_MEMBER_LOOKUPS.principalGate;
            return Response.json({ v: 1, principals: TEAM_MEMBER_LOOKUPS.members
                .filter(member => accountIds.includes(member.accountId))
                .map(member => ({ kind: 'account', accountId: member.accountId, ...member.account })) });
        }
        if (path === '/v1/teams/list' || path === '/v1/teams/members/list') {
            teamPaths.push(path);
            if (TEAM_DIRECTORY.failed) throw new Error('Team directory network unavailable');
            if (path === '/v1/teams/members/list') {
                const input = JSON.parse(String(init?.body)) as { query?: string; teamId: string };
                TEAM_MEMBER_LOOKUPS.queries.push(input.query ?? '');
                return Response.json({
                    items: TEAM_MEMBER_LOOKUPS.members.filter((member) => member.accountId === input.query).map((member) => teamMembershipFixture({
                        teamId: input.teamId,
                        accountId: member.accountId,
                        account: member.account,
                    })),
                    nextCursor: null,
                });
            }
            return Response.json({
                items: TEAM_DIRECTORY.items.map((team) => teamSummaryFixture({
                    id: team.id, name: team.name, logo: team.logo ?? null, policy: teamPolicyFixture(team.policy),
                })),
                nextCursor: null,
            });
        }
        if (path === '/v1/teams/groups/list' || path === '/v1/teams/groups/list-batch') {
            state.directoryGroupReads += 1;
            const page = { items: state.directoryGroups, nextCursor: null };
            if (path.endsWith('/list')) return Response.json(page);
            const { items } = JSON.parse(String(init?.body)) as { items: { teamId: string }[] };
            return Response.json({ v: 1, results: items.map(({ teamId }) => ({ teamId, ok: true, ...page })) });
        }
        if (path === '/v2/sessions/access-candidates/inspect') {
            candidatePaths.push(path);
            await state.candidatePolicyGate;
            if (state.candidatePolicyFailure) return Response.json(
                { error: state.candidatePolicyFailure.code }, { status: state.candidatePolicyFailure.status },
            );
            if (state.candidatePolicyUnavailable) return Response.json({ error: 'Not Found' }, { status: 404 });
            const body = JSON.parse(String(init?.body)) as { subjects: Array<{ kind: string; teamId?: string }> };
            inspectedCandidateSubjects.push(...body.subjects);
            const team = TEAM_DIRECTORY.items.find((item) => item.id === state.primaryTeamId);
            const reason = state.contextArchived || team?.policy.externalSharingPolicy === 'disabled'
                ? 'session_access_external_sharing_disabled' : state.contextAuthenticationRefusal;
            return Response.json({ v: 1, context: state.primaryTeamId ? {
                teamId: state.primaryTeamId, name: team?.name ?? 'Acme', archived: state.contextArchived,
                externalSharingReason: reason,
            } : null, candidates: body.subjects.map((subject) => ({ subject,
                reason: subject.kind === 'team' && subject.teamId === state.primaryTeamId && !state.contextArchived ? null : reason,
            })) });
        }
        const preparesRecipient = path === '/v2/sessions/access-grants/list'
            && JSON.parse(String(init?.body ?? '{}')).prepareRecipientEnvelope === true;
        if (path.startsWith('/v2/sessions/') && !preparesRecipient) paths.push(`${init?.method === 'PATCH' ? 'PATCH ' : ''}${path}`);
        // The shared Action front door reads the Account's own settings before it
        // dispatches; this Home has never stored any.
        if (path === '/v2/account/settings') return new Response(JSON.stringify({ content: null, version: 0 }));
        // A plain-Account approval Artifact write first asks the canonical
        // stored-content compatibility owner, then stores the Artifact.
        if (path === '/v1/features' || path.startsWith('/v1/features/')) {
            // The same Home features the snapshot was primed with, plus the
            // stored-content compatibility declaration a current Home publishes.
            const published = features as unknown as Readonly<{ capabilities?: Readonly<Record<string, unknown>> }>;
            return Response.json({ ...features, capabilities: {
                ...(published.capabilities ?? {}),
                accountStoredContentCompatibility: {
                    v: 1,
                    minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    declarationTransport: 'http-header-and-socket-auth-v1',
                },
            } });
        }
        const artifactResponse = artifacts.handle(path, init);
        if (artifactResponse) return await artifactResponse;
        // The Home answers the mode and the currentness reads with their own exact
        // response schemas; both are strict, so the boundary must not blur them.
        if (path === '/v1/account/encryption') {
            return new Response(JSON.stringify({ mode: options.encrypted ? 'e2ee' : 'plain', updatedAt: 1 }));
        }
        if (path === '/v1/account/encryption/currentness') {
            if (MANAGER.secret) return Response.json(await createSealingLegacyAccountEncryptionCurrentnessFixture({
                secret: MANAGER.secret, homeId: HOME_IDENTITY_ID, accountId: MANAGER.accountId }));
            return Response.json(MANAGER.keys
                ? createDataKeyAccountEncryptionCurrentnessFixture({ machineKey: MANAGER.keys.secretKey, publicKey: MANAGER.keys.publicKey })
                : createPlainAccountEncryptionCurrentnessFixture());
        }
        if (path === `/v1/user/${RECIPIENT_ID}`) {
            const key = recipientEnvelopeItem.contentKey;
            if (key.status !== 'available') throw new Error('Expected available recipient key');
            return new Response(JSON.stringify({ user: {
                id: RECIPIENT_ID, firstName: 'Alice', lastName: null, username: 'alice', avatar: null,
                bio: null, badges: [], status: 'friend', publicKey: key.accountSigningPublicKey,
                recipientEnvelopeReadiness: { status: 'available' },
                contentPublicKey: key.contentPublicKey, contentPublicKeySig: key.contentPublicKeySignature,
            } }));
        }
        if (path === '/v2/sessions/access-grants/list') {
            if (!preparesRecipient) await state.grantListGates.shift();
            // Before a grant, the Home names the one recipient key the Session key is sealed to.
            const key = recipientEnvelopeItem.contentKey;
            if (preparesRecipient) return Response.json({
                kind: 'legacy', recipientAccountId: RECIPIENT_ID,
                recipientEd25519Pk: encodeBase64(decodeHex(key.accountSigningPublicKey), 'base64url'),
                contentPublicKey: key.contentPublicKey, contentPublicKeySig: key.contentPublicKeySignature,
            });
            if (state.grantListFailure) {
                const { status, code, signInTeamId } = state.grantListFailure;
                return Response.json({ error: code, ...(signInTeamId ? { signInTeamId } : {}) }, { status });
            }
            return new Response(JSON.stringify({
                visibility: 'complete', owner: OWNER, primaryTeamId: state.primaryTeamId,
                grants: [...(state.granted ? [{...GRANT_ROW,grant:{...GRANT_ROW.grant,accessLevel:state.grantAccessLevel}}] : []), ...(state.includeRequiredTeamGrant ? [TEAM_GRANT_ROW] : []), ...state.additionalTeamIds.map(teamId => ({
                    ...TEAM_GRANT_ROW, grant: { ...TEAM_GRANT_ROW.grant, subject: { kind: 'team', teamId } },
                    principal: { kind: 'team', teamId, name: teamId },
                })), ...(state.removableTeamId ? [{
                    grant: { subject: { kind: 'team', teamId: state.removableTeamId }, accessLevel: 'view', canApprovePermissions: false, requiredByTeamPolicy: false },
                    principal: { kind: 'team', teamId: state.removableTeamId, name: 'Design' },
                    allowedTransitions: { accessLevels: ['view'], canChangePermissionDelegation: false, canRemove: true },
                }] : []), ...(state.includeContextGroupGrant ? [{
                    grant: { subject: { kind: 'group', teamId: 'team-acme', groupId: 'reviewers' }, accessLevel: 'view', canApprovePermissions: false },
                    principal: { kind: 'group', teamId: 'team-acme', groupId: 'reviewers', name: teamGroupFixture({ name: 'Reviewers' }).name, teamName: 'Product Reliability' },
                    allowedTransitions: { accessLevels: ['view'], canChangePermissionDelegation: false, canRemove: true },
                }] : [])],
                credentialBindingConsequences: state.credentialBindingConsequences,
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: CAPABILITIES },
            }));
        }
        if (path === '/v2/sessions/access-context/set') {
            const body = JSON.parse(String(init?.body)) as { primaryTeamId: string | null };
            if (state.contextMode === 'denied') {
                return new Response(JSON.stringify({ error: 'session_access_external_sharing_disabled' }), { status: 403 });
            }
            if (state.contextMode !== 'malformed_without_commit') state.primaryTeamId = body.primaryTeamId;
            if (state.contextMode === 'malformed_after_commit') return new Response('{}');
            if (state.contextMode === 'malformed_without_commit') return new Response('{}');
            await state.mutationGate;
            return new Response(JSON.stringify({ changed: state.mutationChanged, primaryTeamId: state.primaryTeamId }));
        }
        if (path === '/v2/sessions/access-grants/set') {
            if (state.grantFailure) return Response.json({
                error: state.grantFailure.code,
                ...(state.grantFailure.code.startsWith('database_') ? { statusCode: state.grantFailure.status } : {}),
            }, { status: state.grantFailure.status });
            const body = JSON.parse(String(init?.body)) as {
                accessLevel: 'view' | 'edit' | 'admin';
                accountEnvelopeInput?: { encryptedDataKey: string };
            };
            state.directEnvelope = body.accountEnvelopeInput?.encryptedDataKey ?? null;
            if (state.grantMode !== 'malformed_without_commit') {
                state.granted = true;
                state.grantAccessLevel = body.accessLevel;
            }
            if (state.grantMode !== 'normal') return new Response('{}');
            return new Response(JSON.stringify({ changed: state.mutationChanged, grant: {...GRANT_ROW.grant,accessLevel:state.grantAccessLevel} }));
        }
        if (path === '/v2/sessions/access-grants/remove') {
            if (state.removeFailure) return Response.json({ error: state.removeFailure.code }, { status: state.removeFailure.status });
            const { subject } = JSON.parse(String(init?.body)) as { subject: { kind: string } };
            if (subject.kind === 'group') state.includeContextGroupGrant = false;
            else if (subject.kind === 'team') state.removableTeamId = null;
            else state.granted = false;
            await state.mutationGate;
            return new Response(JSON.stringify({ changed: state.mutationChanged, subject }));
        }
        // The shared Home boundary answers a Session batch from the by-ID route below.
        if (path === '/v2/sessions/read-batch') return null;
        const sessionSnapshotMatch = path.match(/^\/v2\/sessions\/([^/]+)$/);
        if (sessionSnapshotMatch && init?.method === 'PATCH') {
            // The Home's tuple CAS for this Session: the owner's split of a predecessor, then
            // ordinary owner writes against the committed layout-1 versions.
            const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
            state.metadataPatches.push(patch);
            if (patch.mode !== 'owner_migration' && patch.mode !== 'owner') return Response.json({ error: 'unexpected' }, { status: 400 });
            const target = patch.mode === 'owner_migration' ? patch.target : patch;
            const expected = patch.mode === 'owner_migration'
                ? { metadata: patch.source.metadata.version, agentState: patch.source.agentState.version }
                : { metadata: patch.sharedMetadata.expectedVersion, agentState: patch.agentState.expectedVersion };
            if (expected.metadata !== storedTuple.metadataVersion || expected.agentState !== storedTuple.agentStateVersion) {
                return Response.json({ code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
                    sharedMetadata: { version: storedTuple.metadataVersion }, agentState: { version: storedTuple.agentStateVersion } }, { status: 409 });
            }
            state.predecessorSession = null;
            storedTuple = {
                metadata: target.sharedMetadata.ciphertext, metadataVersion: expected.metadata + 1, ownerMetadata: target.ownerMetadata,
                agentState: target.agentState.ciphertext, agentStateVersion: expected.agentState + 1,
            };
            return Response.json({
                success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: storedTuple.metadataVersion },
                agentState: { version: storedTuple.agentStateVersion },
            });
        }
        if (sessionSnapshotMatch && state.predecessorSession && decodeURIComponent(sessionSnapshotMatch[1]!) === SESSION_ID) {
            return new Response(JSON.stringify({ session: state.predecessorSession }));
        }
        if (sessionSnapshotMatch) {
            const sessionId = decodeURIComponent(sessionSnapshotMatch[1]!);
            await state.sessionSnapshotGates.get(sessionId);
            return new Response(JSON.stringify({ session: {
                ...currentSession,
                id: sessionId, createdAt: 1, updatedAt: 2, seq: 3, active: true, activeAt: 2,
                encryptionMode: sessionEncrypted ? 'e2ee' : 'plain',
                dataEncryptionKey: sessionEncrypted && MANAGER.keys
                    ? encryptDataKeyForRecipientV0(sessionDataKey, encodeBase64(MANAGER.keys.publicKey, 'base64'))
                    : null,
                // `metadata` is a required string on the canonical record. A null here
                // is not a "metadata-free" Session: it fails the by-ID parse and sends
                // the read down the compat list fallback, so the key pass would never
                // see this Session's own envelope.
                metadataLayoutVersion: 1, ...storedTuple, share: null,
                // A collaboration-enabled Home is asked for `accessProjectionVersion=1`,
                // and that projection is parsed strictly: without the effective-access
                // and responsibility pair the by-ID read returns `invalid_response`, so
                // every sealing path that must open this Session's key fails first.
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: CAPABILITIES },
                responsibleAccountId: null, responsibleAccount: null,
            } }));
        }
        if (path.endsWith('/turns')) return Response.json({ error: 'not_found' }, { status: 404 });
        if (path.endsWith('/data-key/envelopes')) {
            if (init?.method !== 'PATCH') await state.envelopeReadGate;
            if (state.envelopeStatus !== 200) return new Response(JSON.stringify({ error: 'session_data_key_envelope_request_failed' }), { status: state.envelopeStatus });
            if (!sessionEncrypted) return new Response(JSON.stringify({ status: 'not_required' }));
            if (init?.method === 'PATCH') {
                const body = JSON.parse(String(init.body)) as { entries: NonNullable<typeof state.uploaded>[] };
                state.uploaded = body.entries[0] ?? null;
                return new Response(JSON.stringify({ appliedCount: body.entries.length }));
            }
            envelopeStates.push(new URL(String(url)).searchParams.get('state') ?? 'action_required');
            const page = state.envelopePages.shift();
            if (!page) throw new Error('Unexpected extra envelope page request');
            return new Response(JSON.stringify({
                status: 'required', summary: page.summary, items: page.items,
                nextCursor: page.nextCursor ?? null,
            }));
        }
        // This Home fixture exposes only the domain surfaces exercised here.
        return Response.json({ error: 'not_found' }, { status: 404 });
    };
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://collaboration.example.test',
        serverIdentityId: HOME_IDENTITY_ID,
        accountId: MANAGER.accountId,
        credentials: managerCredentials,
        request,
    });
    disposeConnection = connection.dispose;
    // Account scopes name the Home by its own identity, not by this device's saved row.
    const profile = { ...connection.home, id: HOME_IDENTITY_ID };
    initializeActionSettings({ serverId: profile.id, accountId: MANAGER.accountId });
    return { profile, paths, teamPaths, candidatePaths, inspectedCandidateSubjects, envelopeStates, state, sessionDataKey, artifacts };
}

type ProbeProps = Readonly<{ serverId: string; sessionId?: string; metadataLayoutVersion?: number; detailsDemanded?: boolean; onRender: (controller: SessionAccessEditorController) => void }>;

function readManagerCredentials(): AuthCredentials {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: MANAGER.accountId })).toString('base64url')}.signature`;
    if (MANAGER.secret) return { token, secret: encodeBase64(MANAGER.secret, 'base64url') };
    return {
        token,
        ...(MANAGER.keys ? { encryption: {
            publicKey: encodeBase64(MANAGER.keys.publicKey, 'base64'),
            machineKey: encodeBase64(MANAGER.keys.secretKey, 'base64'),
        } } : {}),
    };
}

function Probe(props: ProbeProps) {
    return <AuthProvider initialCredentials={readManagerCredentials()}><ControllerProbe {...props} /></AuthProvider>;
}

function ControllerProbe(props: ProbeProps) {
    props.onRender(useLiveSessionAccessEditorController({
        scope: { serverId: props.serverId, accountId: MANAGER.accountId },
        sessionId: props.sessionId ?? SESSION_ID,
        detailsDemanded: props.detailsDemanded,
        ...(props.metadataLayoutVersion !== undefined ? { metadataLayoutVersion: props.metadataLayoutVersion } : {}),
    }));
    return null;
}

async function mountController(serverId: string, options?: Readonly<{ metadataLayoutVersion?: number }>) {
    let latest: SessionAccessEditorController | null = null;
    await renderScreen(<Probe serverId={serverId} metadataLayoutVersion={options?.metadataLayoutVersion}
        onRender={(controller) => { latest = controller; }} />);
    await vi.waitFor(() => expect(latest!.model.content).toEqual(expect.objectContaining({
        hasLastAcknowledgedSnapshot: true,
    })), { timeout: 5000 });
    return () => latest!;
}

beforeEach(() => {
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(false);
    navigation.push.mockReset();
    webLocks = installWebLockManagerMock();
    TEAM_DIRECTORY.failed = false;
    TEAM_MEMBER_LOOKUPS.queries = [];
    TEAM_MEMBER_LOOKUPS.members = [];
    TEAM_MEMBER_LOOKUPS.principalBatches = [];
    TEAM_MEMBER_LOOKUPS.principalSignals = [];
    TEAM_MEMBER_LOOKUPS.principalGate = null;
});

afterEach(async () => {
    standardCleanup();
    await disposeConnection?.();
    disposeConnection = undefined;
    storage.setState(storage.getInitialState(), true);
    MANAGER.keys = null;
    MANAGER.secret = null;
    webLocks.restore();
});

it('finds an encrypted Team Group by the name opened in Share', async () => {
    const home = await setupHome({ sharing: true, encrypted: true, sealsOwnContent: true });
    TEAM_DIRECTORY.items = [{ id: 'team-acme', name: 'Acme', policy: teamPolicyFixture() }];
    const { sealAccountRecipientDataKey, requireOwnAccountSealRecipientV1 } = await import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1');
    const { sealPrivateLabelV1, projectPrivateLabelForRecipientV1 } = await import('@happier-dev/protocol/crypto/privateLabelV1');
    const { teamGroupNameBinding } = await import('@/sync/ops/teams/teamGroupLabels');
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: HOME_IDENTITY_ID, accountId: MANAGER.accountId, recoverySecret: MANAGER.secret!, randomBytes: tweetnacl.randomBytes,
    });
    const recipient = await requireOwnAccountSealRecipientV1({
        homeId: HOME_IDENTITY_ID, signedXWingRecipient,
        own: { accountId: MANAGER.accountId, xWingPublicKey: decodeBase64(signedXWingRecipient.binding.xWingDraft11Pk, 'base64url') },
    });
    const dataKey = tweetnacl.randomBytes(32);
    const { recipientAccountId, ...envelope } = await sealAccountRecipientDataKey({ recipient, dataKey, purpose: 'private-label', randomBytes: tweetnacl.randomBytes });
    const groupId = 'reviewers';
    const name = 'Release Reviewers';
    const stored = sealPrivateLabelV1({
        mode: 'e2ee', binding: teamGroupNameBinding(groupId), value: name, dataKey,
        recipients: [{ accountId: recipientAccountId, envelope }], randomBytes: tweetnacl.randomBytes,
    });
    home.state.directoryGroups = [teamGroupFixture({
        id: groupId, teamId: 'team-acme',
        name: { kind: 'available', label: projectPrivateLabelForRecipientV1({ stored, recipientAccountId }) },
    })];
    const controller = await mountController(home.profile.id);
    const groups = () => controller().model.directory.sections.find(section => section.kind === 'group')!;
    const find = async (query: string) => {
        let rows: Awaited<ReturnType<NonNullable<ReturnType<typeof groups>['resolveCandidates']>>> = [];
        await act(async () => { rows = await groups().resolveCandidates!(query, new AbortController().signal); });
        return rows.map(row => row.principal.displayName);
    };
    await vi.waitFor(() => expect(groups()).toBeDefined());
    await find('');
    await vi.waitFor(() => expect(groups().candidates[0]?.principal.displayName).toBe(name));
    const reads = home.state.directoryGroupReads;
    expect(await find('release reviewers')).toEqual([name]);
    expect(await find('unmatched')).toEqual([]);
    expect(home.state.directoryGroupReads).toBe(reads);
});

describe('Team grant refusals', () => {
    it.each([
        ['session_access_session_not_found', 404, /session.*no longer available/i],
        ['session_access_subject_not_found', 404, /person, group, or team.*no longer available/i],
        ['session_access_subject_ineligible', 400, /can no longer receive access/i],
        ['session_access_permission_delegation_forbidden', 403, /session owner.*permission requests/i],
        ['session_access_permission_delegation_requires_edit', 400, /can steer.*permission requests/i],
        ['session_access_external_sharing_disabled', 403, /sharing outside the Team.*not allowed/i],
        ['session_access_external_sharing_requires_team_admin', 403, /team admin/i],
        ['session_access_team_policy_required', 409, /team policy requires this access/i],
    ] as const)('explains %s once on the failed row without a Retry', async (code, status, message) => {
        const home = await setupHome({ sharing: true, encrypted: false });
        TEAM_DIRECTORY.items = [{ id: 'team-design', name: 'Design', policy: {
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
        } }];
        home.state.grantFailure = { code, status };
        const controller = await mountController(home.profile.id);
        const candidate = () => controller().model.directory.sections.find(section => section.kind === 'team')?.candidates[0];
        await vi.waitFor(() => expect(candidate()).toBeDefined());

        await act(async () => { controller().actions.addPrincipal({ kind: 'team', teamId: 'team-design' }); });
        await vi.waitFor(() => expect(candidate()?.operation).toMatchObject({
            kind: 'error', error: { code, message: expect.stringMatching(message), retryable: false },
        }));
        expect(controller().model.content.issue).toBeUndefined();
        expect(controller().model.grants).toHaveLength(0);
    });
});

describe('Share grant inspection refusals', () => {
    it.each([
        { code: 'session_access_authentication_required', status: 403, label: 'session.access.authenticationRequired', signInTeamId: 'actual-granting-team' },
        { code: 'session_access_authentication_required', status: 403, label: 'session.access.authenticationRequired' },
        { code: 'session_access_authentication_unavailable', status: 503, label: 'session.access.authenticationUnavailable' },
        { code: 'session_access_forbidden', status: 403, label: 'errors.permissionDenied' },
        { code: 'not_found', status: 404, label: 'session.collaboration.accessUnavailableReason' },
        { code: 'unexpected', status: 500, label: 'errors.operationFailed', retryable: true },
    ] as const)('present $code using the authoritative grant instead of the Session context', async scenario => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'different-context';
        const controller = await mountController(home.profile.id);
        home.state.grantListFailure = {
            code: scenario.code, status: scenario.status,
            ...('signInTeamId' in scenario ? { signInTeamId: scenario.signInTeamId } : {}),
        };
        await act(async () => { controller().actions.retryContent(); });
        await vi.waitFor(() => expect(controller().model.content.issue).toBeDefined());
        const issue = controller().model.content.issue;
        expect(issue?.retryable).toBe('retryable' in scenario);
        if ('signInTeamId' in scenario) {
            expect(issue).toMatchObject({ message: t(scenario.label), action: { label: t('teams.errors.signInRequiredAction') } });
        } else {
            expect(issue).toMatchObject({ message: t(scenario.label) });
            expect(issue?.action).toBeUndefined();
        }
    });
});

describe('Share removal refusals', () => {
    it.each(['empty', 'unknown', 'credentials'] as const)('handles a removable Team with %s consequences', async consequence => {
        const home = await setupHome({ sharing: true, encrypted: false });
        const subject = { kind: 'team', teamId: 'team-design' } as const;
        home.state.removableTeamId = subject.teamId;
        if (consequence === 'empty') home.state.credentialBindingConsequences = [];
        if (consequence === 'credentials') home.state.credentialBindingConsequences = [{
            resourceId: 'credential-1', teamId: subject.teamId, policy: 'team_visibility_required',
            displayName: { content: { t: 'plain', v: 'Deploy key' }, recipientEnvelope: null },
        }];
        const controller = await mountController(home.profile.id);
        const row = () => controller().model.grants.find(grant => grant.grant.kind === 'team');
        const removals = () => home.paths.filter(path => path === '/v2/sessions/access-grants/remove');
        await vi.waitFor(() => expect(row()?.removal.kind).toBe('allowed'));
        await act(async () => { controller().actions.requestRemove(subject); });
        if (consequence !== 'empty') {
            expect(row()?.removal).toMatchObject({
                kind: 'confirming',
                consequences: consequence === 'credentials' ? [expect.any(String)] : [],
            });
            expect(removals()).toHaveLength(0);
            await act(async () => { controller().actions.confirmRemove(subject); });
        }
        await vi.waitFor(() => expect(row()).toBeUndefined());
        expect(removals()).toHaveLength(1);
    });

    it('keeps a saved Ask for an otherwise direct removal', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.includeContextGroupGrant = true;
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, ['session.access.grant.remove']);
        const controller = await mountController(home.profile.id);
        const subject = { kind: 'group', teamId: 'team-acme', groupId: 'reviewers' } as const;
        const answer = holdNativeConfirmation();
        await act(async () => { controller().actions.requestRemove(subject); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        expect(home.paths).not.toContain('/v2/sessions/access-grants/remove');
        await act(async () => { answer.resolve(true); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(0));
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/remove')).toHaveLength(1);
    });

    it.each([
        { code: 'session_access_authentication_required', status: 403, label: 'session.access.authenticationRequired' },
        { code: 'session_access_authentication_unavailable', status: 503, label: 'session.access.authenticationUnavailable' },
        { code: 'session_access_forbidden', status: 403, label: 'errors.permissionDenied' },
        { code: 'session_access_subject_not_found', status: 404, label: 'session.access.subjectNotFound' },
        { code: 'session_access_session_not_found', status: 404, label: 'session.access.sessionNotAvailable' },
        { code: 'session_access_team_policy_required', status: 409, label: 'session.access.teamPolicyRequired' },
        { code: 'session_access_self_grant_invalid', status: 400, label: 'session.access.selfGrantManaged' },
        { code: 'session_access_owner_grant_invalid', status: 400, label: 'session.access.ownerGrantManaged' },
    ] as const)('settles $code on the row without a stale confirmation or a guess at sign-in', async ({ code, status, label }) => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.includeContextGroupGrant = true;
        home.state.removeFailure = { code, status };
        const controller = await mountController(home.profile.id);
        const subject = { kind: 'group', teamId: 'team-acme', groupId: 'reviewers' } as const;
        const row = () => controller().model.grants.find(grant => grant.grant.kind === 'group');
        await vi.waitFor(() => expect(row()?.removal.kind).toBe('allowed'));
        await act(async () => { controller().actions.requestRemove(subject); });
        await vi.waitFor(() => expect(row()?.operation.kind).toBe('error'));
        const operation = row()?.operation;
        expect(operation).toMatchObject({ kind: 'error', error: { code, message: t(label), retryable: false } });
        expect(operation?.kind === 'error' && operation.error.action).toBeUndefined();
        expect(row()?.removal.kind).toBe('allowed');
        await act(async () => { controller().actions.confirmRemove(subject); });
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/remove')).toHaveLength(1);
    });
});

describe('useLiveSessionAccessEditorController encrypted-access preparation', () => {
    it.each(['database_transaction_conflict_exhausted', 'database_connection_unavailable'])(
        'keeps a refused Team Add unchanged and explains the retryable Home failure: %s', async code => {
            const home = await setupHome({ sharing: true, encrypted: false });
            TEAM_DIRECTORY.items = [{ id: 'team-design', name: 'Design', policy: {
                sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
            } }];
            home.state.grantFailure = { status: 503, code };
            const controller = await mountController(home.profile.id);
            const teamSection = () => controller().model.directory.sections.find(section => section.kind === 'team')!;
            await vi.waitFor(() => expect(teamSection().candidates).toHaveLength(1));

            await act(async () => { controller().actions.addPrincipal({ kind: 'team', teamId: 'team-design' }); });
            await vi.waitFor(() => expect(teamSection().candidates[0]?.operation.kind).toBe('error'));
            expect(teamSection().candidates[0]?.operation).toMatchObject({ kind: 'error', error: {
                code, message: t(code === 'database_connection_unavailable' ? 'session.access.outcomeUnknown' : 'approvals.transientFailure'), retryable: true,
            } });
            expect(controller().model.grants).toHaveLength(0);
            expect(home.state.granted).toBe(false);
            // The failed intent settles; only the person's retry can send another write.
            await act(async () => { await Promise.resolve(); });
            expect(home.paths.filter(path => path === '/v2/sessions/access-grants/set')).toHaveLength(1);
        },
    );

    it.each([undefined, RECIPIENT_ID])('admits manual preparation through its exact Action before sealing: %s', async recipient => {
        const home = await setupHome({ sharing: true, encrypted: true, sharedWith: [RECIPIENT_ID] });
        home.state.granted = true;
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption?.statusKey).toBe('ready'));
        const actionId = recipient === undefined ? 'session.access.encryption.prepare' : 'session.access.encryption.reprepare';
        const scope = createAccountSettingsScope(home.profile.id, MANAGER.accountId)!;
        storage.getState().applySettingsForScope(scope, settingsParse({ actionsSettingsV1: {
            v: 1, actions: { [actionId]: { disabledSurfaces: ['ui'] } },
        } }), 2);
        const reads = home.envelopeStates.length;
        home.state.envelopePages.push(
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
        );
        await act(async () => { controller().actions.prepareAccess(recipient); });
        await vi.waitFor(() => expect(controller().model.encryption?.statusKey).toBe('failed'));
        expect(home.state.uploaded).toBeNull();
        expect(home.envelopeStates).toHaveLength(reads);
        // A refused repair never withdraws the neighboring grant operation.
        await act(async () => { controller().actions.setAccessLevel({ kind: 'account', accountId: RECIPIENT_ID }, 'edit'); });
        await vi.waitFor(() => expect(home.state.grantAccessLevel).toBe('edit'));
        await vi.waitFor(() => expect(home.state.uploaded?.recipientAccountId).toBe(RECIPIENT_ID));
    });
    it('keeps a closed Share summary current without loading editor details, and retains its draft on reopen', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.primaryTeamId = 'team-acme';
        TEAM_DIRECTORY.items = [{ id: 'team-acme', name: 'Acme',
            policy: { sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' } }];
        let latest: SessionAccessEditorController | null = null;
        const onRender = (controller: SessionAccessEditorController) => { latest = controller; };
        const screen = await renderScreen(<Probe serverId={home.profile.id} detailsDemanded={false} onRender={onRender} />);
        await vi.waitFor(() => expect(latest!.model.grants).toHaveLength(1));
        expect(home.envelopeStates).toHaveLength(0);
        expect(home.teamPaths).toHaveLength(0);
        expect(home.candidatePaths).toHaveLength(0);

        await screen.update(<Probe serverId={home.profile.id} detailsDemanded onRender={onRender} />);
        await vi.waitFor(() => expect(home.envelopeStates).toHaveLength(1));
        await vi.waitFor(() => expect(latest!.model.encryption?.statusKey).toBe('ready'));
        await vi.waitFor(() => expect(home.teamPaths).toHaveLength(1));
        await vi.waitFor(() => expect(home.candidatePaths.length).toBeGreaterThan(0));
        await act(async () => { latest!.actions.setQuery('Alice'); });
        await screen.update(<Probe serverId={home.profile.id} detailsDemanded={false} onRender={onRender} />);
        const detailCounts = [home.envelopeStates.length, home.teamPaths.length, home.candidatePaths.length];
        home.state.granted = false;
        await act(async () => { publishHomeAccountChange(home.profile.id, [SESSION_ID]); });
        await vi.waitFor(() => expect(latest!.model.grants).toHaveLength(0));
        expect([home.envelopeStates.length, home.teamPaths.length, home.candidatePaths.length]).toEqual(detailCounts);
        expect(latest!.query.read()).toBe('Alice');

        home.state.envelopePages.push({ summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        await screen.update(<Probe serverId={home.profile.id} detailsDemanded onRender={onRender} />);
        await vi.waitFor(() => expect(home.envelopeStates.length).toBeGreaterThan(detailCounts[0]!));
        await vi.waitFor(() => expect(latest!.model.encryption?.statusKey).toBe('needs_attention'));
        expect(latest!.query.read()).toBe('Alice');
    });

    it('starts preparation for a replacement Session while the previous scope is still in flight', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sharedWith: [RECIPIENT_ID] });
        home.state.envelopePages = [
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            // Replacement Session discovery.
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            // Replacement Session preparation and its final recheck.
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
            // The settled replacement pass re-reads its exceptions.
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
        ];
        let releasePreviousSession!: () => void;
        home.state.sessionSnapshotGates.set(SESSION_ID, new Promise<void>((resolve) => {
            releasePreviousSession = resolve;
        }));

        let latest: SessionAccessEditorController | null = null;
        const onRender = (controller: SessionAccessEditorController) => { latest = controller; };
        const screen = await renderScreen(<Probe serverId={home.profile.id} onRender={onRender} />);
        await vi.waitFor(() => expect(latest!.model.encryption?.actionLabel).toBe('Prepare now'));

        act(() => { latest!.actions.prepareAccess(); });
        await vi.waitFor(() => expect(home.paths).toContain(`/v2/sessions/${SESSION_ID}`));

        const replacementSessionId = 'replacement-session';
        await screen.update(<Probe serverId={home.profile.id} sessionId={replacementSessionId} onRender={onRender} />);
        await vi.waitFor(() => expect(latest!.model.encryption?.actionLabel).toBe('Prepare now'));
        act(() => { latest!.actions.prepareAccess(); });

        await vi.waitFor(() => expect(home.paths).toContain(`/v2/sessions/${replacementSessionId}`));
        await vi.waitFor(() => expect(latest!.model.encryption?.progressLabel).toBeUndefined());
        await act(async () => { releasePreviousSession(); });
    });

    it('keeps a plain Session free of encrypted-access warnings when discovery is not required', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sessionEncrypted: false });
        const controller = await mountController(home.profile.id);

        await vi.waitFor(() => expect(home.paths).toContain(`/v2/sessions/${SESSION_ID}/data-key/envelopes`));

        expect(controller().model.encryption).toBeUndefined();
        expect(controller().model.content.issue).toBeUndefined();
    });

    it('offers eligible ungranted Teams and confirms required-floor and external-policy consequences before mutation', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        TEAM_DIRECTORY.items = [{
            id: 'team-acme',
            name: 'Acme',
            policy: { sessionCreationPolicy: 'team_required', externalSharingPolicy: 'disabled' },
        }];
        const controller = await mountController(home.profile.id);

        expect(controller().model.context).toMatchObject({ primaryTeamId: null });
        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-acme', label: 'Acme' }),
        ])));
        expect(controller().model.grants).toHaveLength(0);
        await act(async () => { controller().actions.setContext('team-acme'); });
        expect(controller().model.context?.confirmation?.consequences).toEqual(expect.arrayContaining([
            t('session.access.required'),
            expect.stringContaining(t('teams.policy.externalSharingDisabled')),
        ]));
        expect(home.paths).not.toContain('/v2/sessions/access-context/set');
        await act(async () => { controller().actions.confirmContext(); });
        await vi.waitFor(() => expect(controller().model.context?.primaryTeamId).toBe('team-acme'));
        expect(home.paths).toContain('/v2/sessions/access-context/set');
        expect(home.teamPaths).toContain('/v1/teams/list');
    });

    it('keeps a successful context change quiet while its admitted policy is revalidated', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        TEAM_DIRECTORY.items = [{
            id: 'team-acme',
            name: 'Acme',
            policy: { sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' },
        }];
        let releasePolicyInspection = () => {};
        home.state.candidatePolicyGate = new Promise<void>((resolve) => { releasePolicyInspection = resolve; });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-acme', label: 'Acme' }),
        ])));

        act(() => { controller().actions.setContext('team-acme'); });
        await vi.waitFor(() => expect(controller().model.context?.primaryTeamId).toBe('team-acme'));
        await vi.waitFor(() => expect(home.candidatePaths).toHaveLength(1));

        expect(controller().model.notice).toBeUndefined();
        await act(async () => { releasePolicyInspection(); });
        await vi.waitFor(() => expect(controller().model.context?.operation).toBe('idle'));
        expect(controller().model.notice).toBeUndefined();
        expect(home.candidatePaths).toHaveLength(1);
    });

    it('keeps a typed context denial visible without changing the acknowledged context', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        TEAM_DIRECTORY.items = [{
            id: 'team-acme',
            name: 'Acme',
            policy: { sessionCreationPolicy: 'team_required', externalSharingPolicy: 'disabled' },
        }];
        home.state.contextMode = 'denied';
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-acme' }),
        ])));

        await act(async () => { controller().actions.setContext('team-acme'); });
        await act(async () => { controller().actions.confirmContext(); });
        await vi.waitFor(() => expect(controller().model.context?.error?.code)
            .toBe('session_access_external_sharing_disabled'));

        expect(controller().model.context?.primaryTeamId).toBeNull();
        expect(controller().model.context?.error?.message).toContain(t('teams.policy.externalSharingDisabled'));
    });

    it('reconciles an unknown context response from the authoritative inspection', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        TEAM_DIRECTORY.items = [{
            id: 'team-acme',
            name: 'Acme',
            policy: { sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' },
        }];
        home.state.contextMode = 'malformed_after_commit';
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-acme' }),
        ])));

        await act(async () => { controller().actions.setContext('team-acme'); });
        await vi.waitFor(() => expect(controller().model.context?.primaryTeamId).toBe('team-acme'));

        expect(controller().model.context?.operation).toBe('idle');
        expect(controller().model.context?.error).toBeUndefined();
        expect(home.paths.filter((path) => path === '/v2/sessions/access-grants/list')).toHaveLength(2);
    });

    it('keeps an outcome-unknown context error when inspection disproves the requested change', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        TEAM_DIRECTORY.items = [{
            id: 'team-acme',
            name: 'Acme',
            policy: { sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' },
        }];
        home.state.contextMode = 'malformed_without_commit';
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-acme' }),
        ])));

        await act(async () => { controller().actions.setContext('team-acme'); });
        await vi.waitFor(() => expect(controller().model.context?.operation).toBe('error'));

        expect(controller().model.context?.primaryTeamId).toBeNull();
        expect(controller().model.context?.error).toMatchObject({
            code: 'outcome_unknown', retryable: true,
        });
    });

    it('allows Personal recovery when the current Team relaxed a stale required marker', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.primaryTeamId = 'team-acme';
        home.state.includeRequiredTeamGrant = true;
        TEAM_DIRECTORY.items = [{
            id: 'team-acme', name: 'Acme',
            policy: { sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' },
        }];
        const controller = await mountController(home.profile.id);

        await vi.waitFor(() => expect(controller().model.context?.options.find((option) => option.teamId === null)?.blockedReason)
            .toBeUndefined());
        act(() => { controller().actions.setContext(null); });
        await vi.waitFor(() => expect(controller().model.context?.primaryTeamId).toBeNull());
        expect(home.paths).toContain('/v2/sessions/access-context/set');
    });

    it('keeps an active team_required context locked from Personal and replacement Teams', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.primaryTeamId = 'team-acme';
        home.state.includeRequiredTeamGrant = true;
        TEAM_DIRECTORY.items = [
            { id: 'team-acme', name: 'Acme', policy: { sessionCreationPolicy: 'team_required', externalSharingPolicy: 'allowed' } },
            { id: 'team-design', name: 'Design', policy: { sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' } },
        ];
        const controller = await mountController(home.profile.id);

        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: null, blockedReason: expect.objectContaining({ code: 'session_access_team_policy_required' }) }),
            expect.objectContaining({ teamId: 'team-design', blockedReason: expect.objectContaining({ code: 'session_access_team_policy_required' }) }),
        ])));
        act(() => { controller().actions.setContext(null); });
        act(() => { controller().actions.setContext('team-design'); });
        expect(home.paths).not.toContain('/v2/sessions/access-context/set');
    });

    it('allows context recovery when the complete active Team directory no longer contains the current Team', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.primaryTeamId = 'team-acme';
        home.state.includeRequiredTeamGrant = true;
        home.state.contextArchived = true;
        const controller = await mountController(home.profile.id);

        await vi.waitFor(() => expect(controller().model.context?.options.find((option) => option.teamId === null)?.blockedReason)
            .toBeUndefined());
        act(() => { controller().actions.setContext(null); });
        await vi.waitFor(() => expect(controller().model.context?.primaryTeamId).toBeNull());
    });

    it('says under the context, not only inside the list, that a Team the person left is no longer a primary Team', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        TEAM_DIRECTORY.items = [{ id: 'team-design', name: 'Design', policy: {
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
        } }];
        const controller = await mountController(home.profile.id);
        const gone = t('session.access.contextTeamUnavailable', { team: 'Acme' });
        await vi.waitFor(() => expect(controller().model.context?.unavailableReason?.message).toBe(gone));
        expect(controller().model.context?.options.find((option) => option.teamId === 'team-acme')?.blockedReason?.message).toBe(gone);
    });

    it('makes refused context-policy candidates unavailable and explains the archived Team by name', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        home.state.includeRequiredTeamGrant = true;
        home.state.contextArchived = true;
        TEAM_DIRECTORY.items = [{ id: 'team-design', name: 'Design', policy: {
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
        } }];
        const controller = await mountController(home.profile.id);
        const candidates = await controller().model.directory.sections.find((section) => section.kind === 'team')!
            .resolveCandidates!('', new AbortController().signal);
        expect(candidates.find((row) => row.principal.key === 'team:team-design')?.addition).toMatchObject({
            kind: 'blocked', reason: { code: 'session_access_external_sharing_disabled', message: 'Acme is archived.' },
        });
        await vi.waitFor(() => expect(controller().model.context?.options.find((option) => option.teamId === 'team-acme'))
            .toMatchObject({ label: 'Acme', blockedReason: { message: 'Acme is archived.' } }));
        expect(controller().model.notice?.message).toBe('Acme is archived.');
    });

    it('uses the server candidate verdict rather than blocking every member under disabled outside sharing', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        TEAM_DIRECTORY.items = [
            { id: 'team-acme', name: 'Acme', policy: { sessionCreationPolicy: 'team_default', externalSharingPolicy: 'disabled' } },
            { id: 'team-design', name: 'Design', policy: { sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' } },
        ];
        const controller = await mountController(home.profile.id);
        const candidates = await controller().model.directory.sections.find((section) => section.kind === 'team')!
            .resolveCandidates!('', new AbortController().signal);
        expect(candidates.find((row) => row.principal.key === 'team:team-acme')?.addition).toEqual({ kind: 'allowed' });
        expect(candidates.find((row) => row.principal.key === 'team:team-design')?.addition.kind).toBe('blocked');
    });

    it.each(['allowed', 'denied'] as const)('uses the %s writer result on Add after a roster refresh', async outcome => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        TEAM_DIRECTORY.items = [{ id: 'team-design', name: 'Design', policy: {
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
        } }];
        const controller = await mountController(home.profile.id);
        const teamSection = () => controller().model.directory.sections.find(section => section.kind === 'team')!;
        const [row] = await teamSection().resolveCandidates!('', new AbortController().signal);
        expect(row?.addition.kind).toBe('allowed');
        const inspected = home.inspectedCandidateSubjects.length;

        home.state.includeContextGroupGrant = true;
        await act(async () => { publishHomeAccountChange(home.profile.id, [SESSION_ID]); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.grant.kind).toBe('group'));

        if (outcome === 'denied') {
            home.state.contextArchived = true;
            home.state.grantFailure = { status: 403, code: 'session_access_external_sharing_disabled' };
        }
        await act(async () => { controller().actions.addPrincipal(row!.principal.ref); });
        if (outcome === 'denied') {
            await vi.waitFor(() => expect(teamSection().candidates[0]?.operation).toMatchObject({
                kind: 'error', error: { code: 'session_access_external_sharing_disabled', retryable: false },
            }));
            expect(controller().model.grants).toHaveLength(1);
        } else {
            await vi.waitFor(() => expect(controller().model.grants).toHaveLength(2));
        }
        expect(home.inspectedCandidateSubjects).toHaveLength(inspected);
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/set')).toHaveLength(1);
    });

    it.each([
        { status: 403, code: 'session_access_authentication_required', message: 'session.access.authenticationRequired' },
        { status: 503, code: 'session_access_authentication_unavailable', message: 'session.access.authenticationUnavailable' },
        { status: 403, code: 'session_access_forbidden', message: 'errors.permissionDenied' },
        { status: 404, code: 'not_found', presentedCode: 'session_access_sharing_unavailable', message: 'session.collaboration.accessUnavailableReason' },
        { status: 500, code: 'Internal Server Error', presentedCode: 'session_access_request_failed', message: 'errors.operationFailed', retry: true },
    ] as const)('keeps the $status $code candidate inspection result and its recovery under the context', async (scenario) => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        // Acme stays an active Team, so a retry that succeeds leaves no reason under the context.
        TEAM_DIRECTORY.items = [{ id: 'team-acme', name: 'Acme', policy: {
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
        } }];
        home.state.candidatePolicyFailure = { status: scenario.status, code: scenario.code };
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.unavailableReason).toMatchObject({
            code: 'presentedCode' in scenario ? scenario.presentedCode : scenario.code,
            message: t(scenario.message),
        }));
        const action = controller().model.context?.unavailableReason?.action;
        if ('retry' in scenario) {
            expect(action?.label).toBe(t('common.retry'));
            home.state.candidatePolicyFailure = null;
            await act(async () => { action?.onPress(); });
            await vi.waitFor(() => expect(controller().model.context?.unavailableReason).toBeUndefined());
            expect(home.candidatePaths).toHaveLength(2);
        } else {
            expect(action?.label).not.toBe(t('common.retry'));
        }
    });

    it.each([
        { code: 'session_access_authentication_required', message: 'session.access.authenticationRequired', signIn: true },
        { code: 'session_access_authentication_unavailable', message: 'session.access.authenticationUnavailable', signIn: false },
    ] as const)('uses the exact Team context admission for $code', async ({ code, message, signIn }) => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        home.state.contextAuthenticationRefusal = code;
        TEAM_DIRECTORY.items = [{ id: 'team-acme', name: 'Acme', policy: {
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'team_admins_only',
        } }];
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.unavailableReason).toMatchObject({
            code, message: t(message),
        }));
        expect(controller().model.context?.unavailableReason?.action?.label).toBe(signIn ? t('teams.errors.signInRequiredAction') : undefined);
    });

    it('does not offer additions when an older Home cannot inspect the context policy', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        home.state.candidatePolicyUnavailable = true;
        TEAM_DIRECTORY.items = [{ id: 'team-design', name: 'Design', policy: { sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' } }];
        const controller = await mountController(home.profile.id);
        const candidates = await controller().model.directory.sections.find((section) => section.kind === 'team')!
            .resolveCandidates!('', new AbortController().signal);
        expect(candidates[0]?.addition).toMatchObject({ kind: 'blocked', reason: { code: 'session_access_context_policy_unavailable' } });
        expect(controller().model.notice?.message).toBeTruthy();
    });

    it('retains a missing context Team name from its Group grant while policy inspection is unavailable', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.primaryTeamId = 'team-acme';
        home.state.includeContextGroupGrant = true;
        home.state.candidatePolicyUnavailable = true;
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.context?.options.find((option) => option.teamId === 'team-acme'))
            .toMatchObject({ label: 'Product Reliability', blockedReason: { code: 'session_access_context_policy_unavailable' } }));
    });

    it('fails closed while the exact current Team policy is transiently unknown', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.primaryTeamId = 'team-acme';
        home.state.includeRequiredTeamGrant = true;
        TEAM_DIRECTORY.failed = true;
        const controller = await mountController(home.profile.id);

        await vi.waitFor(() => expect(controller().model.context?.options.find((option) => option.teamId === null)?.blockedReason)
            .toMatchObject({ code: 'session_access_context_policy_unavailable' }));
        act(() => { controller().actions.setContext(null); });
        expect(home.paths).not.toContain('/v2/sessions/access-context/set');
    });

    it('starts the recipient-key pass only after the Home acknowledges the grant, and renders the Home summary', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.envelopePages = [
            { summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            // The final recheck page is what the aggregate line must describe: other
            // recipients still need work that this pass did not discover in its slice.
            { summary: { prepared: 1, pending: 2, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
            // The settled pass re-reads the exceptions listed beneath the aggregate.
            { summary: { prepared: 1, pending: 2, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
        ];
        const controller = await mountController(home.profile.id);

        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(1));
        await vi.waitFor(() => expect(controller().model.encryption?.actionLabel).toBeDefined());

        // The direct envelope is prepared before the atomic grant, while the
        // broader audience pass follows the authoritative refresh.
        const sessionRead = home.paths.indexOf(`/v2/sessions/${SESSION_ID}`);
        const grantWrite = home.paths.indexOf('/v2/sessions/access-grants/set');
        const acknowledgedRefresh = home.paths.indexOf('/v2/sessions/access-grants/list', grantWrite + 1);
        const preparationRead = home.paths.indexOf(`/v2/sessions/${SESSION_ID}/data-key/envelopes`, acknowledgedRefresh + 1);
        const preparationWrite = home.paths.indexOf(`PATCH /v2/sessions/${SESSION_ID}/data-key/envelopes`);
        // Assert the user-visible security/lifecycle order without requiring an
        // incidental number of read-only policy or projection requests.
        expect(sessionRead).toBeGreaterThanOrEqual(0);
        expect(grantWrite).toBeGreaterThan(sessionRead);
        expect(acknowledgedRefresh).toBeGreaterThan(grantWrite);
        expect(preparationRead).toBeGreaterThan(acknowledgedRefresh);
        expect(preparationWrite).toBeGreaterThan(preparationRead);
        // The recipient really was sealed the Session's own key by the canonical owner.
        expect(home.state.uploaded?.recipientAccountId).toBe(RECIPIENT_ID);
        expect(home.state.directEnvelope).toEqual(expect.any(String));
        // One Session-scoped line from the Home's summary, not a count of grant rows:
        // the recheck reported one prepared and two still pending across the whole audience.
        expect(controller().model.encryption?.summaryLabel).toBe('1 prepared · 2 pending');
        expect(controller().model.encryption?.actionLabel).toBe('Prepare now');
        // The diagnostic is reachable from the mounted editor, not only from a defect.
        expect(controller().model.encryption?.showAllLabel).toBe('Show encryption per person');
        expect(controller().model.grants).toHaveLength(1);
        expect(controller().model.grants[0]?.operation).toEqual({ kind: 'idle' });
    });

    it('keeps an acknowledged grant successful when preparation fails', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.envelopeStatus = 500;
        const controller = await mountController(home.profile.id);

        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(1));
        await vi.waitFor(() => expect(controller().model.encryption?.error?.code)
            .toBe('session_data_key_envelope_request_failed'));

        // The grant committed. Only the separate encryption obligation failed.
        expect(controller().model.grants).toHaveLength(1);
        expect(controller().model.grants[0]?.operation).toEqual({ kind: 'idle' });
        expect(controller().model.content.issue).toBeUndefined();
    });

    it('settles a changed access level and Team with the new list, not with the encryption read after it', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.contextMode = 'malformed_after_commit';
        TEAM_DIRECTORY.items = [{
            id: 'team-acme',
            name: 'Acme',
            policy: { sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' },
        }];
        const summary = { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 };
        for (let read = 0; read < 4; read += 1) home.state.envelopePages.push({ summary, items: [] });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));
        await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-acme' }),
        ])));

        const encryptionRead = createDeferred<void>();
        home.state.envelopeReadGate = encryptionRead.promise;
        try {
            await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
            await vi.waitFor(() => expect(controller().model.grants[0]).toMatchObject({ level: { value: 'edit' }, operation: { kind: 'idle' } }));

            // The Home's answer was unreadable, but its list proves the Team: no error may stand beside it.
            await act(async () => { controller().actions.setContext('team-acme'); });
            await vi.waitFor(() => expect(controller().model.context).toMatchObject({ primaryTeamId: 'team-acme', operation: 'idle' }));
            expect(controller().model.context?.error).toBeUndefined();
        } finally {
            await act(async () => { encryptionRead.resolve(); });
        }
    });

    it('clears the typed search only after an add, never under a level change', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.envelopePages.push({ summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));

        await act(async () => { controller().actions.setQuery('ada'); });
        expect(controller().query.read()).toBe('ada');

        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'edit' }));
        // Editing a live row is not a new search: the candidate list the user was
        // reading must not be rebuilt under the pointer.
        expect(controller().query.read()).toBe('ada');

        const operationBeforeAdd = controller().model.grants[0]?.operation;
        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        try {
            await vi.waitFor(() => expect(controller().query.read()).toBe(''));
        } catch {
            const { runWithServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
            const { readSessionSnapshotForAuthority, SessionSnapshotReadError } = await import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority');
            const { serverFetch } = await import('@/sync/http/client');
            const snapshotProbe = await runWithServerRequestAuthorityForServerAccountScope({
                scope: { serverId: home.profile.id, accountId: MANAGER.accountId }, activeRequest: serverFetch,
            }, (authority) => readSessionSnapshotForAuthority({ authority, sessionId: SESSION_ID })).then(
                (snapshot) => ({ ok: true, sessionId: snapshot.session.id }),
                (error: unknown) => ({ ok: false, errorClass: error instanceof Error ? error.name : typeof error,
                    ...(error instanceof SessionSnapshotReadError ? { errorCode: error.errorCode, httpStatus: error.httpStatus }
                        : error instanceof Error ? { message: error.message } : {}) }),
            );
            expect(controller().query.read(), JSON.stringify({
                operationBeforeAdd, snapshotProbe, grants: controller().model.grants,
                issue: controller().model.content.issue, paths: home.paths,
            })).toBe('');
        }
    });

    it('keeps a changed level saving until the list shows it, also when the Home wake reads the list again meanwhile', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.granted = true;
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));
        const lists = () => home.paths.filter((path) => path === '/v2/sessions/access-grants/list').length;
        const reads = lists();
        const own = createDeferred<void>();
        const wake = createDeferred<void>();
        home.state.grantListGates.push(own.promise, wake.promise);

        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
        await vi.waitFor(() => expect(lists()).toBe(reads + 1));
        await act(async () => { publishHomeAccountChange(home.profile.id, [SESSION_ID]); });
        await vi.waitFor(() => expect(lists()).toBe(reads + 2));

        // The overtaken read says nothing: the old level must not come back as if the change had failed.
        await act(async () => { own.resolve(); await new Promise((done) => setTimeout(done, 50)); });
        expect(controller().model.grants[0]).toMatchObject({ level: { value: 'view' }, operation: { kind: 'saving' } });
        await act(async () => { wake.resolve(); });
        await vi.waitFor(() => expect(controller().model.grants[0]).toMatchObject({ level: { value: 'edit' }, operation: { kind: 'idle' } }));
    });

    it('settles a lost set response when the authoritative inspection proves the exact mutation committed', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.grantMode = 'malformed_after_commit';
        home.state.envelopePages.push({ summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));

        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'edit' }));
        expect(controller().model.grants[0]?.operation).toEqual({ kind: 'idle' });
    });

    it('keeps a retryable row error when the authoritative inspection disproves the requested mutation', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.grantMode = 'malformed_without_commit';
        home.state.envelopePages.push({ summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));

        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.operation.kind).toBe('error'));
        expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' });
        expect(controller().model.grants[0]?.operation).toMatchObject({
            kind: 'error', error: { code: 'outcome_unknown', retryable: true },
        });
    });

    it('retries the exact original mutation from the row-local recovery action', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.grantMode = 'malformed_without_commit';
        home.state.envelopePages.push({ summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));

        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.operation.kind).toBe('error'));

        home.state.grantMode = 'normal';
        await act(async () => { controller().actions.retryMutation(GRANT_ROW.grant.subject); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'edit' }));
        expect(controller().model.grants[0]?.operation).toEqual({ kind: 'idle' });
    });

    it('refreshes the aggregate but does not seal anything for an audience a revocation just made smaller', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.envelopePages.push({ summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(1));

        await act(async () => { controller().actions.requestRemove(GRANT_ROW.grant.subject); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(0));

        // The removed recipient's stored tuple goes inert at the key owner. The
        // authoritative aggregate refreshes, but nothing is sealed to anyone and no page is patched.
        expect(home.paths.some((path) => path.startsWith('PATCH '))).toBe(false);
        expect(home.state.uploaded).toBeNull();
        // A healthy audience stays quiet: one ready line and no preparation action.
        expect(controller().model.encryption?.actionLabel).toBeUndefined();
        expect(controller().model.encryption?.summaryLabel).toBe('Ready for everyone with access');
    });

    it('refreshes an open editor when the exact Session is invalidated elsewhere, and ignores unrelated wakes', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sessionEncrypted: false });
        home.state.granted = true;
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(1));
        const listPath = '/v2/sessions/access-grants/list';
        const listsAfterMount = home.paths.filter((path) => path === listPath).length;

        // Another manager revoked this grant. The content-free Account-change wake
        // is the only hint; the authoritative list stays the access state owner.
        home.state.granted = false;
        await act(async () => { publishHomeAccountChange(home.profile.id, [SESSION_ID]); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(0));

        // A wake that names only other Sessions, or another Home entirely, must not
        // make this editor refetch its private roster.
        const listsAfterRevocation = home.paths.filter((path) => path === listPath).length;
        await act(async () => {
            publishHomeAccountChange(home.profile.id, ['some-other-session']);
            publishHomeAccountChange('another-home', [SESSION_ID]);
        });
        expect(home.paths.filter((path) => path === listPath)).toHaveLength(listsAfterRevocation);
        expect(listsAfterRevocation).toBeGreaterThan(listsAfterMount);
    });

    it('loads the all-people diagnostic only when asked, then pages and collapses it', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.envelopePages.push(
            // The explicit diagnostic: healthy rows included, and more behind a cursor.
            { summary: { prepared: 2, pending: 0, invalid: 0, recipientKeyUnavailable: 0 },
                items: [{ ...createRecipientEnvelopeItem('first'), envelopeState: 'prepared' }],
                nextCursor: encodeSessionDataKeyEnvelopeCursorV1('first') },
            { summary: { prepared: 2, pending: 0, invalid: 0, recipientKeyUnavailable: 0 },
                items: [{ ...createRecipientEnvelopeItem('second'), envelopeState: 'prepared' }] },
        );
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption).toBeDefined());

        // Discovery never asks for healthy rows: the aggregate alone drives the line.
        expect(home.envelopeStates).toEqual(['action_required']);
        expect(controller().model.encryption?.recipients).toBeUndefined();

        await act(async () => { controller().actions.toggleAllRecipients(); });
        await vi.waitFor(() => expect(controller().model.encryption?.recipients?.rows).toHaveLength(1));
        expect(home.envelopeStates).toEqual(['action_required', 'all']);
        expect(controller().model.encryption?.recipients?.hasMore).toBe(true);
        expect(controller().model.encryption?.showAllLabel).toBe('Hide encryption per person');

        await act(async () => { controller().actions.loadMoreRecipients(); });
        await vi.waitFor(() => expect(controller().model.encryption?.recipients?.rows).toHaveLength(2));
        expect(controller().model.encryption?.recipients?.rows.map((row) => row.recipientAccountId))
            .toEqual(['first', 'second']);
        expect(controller().model.encryption?.recipients?.hasMore).toBe(false);

        // The mounted controller carries an exact repair intent through the real crypto/API
        // owner. The selected prepared recipient is behind another diagnostic page, and the
        // final diagnostic recheck still contains healthy rows after the acknowledged write.
        const firstPage: EnvelopePage = {
            summary: { prepared: 2, pending: 0, invalid: 0, recipientKeyUnavailable: 0 },
            items: [{ ...createRecipientEnvelopeItem('first'), envelopeState: 'prepared' }],
            nextCursor: encodeSessionDataKeyEnvelopeCursorV1('first'),
        };
        home.state.envelopePages.push(firstPage, {
            summary: firstPage.summary,
            items: [{ ...createRecipientEnvelopeItem('second'), envelopeState: 'prepared' }],
        }, firstPage, firstPage);
        await act(async () => { controller().actions.prepareAccess('second'); });
        await vi.waitFor(() => expect(home.state.uploaded?.recipientAccountId).toBe('second'));
        await vi.waitFor(() => expect(controller().model.encryption?.progressLabel).toBeUndefined());
        // The open view is re-read once the pass settles, through the same `all` transport.
        await vi.waitFor(() => expect(home.envelopeStates.slice(-4)).toEqual(['all', 'all', 'all', 'all']));
        expect(home.paths.filter(path => path === `PATCH /v2/sessions/${SESSION_ID}/data-key/envelopes`)).toHaveLength(1);
        expect(controller().model.encryption?.error).toBeUndefined();

        // Hiding the all-people view re-reads the current exceptions rather than
        // rendering an audience that may have changed meanwhile.
        home.state.envelopePages.push({ summary: { prepared: 2, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        await act(async () => { controller().actions.toggleAllRecipients(); });
        await vi.waitFor(() => expect(controller().model.encryption?.recipients).toBeUndefined());
        expect(home.envelopeStates.at(-1)).toBe('action_required');
        expect(controller().model.encryption?.showAllLabel).toBe('Show encryption per person');
    });

    it('batches 500 Team recipients only in the visible census and resolves just the next page', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.includeRequiredTeamGrant = true;
        home.state.additionalTeamIds = ['team-design'];
        const item = createRecipientEnvelopeItem();
        const accountIds = Array.from({ length: 500 }, (_, index) => `recipient-${index}`);
        TEAM_MEMBER_LOOKUPS.members = [...accountIds.slice(0, -1), 'second-page'].map(accountId => ({
            accountId, account: { name: `Team ${accountId}`, firstName: 'Team', lastName: accountId, username: accountId, avatarUrl: null },
        }));
        const page = {
            summary: { prepared: 0, pending: 501, invalid: 0, recipientKeyUnavailable: 0 },
            items: accountIds.map(recipientAccountId => ({ ...item, recipientAccountId })),
            nextCursor: encodeSessionDataKeyEnvelopeCursorV1(accountIds.at(-1)!),
        };
        home.state.envelopePages = [page, page, {
            summary: page.summary, items: [{ ...item, recipientAccountId: 'second-page' }],
        }];
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption?.recipients?.rows).toHaveLength(500));
        expect(TEAM_MEMBER_LOOKUPS.queries).toEqual([]);
        expect(TEAM_MEMBER_LOOKUPS.principalBatches).toEqual([]);
        await act(async () => { controller().actions.toggleAllRecipients(); });
        await vi.waitFor(() => expect(controller().model.encryption?.recipients?.rows[0]?.label).toBe('Team recipient-0'));
        expect(controller().model.encryption?.recipients?.rows[499]?.label).toBe('recipient-499');
        expect(TEAM_MEMBER_LOOKUPS.principalBatches).toEqual([accountIds]);
        await act(async () => { controller().actions.loadMoreRecipients(); });
        await vi.waitFor(() => expect(controller().model.encryption?.recipients?.rows[500]?.label).toBe('Team second-page'));
        expect(TEAM_MEMBER_LOOKUPS.principalBatches).toEqual([accountIds, ['second-page']]);
        expect(TEAM_MEMBER_LOOKUPS.queries).toEqual([]);
    });

    it('cancels recipient identity disclosure when the census closes', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.includeRequiredTeamGrant = true;
        let release!: () => void;
        TEAM_MEMBER_LOOKUPS.principalGate = new Promise<void>(resolve => { release = resolve; });
        TEAM_MEMBER_LOOKUPS.members = [{ accountId: 'carol',
            account: { name: 'Carol Shaw', firstName: 'Carol', lastName: 'Shaw', username: 'carol', avatarUrl: null } }];
        home.state.envelopePages.push({ summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 },
            items: [{ ...createRecipientEnvelopeItem('carol') }] },
        { summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] });
        const controller = await mountController(home.profile.id);
        await act(async () => { controller().actions.toggleAllRecipients(); });
        await vi.waitFor(() => expect(TEAM_MEMBER_LOOKUPS.principalBatches).toEqual([['carol']]));
        await act(async () => { controller().actions.toggleAllRecipients(); });
        expect(TEAM_MEMBER_LOOKUPS.principalSignals[0]?.aborted).toBe(true);
        await act(async () => { release(); });
        expect(controller().model.encryption?.recipients).toBeUndefined();
    });

    it('settles an acknowledged no-op grant without refreshing or preparing keys', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        home.state.mutationChanged = false;
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption).toBeDefined());
        const reads = home.paths.filter(path => path === '/v2/sessions/access-grants/list').length;
        const envelopeReads = home.envelopeStates.length;
        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'view'); });
        await vi.waitFor(() => expect(home.paths).toContain('/v2/sessions/access-grants/set'));
        await vi.waitFor(() => expect(controller().model.grants[0]?.operation.kind).toBe('idle'));
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/list')).toHaveLength(reads);
        expect(home.envelopeStates).toHaveLength(envelopeReads);
    });

    it('refreshes a no-op grant when its acknowledged values differ from the retained row', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.granted = true;
        home.state.mutationChanged = false;
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'view' }));
        const reads = home.paths.filter(path => path === '/v2/sessions/access-grants/list').length;
        home.state.grantAccessLevel = 'edit';
        await act(async () => { controller().actions.setAccessLevel(GRANT_ROW.grant.subject, 'edit'); });
        await vi.waitFor(() => expect(controller().model.grants[0]?.level).toMatchObject({ value: 'edit' }));
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/list')).toHaveLength(reads + 1);
    });

    it.each(['remove', 'context'] as const)('consumes a no-op %s acknowledgement already reconciled by the Home wake', async kind => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.granted = true;
        home.state.mutationChanged = false;
        TEAM_DIRECTORY.items = [{ id: 'team-acme', name: 'Acme', policy: {
            sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
        } }];
        let release!: () => void;
        home.state.mutationGate = new Promise<void>(resolve => { release = resolve; });
        const controller = await mountController(home.profile.id);
        if (kind === 'remove') {
            home.state.granted = false;
            await act(async () => { controller().actions.requestRemove(GRANT_ROW.grant.subject); });
        } else {
            await vi.waitFor(() => expect(controller().model.context?.options).toEqual(expect.arrayContaining([
                expect.objectContaining({ teamId: 'team-acme' }),
            ])));
            home.state.primaryTeamId = 'team-acme';
            await act(async () => { controller().actions.setContext('team-acme'); });
        }
        const mutationPath = kind === 'remove' ? '/v2/sessions/access-grants/remove' : '/v2/sessions/access-context/set';
        await vi.waitFor(() => expect(home.paths).toContain(mutationPath));
        // Another device's committed transition is already visible before this
        // idempotent request's acknowledgement arrives.
        await act(async () => { publishHomeAccountChange(home.profile.id, [SESSION_ID]); });
        await vi.waitFor(() => kind === 'remove'
            ? expect(controller().model.grants).toHaveLength(0)
            : expect(controller().model.context?.primaryTeamId).toBe('team-acme'));
        const reads = home.paths.filter(path => path === '/v2/sessions/access-grants/list').length;
        await act(async () => { release(); });
        if (kind === 'context') await vi.waitFor(() => expect(controller().model.context?.operation).toBe('idle'));
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/list')).toHaveLength(reads);
    });

    it('lists the discovered exceptions beneath the aggregate by default and re-reads them after a pass', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sharedWith: [RECIPIENT_ID] });
        home.state.granted = true;
        home.state.envelopePages = [
            // Discovery already carries the exception rows the aggregate counts.
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
        ];
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption?.recipients?.rows).toHaveLength(1));

        // No second request: the default expansion is the discovery page itself.
        expect(home.envelopeStates).toEqual(['action_required']);
        expect(controller().model.encryption?.recipients?.rows[0]).toMatchObject({
            recipientAccountId: RECIPIENT_ID, state: 'pending', label: 'Alice',
        });
        expect(controller().model.encryption?.recipients?.hasMore).toBe(false);
        expect(controller().model.encryption?.showAllLabel).toBe('Show encryption per person');

        // The pass seals the pending recipient; the rows beneath the aggregate must
        // then say what the Home says now, not what discovery said before the pass.
        home.state.envelopePages.push(
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
        );
        await act(async () => { controller().actions.prepareAccess(); });
        await vi.waitFor(() => expect({ uploaded: home.state.uploaded?.recipientAccountId,
            preparationError: controller().model.encryption?.error }).toMatchObject({ uploaded: RECIPIENT_ID }));
        await vi.waitFor(() => expect(controller().model.encryption?.summaryLabel).toBe('Ready for everyone with access'));
        await vi.waitFor(() => expect(controller().model.encryption?.recipients).toBeUndefined());
        expect(home.envelopeStates.at(-1)).toBe('action_required');
    });
});

/**
 * The Account's own explicit choice, in the canonical Actions settings owner, to
 * confirm these in-app Actions — activated for the live Account the way the sync
 * owner activates it (`activateAccountSettingsScope`: settings and profile scopes
 * together), so the real executor reads the person’s saved UI Ask.
 */
async function requireSharedActionConfirmation(scope: Readonly<{ serverId: string; accountId: string }>, actionIds: readonly string[]) {
    const settingsScope = createAccountSettingsScope(scope.serverId, scope.accountId);
    if (!settingsScope) throw new Error('The settings scope owner rejected this Home/Account pair');
    storage.getState().applySettingsForScope(settingsScope, {
        ...settingsParse({}),
        actionsSettingsV1: {
            v: 1,
            actions: Object.fromEntries(actionIds.map((actionId) => [actionId, {
                enabledPlacements: [], disabledSurfaces: [], disabledPlacements: [],
                approvalRequiredSurfaces: ['ui'], toolExposureModes: {},
            }])),
            approvalWaivedSurfaces: {},
        },
    // A later settings version than the waiver `setupHome` stored: the scoped
    // settings owner accepts only a newer version.
    }, 2);
    await storage.getState().activateSettingsScope(settingsScope, []);
    storage.getState().activateProfileScope(settingsScope, []);
}

/** The ids of the approval Artifacts this Home persisted, in creation order. */
function approvalIds(home: Readonly<{ artifacts: ReturnType<typeof createArtifactStoreBoundary> }>): string[] {
    return home.artifacts.list().map((row) => row.id);
}

function holdNativeConfirmation() {
    const answer = createDeferred<boolean>();
    vi.mocked(Modal.confirm).mockImplementationOnce(() => answer.promise);
    return answer;
}

function expectNoDurableApproval(home: Parameters<typeof approvalIds>[0], controller: SessionAccessEditorController) {
    expect(approvalIds(home)).toEqual([]);
    expect(controller.model.pendingApproval).toBeUndefined();
}

describe('useLiveSessionAccessEditorController native confirmation', () => {
    it('keeps the existing grant without offering Retry when its Ask is dismissed', async () => {
        const home = await setupHome({ sharing: true, encrypted: false });
        home.state.granted = true;
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, ['session.access.grant.set']);
        const { LiveSessionAccessEditor } = await import('./LiveSessionAccessEditor');
        const screen = await renderScreen(<AuthProvider initialCredentials={readManagerCredentials()}>
            <LiveSessionAccessEditor target={{ serverId: home.profile.id, sessionId: SESSION_ID }} presentation="full" />
        </AuthProvider>);
        const grantId = 'session-access-grant-account:alice';
        const editId = 'session-access-level:account:alice:edit';
        const retryId = 'session-access-retry:account:alice';
        await vi.waitFor(() => expect(screen.findByTestId(grantId)).not.toBeNull());
        await screen.pressByTestIdAsync(grantId);
        const answer = holdNativeConfirmation();
        await screen.pressByTestIdAsync(editId);
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        await act(async () => { answer.resolve(false); });
        await vi.waitFor(() => expect(screen.findByTestId(editId)?.props.accessibilityState?.disabled).not.toBe(true));
        expect(screen.findByTestId(retryId)).toBeNull();
        expect(home.state.grantAccessLevel).toBe('view');

        home.state.grantFailure = { code: 'unexpected', status: 500 };
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await screen.pressByTestIdAsync(editId);
        await vi.waitFor(() => expect(screen.findByTestId(retryId)).not.toBeNull());
    });

    it('settles a declined manual preparation without reading or writing envelopes', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, ['session.access.encryption.prepare']);
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption?.statusKey).toBe('ready'));
        const reads = home.envelopeStates.length;
        const answer = holdNativeConfirmation();
        await act(async () => { controller().actions.prepareAccess(); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        await act(async () => { answer.resolve(false); });
        await vi.waitFor(() => expect(controller().model.encryption?.statusKey).toBe('ready'));
        expect(controller().model.encryption?.error).toBeUndefined();
        expect(home.state.uploaded).toBeNull();
        expect(home.envelopeStates).toHaveLength(reads);
        expectNoDurableApproval(home, controller());
    });

    it.each([undefined, RECIPIENT_ID])('prepares encrypted access after the person confirms: %s', async recipient => {
        const home = await setupHome({ sharing: true, encrypted: true, sharedWith: [RECIPIENT_ID] });
        home.state.granted = true;
        const actionId = recipient === undefined ? 'session.access.encryption.prepare' : 'session.access.encryption.reprepare';
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, [actionId]);
        const controller = await mountController(home.profile.id);
        await vi.waitFor(() => expect(controller().model.encryption?.statusKey).toBe('ready'));
        home.state.envelopePages.push(
            { summary: { prepared: 0, pending: 1, invalid: 0, recipientKeyUnavailable: 0 }, items: [createRecipientEnvelopeItem()] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
            { summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, items: [] },
        );
        const answer = holdNativeConfirmation();
        await act(async () => { controller().actions.prepareAccess(recipient); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        expect(home.state.uploaded).toBeNull();
        expectNoDurableApproval(home, controller());

        await act(async () => { answer.resolve(true); });
        await vi.waitFor(() => expect(home.state.uploaded?.recipientAccountId).toBe(RECIPIENT_ID));
        await vi.waitFor(() => expect(controller().model.encryption?.statusKey).toBe('ready'));
        expect(home.paths.filter(path => path.startsWith('PATCH ') && path.endsWith('/data-key/envelopes'))).toHaveLength(1);
        expectNoDurableApproval(home, controller());
    });

    it('holds a repeated Add during native confirmation and applies the confirmed grant once', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sessionEncrypted: false });
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, ['session.access.grant.set']);
        const controller = await mountController(home.profile.id);
        const answer = holdNativeConfirmation();

        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        expect(home.paths).not.toContain('/v2/sessions/access-grants/set');
        expect(controller().model.grants).toHaveLength(0);
        expect(controller().model.content.issue).toBeUndefined();
        expectNoDurableApproval(home, controller());

        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        await act(async () => { answer.resolve(true); });

        await vi.waitFor(() => expect(controller().model.grants).toMatchObject([{ operation: { kind: 'idle' } }]));
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/set')).toHaveLength(1);
        expectNoDurableApproval(home, controller());
    });

    it('leaves access unchanged on decline and lets the person try Add again', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sessionEncrypted: false });
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, ['session.access.grant.set']);
        const controller = await mountController(home.profile.id);
        const answer = holdNativeConfirmation();

        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        await act(async () => { answer.resolve(false); });
        expect(controller().model.grants).toHaveLength(0);
        expect(controller().model.content.issue).toBeUndefined();
        expect(home.paths).not.toContain('/v2/sessions/access-grants/set');
        expectNoDurableApproval(home, controller());

        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(1));
        expect(Modal.confirm).toHaveBeenCalledTimes(2);
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/set')).toHaveLength(1);
        expectNoDurableApproval(home, controller());
    });

    it('holds the same access widening for durable approval when requested by automation', async () => {
        const home = await setupHome({ sharing: true, encrypted: true, sessionEncrypted: false, sealsOwnContent: true });
        const controller = await mountController(home.profile.id);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => null });
        const result = await executor.execute('session.access.grant.set', {
            sessionId: SESSION_ID, subject: { kind: 'account', accountId: RECIPIENT_ID },
            accessLevel: 'view', canApprovePermissions: false,
        }, {
            serverId: home.profile.id, surface: 'agent', authority: 'account_automation',
            actionRequestId: 'agent-request-session-access',
        });
        const [artifactId] = approvalIds(home);
        expect(approvalIds(home), JSON.stringify(result)).toHaveLength(1);
        expect(result).toMatchObject({ ok: true, result: { artifactId } });
        expect(home.artifacts.readPlainBody(artifactId!)).toBeNull();
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(home.paths).not.toContain('/v2/sessions/access-grants/set');
        expect(controller().model.grants).toHaveLength(0);

        const decision = await decideApprovalAsInbox(home.profile.id, artifactId!, 'approve');
        expect(decision).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(home.paths.filter(path => path === '/v2/sessions/access-grants/set')).toHaveLength(1);
        expect(home.state.granted).toBe(true);
    });
});

it('draws the Team directory logo on an existing Share grant', async () => {
    const home = await setupHome({ sharing: true, encrypted: false });
    const logo = { url: 'https://collaboration.example.test/acme.png', path: 'acme.png', thumbhash: 'acme-thumbhash' };
    TEAM_DIRECTORY.items = [{ id: 'team-acme', name: 'Acme', logo, policy: teamPolicyFixture() }];
    home.state.includeRequiredTeamGrant = true;
    const { LiveSessionAccessEditor } = await import('./LiveSessionAccessEditor');
    const screen = await renderScreen(<AuthProvider initialCredentials={readManagerCredentials()}>
        <LiveSessionAccessEditor target={{ serverId: home.profile.id, sessionId: SESSION_ID }} presentation="full" />
    </AuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('session-access-grant-team:team-acme')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findAll(node => node.props.source?.uri === logo.url).length).toBeGreaterThan(0));
});

describe('useLiveSessionAccessEditorController waiting approval', () => {
    it('still removes somebody else while one invitation waits for its approval, and never asks for that invitation twice', async () => {
        const home = await setupHome({ sharing: true, encrypted: false, checkedActionId: 'session.access.grant.set' });
        const reviewers = { kind: 'group' as const, teamId: 'team-acme', groupId: 'reviewers' };
        home.state.includeContextGroupGrant = true;
        const controller = await mountController(home.profile.id);
        const invited = { kind: 'account' as const, accountId: RECIPIENT_ID };
        await act(async () => { controller().actions.addPrincipal(invited); });
        await vi.waitFor(() => expect(controller().model.pendingApproval).toBeDefined());
        const [artifactId] = approvalIds(home);
        expect(controller().model.pendingApproval?.artifactId).toBe(artifactId);

        await act(async () => { controller().actions.addPrincipal(invited); });
        await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith(expect.stringContaining(artifactId!)));
        expect(approvalIds(home)).toEqual([artifactId]);

        await act(async () => { controller().actions.requestRemove(reviewers); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(0));
        expect(home.paths).toContain('/v2/sessions/access-grants/remove');
        expect(controller().model.pendingApproval?.artifactId).toBe(artifactId);

        expect(await decideApprovalAsInbox(home.profile.id, artifactId!, 'approve')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(controller().model.grants).toMatchObject([{ grant: invited }]));
        expect(controller().model.pendingApproval).toBeUndefined();
    });

    it.each(['level', 'approval right'] as const)('reopens the exact pending access change when the %s differs', async (difference) => {
        const home = await setupHome({ sharing: true, encrypted: false, checkedActionId: 'session.access.grant.set' });
        home.state.granted = true;
        if (difference === 'approval right') home.state.grantAccessLevel = 'edit';
        const controller = await mountController(home.profile.id);
        const person = GRANT_ROW.grant.subject;
        const chooseEdit = () => controller().actions.setAccessLevel(person, 'edit');

        await act(async () => {
            if (difference === 'level') controller().actions.setAccessLevel(person, 'admin');
            else controller().actions.setPermissionDelegation(person, true);
        });
        await vi.waitFor(() => expect(controller().model.pendingApproval).toBeDefined());
        const [older] = approvalIds(home);

        await act(async () => { chooseEdit(); });
        await vi.waitFor(() => expect(approvalIds(home)).toHaveLength(2));
        const [, edit] = approvalIds(home);
        expect(navigation.push).not.toHaveBeenCalled();

        await act(async () => { chooseEdit(); });
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining(`/inbox/approvals/${edit}?`));
        expect(approvalIds(home)).toEqual([older, edit]);

        expect(await decideApprovalAsInbox(home.profile.id, older!, 'reject')).toMatchObject({ ok: true });
        expect(await decideApprovalAsInbox(home.profile.id, edit!, 'approve')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(controller().model.pendingApproval).toBeUndefined());
        await vi.waitFor(() => expect(controller().model.grants[0]).toMatchObject({
            level: { value: 'edit' },
            permissionDelegation: { value: false },
        }));
    });

    it('settles the invitation decided first, even when another one was asked for before it', async () => {
        const home = await setupHome({ sharing: true, encrypted: false, checkedActionId: 'session.access.grant.set' });
        const controller = await mountController(home.profile.id);
        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: 'carol' }); });
        await vi.waitFor(() => expect(approvalIds(home)).toHaveLength(1));
        await vi.waitFor(() => expect(controller().model.pendingApproval).toBeDefined());
        const first = approvalIds(home)[0]!;
        const second = { kind: 'account' as const, accountId: RECIPIENT_ID };
        await act(async () => { controller().actions.addPrincipal(second); });
        await vi.waitFor(() => expect(approvalIds(home)).toHaveLength(2));
        const secondId = approvalIds(home).find(id => id !== first)!;

        expect(await decideApprovalAsInbox(home.profile.id, secondId, 'reject')).toMatchObject({ ok: true });
        // Nothing waits for this person any more, so inviting them again is a new request.
        await vi.waitFor(async () => {
            await act(async () => { controller().actions.addPrincipal(second); });
            expect(approvalIds(home)).toHaveLength(3);
        });
        expect(controller().model.pendingApproval?.artifactId).toBe(first);
    });

    it('lets another Team be chosen while the first choice waits', async () => {
        const home = await setupHome({ sharing: true, encrypted: false, checkedActionId: 'session.access.context.set' });
        TEAM_DIRECTORY.items = ['team-one', 'team-two'].map(id => ({ id, name: id,
            policy: { sessionCreationPolicy: 'private_default' as const, externalSharingPolicy: 'allowed' as const } }));
        const controller = await mountController(home.profile.id);
        const choose = async (teamId: string) => {
            await vi.waitFor(() => expect(controller().model.context?.options.some(option => option.teamId === teamId)).toBe(true));
            await act(async () => { controller().actions.setContext(teamId); });
            if (controller().model.context?.confirmation) await act(async () => { controller().actions.confirmContext(); });
        };
        await choose('team-one');
        await vi.waitFor(() => expect(controller().model.pendingApproval).toBeDefined());
        await choose('team-two');
        await vi.waitFor(() => expect(approvalIds(home)).toHaveLength(2));
        expect(navigation.push).not.toHaveBeenCalled();
    });

    it('removes a person at once even while a wider access for them waits', async () => {
        const home = await setupHome({ sharing: true, encrypted: false, checkedActionId: 'session.access.grant.set' });
        home.state.granted = true;
        const controller = await mountController(home.profile.id);
        const person = GRANT_ROW.grant.subject;
        await act(async () => { controller().actions.setAccessLevel(person, 'edit'); });
        await vi.waitFor(() => expect(controller().model.pendingApproval).toBeDefined());
        await act(async () => { controller().actions.requestRemove(person); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(0));
        expect(home.state.granted).toBe(false);
    });
});

// PA-L2: "Reachable layout-0 Sessions migrate through the canonical owner/tuple CAS
// before sharing or other non-owner projection. There is no background sweep."
describe('useLiveSessionAccessEditorController historical (0.2) Session', () => {
    /** Metadata exactly as a 0.2 client wrote it: one bag mixing presentation with machine-local owner facts. */
    const PREDECESSOR_METADATA = {
        path: '/Users/owner/private-repo',
        host: 'owner-laptop',
        os: 'darwin',
        machineId: 'machine-owner',
        summary: { text: 'Historical shared work', updatedAt: 42 },
        claudeSessionId: 'claude-private-session',
    };

    async function storePredecessorSession(home: Awaited<ReturnType<typeof setupHome>>) {
        const { AES256Encryption } = await import('@/sync/encryption/encryptor');
        const cipher = new AES256Encryption(home.sessionDataKey);
        const [metadata, agentState] = await cipher.encrypt([PREDECESSOR_METADATA, { controlledByUser: false }]);
        if (!MANAGER.keys) throw new Error('Expected the owner content key pair');
        home.state.predecessorSession = {
            id: SESSION_ID, createdAt: 1, updatedAt: 2, seq: 3, active: false, activeAt: 2,
            encryptionMode: 'e2ee',
            dataEncryptionKey: encryptDataKeyForRecipientV0(home.sessionDataKey, encodeBase64(MANAGER.keys.publicKey, 'base64')),
            metadataLayoutVersion: 0, metadataVersion: 4, metadata: encodeBase64(metadata!, 'base64'),
            agentStateVersion: 5, agentState: encodeBase64(agentState!, 'base64'), share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: CAPABILITIES },
            responsibleAccountId: null, responsibleAccount: null,
        };
    }

    it('refuses an explicitly disabled layout Update before the tuple writer and leaves grant admission available', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        await storePredecessorSession(home);
        const controller = await mountController(home.profile.id, { metadataLayoutVersion: 0 });
        const scope = createAccountSettingsScope(home.profile.id, MANAGER.accountId)!;
        storage.getState().applySettingsForScope(scope, settingsParse({ actionsSettingsV1: {
            v: 1, actions: { 'session.access.layout.update': { disabledSurfaces: ['ui'] } },
        } }), 2);
        await act(async () => { controller().actions.updateHistoricalLayout?.(); });
        await vi.waitFor(() => expect(controller().model.historicalLayout?.error).toBeDefined());
        expect(home.state.metadataPatches).toHaveLength(0);
        const { createSessionAccessClient } = await import('@/sync/api/session/sessionAccessApi');
        await expect(createSessionAccessClient({ scope: { serverId: home.profile.id, accountId: MANAGER.accountId },
            sessionId: SESSION_ID, availability: 'available' }).list()).resolves.toHaveProperty('grants');
    });

    it('does not migrate a historical Session before a refused grant enters admission', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        home.state.granted = true;
        await storePredecessorSession(home);
        const controller = await mountController(home.profile.id, { metadataLayoutVersion: 0 });
        const scope = createAccountSettingsScope(home.profile.id, MANAGER.accountId)!;
        storage.getState().applySettingsForScope(scope, settingsParse({ actionsSettingsV1: {
            v: 1, actions: { 'session.access.grant.set': { disabledSurfaces: ['ui'] } },
        } }), 2);
        await act(async () => { controller().actions.setAccessLevel({ kind: 'account', accountId: RECIPIENT_ID }, 'edit'); });
        // Wait for the attempted row to settle so an asynchronous pre-admission
        // migration cannot satisfy an early negative assertion.
        await vi.waitFor(() => expect(controller().model.grants[0]?.operation.kind).toBe('error'));
        expect(home.state.metadataPatches).toHaveLength(0);
        expect(home.state.grantAccessLevel).toBe('view');
    });

    it('keeps the historical layout offer when the person declines Update', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        await storePredecessorSession(home);
        await requireSharedActionConfirmation({ serverId: home.profile.id, accountId: MANAGER.accountId }, ['session.access.layout.update']);
        const controller = await mountController(home.profile.id, { metadataLayoutVersion: 0 });
        const answer = holdNativeConfirmation();
        await act(async () => { controller().actions.updateHistoricalLayout?.(); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        await act(async () => { answer.resolve(false); });
        await vi.waitFor(() => expect(controller().model.historicalLayout).toMatchObject({ updating: false }));
        expect(controller().actions.updateHistoricalLayout).toBeDefined();
        expect(home.state.metadataPatches).toHaveLength(0);
        expectNoDurableApproval(home, controller());
    });

    it('updates the historical layout on the first press without changing content', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        await storePredecessorSession(home);
        const controller = await mountController(home.profile.id, { metadataLayoutVersion: 0 });
        await vi.waitFor(() => expect(controller().model.historicalLayout).toEqual({ updating: false }));

        await act(async () => { controller().actions.updateHistoricalLayout?.(); });
        expect(Modal.confirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(home.paths).toContain(`PATCH /v2/sessions/${SESSION_ID}`));
        await vi.waitFor(() => expect(controller().model.historicalLayout).toBeUndefined());

        expect(home.state.metadataPatches).toHaveLength(1);
        expectNoDurableApproval(home, controller());
        const patch = home.state.metadataPatches[0] as {
            mode: string;
            source: { metadataLayoutVersion: number; metadata: { version: number }; agentState: { version: number } };
            target: { metadataLayoutVersion: number; sharedMetadata: { ciphertext: string }; ownerMetadata: unknown };
        };
        // Exact CAS from the stored predecessor tuple; nothing but the split changes.
        expect(patch.mode).toBe('owner_migration');
        expect(patch.source).toMatchObject({ metadataLayoutVersion: 0, metadata: { version: 4 }, agentState: { version: 5 } });
        expect(patch.target.metadataLayoutVersion).toBe(1);
        // Recipients receive only the strict shared projection; owner-private facts
        // stay in the owner's own envelope.
        const { AES256Encryption } = await import('@/sync/encryption/encryptor');
        const { decodeBase64 } = await import('@/encryption/base64');
        const [shared] = await new AES256Encryption(home.sessionDataKey).decrypt([decodeBase64(patch.target.sharedMetadata.ciphertext, 'base64')]);
        expect(shared).toMatchObject({ summary: { text: 'Historical shared work' } });
        expect(JSON.stringify(shared)).not.toContain('/Users/owner/private-repo');
        expect(JSON.stringify(shared)).not.toContain('owner-laptop');
        expect(JSON.stringify(shared)).not.toContain('claude-private-session');
        expect(patch.target.ownerMetadata).toBeTruthy();
    });

    it('splits the Session before a new share reaches the grant writer', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        await storePredecessorSession(home);
        const controller = await mountController(home.profile.id, { metadataLayoutVersion: 0 });

        await act(async () => { controller().actions.addPrincipal({ kind: 'account', accountId: RECIPIENT_ID }); });
        await vi.waitFor(() => expect(controller().model.grants).toHaveLength(1));
        // The split comes first, then the sealed record of whom this Session was shared with.
        expect(home.state.metadataPatches.map((patch) => patch.mode)).toEqual(['owner_migration', 'owner']);
        expect(home.paths.indexOf(`PATCH /v2/sessions/${SESSION_ID}`))
            .toBeLessThan(home.paths.indexOf('/v2/sessions/access-grants/set'));
        expect(controller().model.historicalLayout).toBeUndefined();
    });

    it('offers nothing to a Session already on the current layout, or when its layout is unknown', async () => {
        const home = await setupHome({ sharing: true, encrypted: true });
        const current = await mountController(home.profile.id, { metadataLayoutVersion: 1 });
        expect(current().model.historicalLayout).toBeUndefined();
        const unknown = await mountController(home.profile.id);
        expect(unknown().model.historicalLayout).toBeUndefined();
    });
});
