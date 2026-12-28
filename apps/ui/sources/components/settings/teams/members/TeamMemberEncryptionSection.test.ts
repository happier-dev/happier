import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { signAccountContentKeyBindingV1} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';

import {
    createRootLayoutFeaturesResponse,
    createDeferred,
    renderSettingsView,
    standardCleanup,
    teamMembershipFixture,
    teamSummaryFixture,
} from '@/dev/testkit';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { SessionAccessApiError } from '@/sync/api/session/sessionAccessApi';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { sealLegacySessionDataKeyEnvelopeFixtureV1 as encryptDataKeyForRecipientV0 } from '@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { t } from '@/text';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import {
    TeamMemberEncryptionSection,
    classifyTeamMemberEncryptionDiscoveryFailure,
    classifyTeamMemberRecipientEncryptionState,
    projectTeamMemberEncryptionReadyState,
    projectTeamMemberPreparationOutcome,
} from './TeamMemberEncryptionSection';

import { leaveTeamMemberHistoryPreparation, teamMemberHistoryArrivalKey } from './teamMemberHistoryHandoff';

const announcements = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        AccessibilityInfo: { announceForAccessibility: announcements },
    });
});


const HOME_ID = 'srv_member_encryption';
/** The member's current signed enrollment, the only key history may be sealed to. */
const CURRENT_RECIPIENT = (await makeSignedAccountResourceRecipient({
    homeId: HOME_ID, accountId: 'recipient-1', recoverySecret: new Uint8Array(32).fill(42),
})).projection;
/** Session `session-1`'s own layout-1 shared metadata, shared with the Team and sealed with its key (fill 7) as the Home serves it. */
const SESSION_1_BOUND_METADATA = {
    metadata: encodeBase64((await new AES256Encryption(new Uint8Array(32).fill(7)).encrypt([
        { v: 1, teamShareStatementV1: { v: 1, teamIds: ['team-1'] } },
    ]))[0]!, 'base64'),
    metadataLayoutVersion: 1,
};

afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
    resetServerFeaturesClientForTests();
    resetRuntimeFetch();
    vi.restoreAllMocks();
});

function primeCollaboration(serverId: string): void {
    const features = createRootLayoutFeaturesResponse();
    for (const feature of ['sharing.session'] as const) {
        if (!tryWriteServerEnabledBitInPlace(features, feature, true)) {
            throw new Error(`Unable to enable ${feature}`);
        }
    }
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
}

function createMountedContext(serverId: string, refresh: () => void, membershipId = 'membership-1') {
    const membership = teamMembershipFixture({
        id: membershipId,
        teamId: 'team-1',
        accountId: 'recipient-1',
    });
    return {
        scope: { serverId, accountId: 'manager-1' },
        address: { serverId, teamId: 'team-1' },
        team: teamSummaryFixture({ id: 'team-1' }),
        membership,
        mutationsAvailable: true,
        refresh,
    };
}

async function setupMountedMemberRequest(
    request: (url: string, init?: RequestInit) => Promise<Response>,
    options?: Readonly<{ accountEncryption?: 'e2ee' }>,
) {
    const managerKeys = tweetnacl.box.keyPair();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'manager-1' })).toString('base64url')}.signature`;
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
        token,
        ...(options?.accountEncryption === 'e2ee' ? {
            encryption: {
                publicKey: encodeBase64(managerKeys.publicKey, 'base64'),
                machineKey: encodeBase64(managerKeys.secretKey, 'base64'),
            },
        } : {}),
    });
    setRuntimeFetch(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/health' || path === '/v1/auth/ping') return new Response('{}');
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse());
        }
        // Action admission reads the real Account settings baseline before the encryption host.
        if (path === '/v2/account/settings') return new Response(JSON.stringify({ content: null, version: 0 }));
        if (path === '/v1/account/encryption') {
            return Response.json({ mode: options?.accountEncryption ?? 'plain', updatedAt: 1 });
        }
        if (path === '/v1/account/encryption/currentness') {
            if (options?.accountEncryption !== 'e2ee') return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null,
                contentKeyFingerprint: null, updatedAt: 1 });
            const material = createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: 'e2ee', material: { type: 'dataKey', machineKey: managerKeys.secretKey },
                dataKeyPublicKey: managerKeys.publicKey,
            });
            return Response.json({ mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
                contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
                recipientEnvelopeReadiness: { status: 'available' }, updatedAt: 1 });
        }
        return await request(String(url), init);
    });
    // Publishing the Home can immediately probe readiness and authenticated features.
    const serverUrl = `https://member-encryption-${crypto.randomUUID()}.example.test`;
    await upsertServerProfile({ serverUrl, name: 'Member encryption Home' });
    const saved = await setServerProfileIdentityForUrl(serverUrl, HOME_ID);
    if (!saved) throw new Error('Expected a saved Home fixture');
    // Every scope names a Home by the identity it declares, not by its saved address.
    const profile = { ...saved, id: HOME_ID };
    const scope = { serverId: profile.id, accountId: 'manager-1' };
    storage.getState().activateProfileScope(scope);
    await storage.getState().activateSettingsScope(scope);
    storage.getState().applySettingsForScope(scope, storage.getState().settings, 1);
    primeCollaboration(profile.id);
    return { profile, managerKeys };
}

describe('classifyTeamMemberEncryptionDiscoveryFailure', () => {
    it('keeps transient Home and network failures retryable', () => {
        expect(classifyTeamMemberEncryptionDiscoveryFailure(new Error('network down'))).toEqual({
            kind: 'unavailable',
            reason: 'transient',
            retryable: true,
        });
    });

    it('does not offer retry for an unsupported membership-history resource', () => {
        expect(classifyTeamMemberEncryptionDiscoveryFailure(new SessionAccessApiError('unsupported_action'))).toEqual({
            kind: 'unavailable',
            reason: 'unsupported',
            retryable: false,
        });
        // A Home whose Session sharing is off withholds the same resource.
        expect(classifyTeamMemberEncryptionDiscoveryFailure(new SessionAccessApiError('session_access_sharing_unavailable'))).toEqual({
            kind: 'unavailable',
            reason: 'unsupported',
            retryable: false,
        });
    });
});

describe('member encrypted-access state', () => {
    it('presents an inconsistent recipient binding as repair rather than setup', () => {
        expect(classifyTeamMemberRecipientEncryptionState('encryption_inconsistent')).toBe('repair_required');
        expect(classifyTeamMemberRecipientEncryptionState('encryption_setup_required')).toBe('setup_required');
    });

    it('keeps repairable and permanently non-transferable history distinct', () => {
        expect(projectTeamMemberEncryptionReadyState({
            status: 'ready',
            actionable: false,
            exceptions: {
                callerEnvelopeRepairRequiredCount: 2,
                callerVisibleNonTransferableSessionCount: 3,
            },
        })).toEqual({
            kind: 'ready',
            actionable: false,
            callerRepairRequired: true,
            nonTransferableHistory: true,
            missingTeamShareStatementCount: 0,
        });
    });

    it('keeps an incomplete pass actionable and preserves server exception truth', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'incomplete',
            preparedCount: 4,
            skippedCount: 1,
            repairRequiredCount: 1,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: null,
            exceptions: {
                callerEnvelopeRepairRequiredCount: 0,
                callerVisibleNonTransferableSessionCount: 2,
            },
        })).toEqual({
            kind: 'ready',
            actionable: true,
            callerRepairRequired: true,
            nonTransferableHistory: true,
            missingTeamShareStatementCount: 0,
        });
    });

    it('keeps server exception truth after a completed pass that failed nothing locally', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'complete',
            preparedCount: 9,
            skippedCount: 0,
            // Nothing failed on this device, which must not erase what the Home reported.
            repairRequiredCount: 0,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: null,
            exceptions: {
                callerEnvelopeRepairRequiredCount: 1,
                callerVisibleNonTransferableSessionCount: 4,
            },
        })).toEqual({
            kind: 'ready',
            actionable: false,
            callerRepairRequired: true,
            nonTransferableHistory: true,
            missingTeamShareStatementCount: 0,
        });
    });

    it('explains Sessions whose served key did not prove it is theirs as history this device cannot share', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'incomplete',
            preparedCount: 3,
            skippedCount: 2,
            repairRequiredCount: 0,
            // An older Home without Session metadata, or a layout-0 Session: nothing was sealed.
            sessionKeyUnprovenCount: 2,
            recipientUnavailableReason: null,
            exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
        })).toEqual({
            kind: 'ready',
            actionable: true,
            callerRepairRequired: false,
            nonTransferableHistory: true,
            missingTeamShareStatementCount: 0,
        });
    });

    it('reloads the membership for a replacement Account instead of reporting a failure', () => {
        // A provider reset keeps the Team-membership id while replacing its Account.
        // Continuing would seal history to the person who left.
        expect(projectTeamMemberPreparationOutcome({
            status: 'recipient_changed',
            preparedCount: 2,
            skippedCount: 0,
            repairRequiredCount: 0,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: null,
            exceptions: null,
        })).toEqual({ kind: 'recipient_changed' });
    });

    it('rediscovers an addressed membership that disappeared during commit', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'membership_changed',
            preparedCount: 0,
            skippedCount: 0,
            repairRequiredCount: 0,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: null,
            exceptions: null,
        })).toEqual({ kind: 'membership_changed' });
    });

    it('asks the Home again after a real scope change rather than settling on stale material', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'scope_changed',
            preparedCount: 0,
            skippedCount: 0,
            repairRequiredCount: 0,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: null,
            exceptions: null,
        })).toEqual({ kind: 'checking' });
    });

    it('stops on an unverifiable recipient binding without claiming preparation succeeded', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'invalid_recipient_binding',
            preparedCount: 0,
            skippedCount: 0,
            repairRequiredCount: 0,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: null,
            exceptions: null,
        })).toEqual({ kind: 'refused', code: 'invalid_recipient_binding' });
    });

    it('reports an Account that cannot hold keys as setup, not as empty work', () => {
        expect(projectTeamMemberPreparationOutcome({
            status: 'recipient_unavailable',
            preparedCount: 0,
            skippedCount: 0,
            repairRequiredCount: 0,
            sessionKeyUnprovenCount: 0,
            recipientUnavailableReason: 'encryption_setup_required',
            exceptions: null,
        })).toEqual({ kind: 'setup_required', reason: 'encryption_setup_required' });
    });
});

describe('TeamMemberEncryptionSection mounted membership history', () => {
    it.each([
        { status: 403, code: 'team_authentication_required', message: 'session.access.authenticationRequired' },
        { status: 503, code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable' },
    ] as const)('presents the history read refusal $code once without Retry', async ({ status, code, message }) => {
        const request = vi.fn(async () => Response.json({ error: code }, { status }));
        const setup = await setupMountedMemberRequest(request);
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn()),
        }));
        await vi.waitFor(() => expect(screen.getTextContent().split(t(message))).toHaveLength(2));
        expect(screen.getTextContent()).not.toContain(t('common.retry'));
        expect(screen.getTextContent().includes(t('teams.errors.signInRequiredAction'))).toBe(code === 'team_authentication_required');
    });

    it.each([
        { code: 'invalid_request', status: 400, message: 'homeGovernance.invalidRead' },
        { code: 'invalid_cursor', status: 400, message: 'teams.errors.listCursorExpired' },
        { code: 'team_not_found', status: 404, message: 'teams.errors.notFound' },
        { code: 'group_not_found', status: 404, message: 'teams.groups.notFound' },
        { code: 'account_not_found', status: 404, message: 'homeGovernance.errorAccountNotFound' },
        { code: 'team_forbidden', status: 403, message: 'teams.errors.forbidden' },
    ] as const)('presents the settled encrypted-history read refusal $code', async ({ status, code, message }) => {
        const setup = await setupMountedMemberRequest(async () => Response.json({ error: code }, { status }));
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn()),
            ...(code === 'group_not_found' ? { target: { kind: 'group' as const, teamGroupId: 'group-1', accountId: 'recipient-1' } } : {}),
        }));
        await vi.waitFor(() => expect(screen.getTextContent().split(t(message))).toHaveLength(2));
        expect(screen.getTextContent()).not.toContain(t('common.retry'));
    });

    it.each([
        { code: 'team_authentication_required', status: 403, message: 'session.access.authenticationRequired' },
        { code: 'team_authentication_unavailable', status: 503, message: 'teams.credentials.externalApi.authenticationUnavailable' },
        { code: 'invalid_request', status: 400, message: 'homeGovernance.invalidRead' },
        { code: 'recipient_key_unavailable', status: 409, message: 'teams.members.encryption.recipientKeyUnavailable' },
        { code: 'session_data_key_unavailable', status: 409, message: 'teams.members.encryption.sessionKeyUnavailable' },
        { code: 'forbidden', status: 403, message: 'teams.errors.forbidden' },
    ] as const)('keeps the owner refusal $code when preparing encrypted history', async ({ status, code, message }) => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        let managerKeys!: ReturnType<typeof tweetnacl.box.keyPair>;
        let patchCount = 0;
        const setup = await setupMountedMemberRequest(async (_url, init) => {
            if (init?.method === 'PATCH') {
                patchCount++;
                return Response.json({ error: code }, { status });
            }
            return Response.json({ status: 'ready', recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: { status: 'available', accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey, contentPublicKey: recipientContent.publicKey,
                    }), 'base64') },
                items: [{ sessionId: 'session-1', callerDataKeyEnvelope: encryptDataKeyForRecipientV0(
                    new Uint8Array(32).fill(7), encodeBase64(managerKeys.publicKey, 'base64')), ...SESSION_1_BOUND_METADATA }],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
                nextCursor: null,
            });
        }, { accountEncryption: 'e2ee' });
        managerKeys = setup.managerKeys;
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn()),
        }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).not.toBeNull());
        await act(async () => { screen.pressRow('team-member-encryption-prepare'); });
        await vi.waitFor(() => expect(patchCount).toBe(1));
        await vi.waitFor(() => expect(screen.getTextContent().split(t(message))).toHaveLength(2));
        expect(screen.findRow('team-member-encryption-retry')).toBeNull();
        expect(screen.getTextContent().includes(t('teams.errors.signInRequiredAction'))).toBe(code === 'team_authentication_required');
    });

    it('refuses the disabled UI read without reaching the membership envelope collection', async () => {
        const request = vi.fn(async () => new Response('{}'));
        const setup = await setupMountedMemberRequest(request);
        storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'teams.members.history.preparation.get': { disabledSurfaces: ['ui'] } },
        }) } });
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn()),
        }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-unavailable')).not.toBeNull());
        expect(request).not.toHaveBeenCalled();
    });
    it('qualifies prepared history to the sessions this manager can manage', async () => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        const request = vi.fn(async (url: string) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) {
                return new Response(JSON.stringify({
                    mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
                    contentKeyFingerprint: 'content-current', updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'available' },
                }));
            }
            return new Response(JSON.stringify({
                status: 'ready', recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: {
                    status: 'available', accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey,
                        contentPublicKey: recipientContent.publicKey,
                    }), 'base64'),
                },
                items: [],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
                nextCursor: null,
            }));
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        const context = createMountedContext(setup.profile.id, vi.fn());
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context,
        }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-status')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('teams.members.encryption.scopeBody'));
    });

    it('holds the section description from the first frame and returns to the last-known result', async () => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        const firstRead = createDeferred<Response>();
        const second = createDeferred<Response>();
        let collectionGets = 0;
        const readyPage = () => new Response(JSON.stringify({
            status: 'ready', recipientAccountId: 'recipient-1',
            currentRecipient: CURRENT_RECIPIENT,
            contentKey: {
                status: 'available', accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                    accountSigningSecretKey: recipientSigning.secretKey,
                    contentPublicKey: recipientContent.publicKey,
                }), 'base64'),
            },
            items: [],
            exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
            nextCursor: null,
        }));
        const request = vi.fn(async (url: string) => {
            if (new URL(url).pathname.includes('/account/encryption')) return Response.json({
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
                contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' },
            });
            collectionGets += 1;
            return collectionGets === 1 ? await firstRead.promise : await second.promise;
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        // A membership no other case has shown yet, so no last-known result exists.
        const context = createMountedContext(setup.profile.id, vi.fn(), 'membership-first-visit');
        const first = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, { context }));
        // First visit: the check paints with the section's description already in place.
        await vi.waitFor(() => expect(collectionGets).toBe(1));
        expect(first.findRow('team-member-encryption-checking')).not.toBeNull();
        expect(first.getTextContent()).toContain(t('teams.members.encryption.scopeBody'));
        await act(async () => { firstRead.resolve(readyPage()); });
        await vi.waitFor(() => expect(first.findRow('team-member-encryption-status')).not.toBeNull());
        await act(async () => { first.unmount(); });

        // Return visit: the last-known result paints at once while the Home is asked again quietly.
        const back = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, { context }));
        expect(back.findRow('team-member-encryption-checking')).toBeNull();
        expect(back.findRow('team-member-encryption-status')).not.toBeNull();
        expect(back.getTextContent()).toContain(t('teams.members.encryption.scopeBody'));
        await vi.waitFor(() => expect(collectionGets).toBe(2));
        // The revalidation is quiet: the last-known row holds still, with no spinner beside its value.
        expect(back.findRow('team-member-encryption-status')?.props.loading).toBeFalsy();
        await act(async () => { second.resolve(readyPage()); });
        await vi.waitFor(() => expect(back.findRow('team-member-encryption-status')).not.toBeNull());
    });

    it('routes add-journey Group auto-preparation through Action admission before committing envelopes', async () => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        let managerKeys!: ReturnType<typeof tweetnacl.box.keyPair>;
        const request = vi.fn(async (url: string, init?: RequestInit) => {
            if (new URL(url).pathname.includes('/account/encryption')) return Response.json({
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
                contentKeyFingerprint: 'content-current', updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' },
            });
            if (init?.method === 'PATCH') return Response.json({ appliedCount: 1 });
            return Response.json({ status: 'ready', recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: { status: 'available', accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey, contentPublicKey: recipientContent.publicKey,
                    }), 'base64') },
                items: [{ sessionId: 'session-1', callerDataKeyEnvelope: encryptDataKeyForRecipientV0(
                    new Uint8Array(32).fill(7), encodeBase64(managerKeys.publicKey, 'base64')), ...SESSION_1_BOUND_METADATA }],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
                nextCursor: null,
            });
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        managerKeys = setup.managerKeys;
        storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'teams.members.history.prepare': { disabledSurfaces: ['ui'] } },
        }) } });
        const context = createMountedContext(setup.profile.id, vi.fn());
        leaveTeamMemberHistoryPreparation(teamMemberHistoryArrivalKey(
            context.scope, context.address.teamId, context.membership.id, context.membership.accountId, 'group-1',
        ));
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context, target: { kind: 'group', teamGroupId: 'group-1', accountId: 'recipient-1' },
        }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-unavailable')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('actionConfirmations.openActionSettings'));
        expect(screen.findRow('team-member-encryption-retry')).toBeNull();
        expect(request.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    });

    it.each([false, true])('rechecks later Account setup and prepares history with explicit Ask set to %s', async (ask) => {
        announcements.mockClear();
        vi.mocked(Modal.confirm).mockClear();
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        const commit = createDeferred<Response>();
        let setupFinished = false;
        let prepared = false;
        let managerKeys!: ReturnType<typeof tweetnacl.box.keyPair>;
        const request = vi.fn(async (url: string, init?: RequestInit) => {
            if (new URL(url).pathname.includes('/account/encryption')) return new Response(JSON.stringify({
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'content-current',
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' },
            }));
            if (init?.method === 'PATCH') {
                prepared = true;
                return await commit.promise;
            }
            if (!setupFinished) return new Response(JSON.stringify({
                status: 'recipient_unavailable', recipientAccountId: 'recipient-1',
                contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
            }));
            return new Response(JSON.stringify({
                status: 'ready', recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: { status: 'available', accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey, contentPublicKey: recipientContent.publicKey,
                    }), 'base64') },
                items: prepared ? [] : [{ sessionId: 'session-1', callerDataKeyEnvelope: encryptDataKeyForRecipientV0(
                    new Uint8Array(32).fill(7), encodeBase64(managerKeys.publicKey, 'base64')), ...SESSION_1_BOUND_METADATA }],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 }, nextCursor: null,
            }));
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        managerKeys = setup.managerKeys;
        if (ask) {
            storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'teams.members.history.prepare': { approvalRequiredSurfaces: ['ui'] } },
            }) } });
        }
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn(), `membership-prepare-${ask}`),
        }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-setup-required')).not.toBeNull());
        announcements.mockClear();
        setupFinished = true;
        await act(async () => { screen.pressRow('team-member-encryption-check-again'); });
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).not.toBeNull());
        announcements.mockClear();
        await act(async () => { screen.pressRow('team-member-encryption-prepare'); });
        await vi.waitFor(() => expect(prepared, JSON.stringify({ text: screen.getTextContent(),
            requests: request.mock.calls.map(([url, init]) => ({ path: new URL(url).pathname, method: init?.method })),
        })).toBe(true));
        expect(announcements).toHaveBeenCalledTimes(1);
        await act(async () => { commit.resolve(new Response(JSON.stringify({ appliedCount: 1 }))); });
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).toBeNull());
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-status')).not.toBeNull());
        expect(announcements).toHaveBeenCalledTimes(2);
        expect(Modal.confirm).toHaveBeenCalledTimes(ask ? 1 : 0);
    });

    it('shows the history as ready once the automatic catch-up has prepared it while the page is open', async () => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        let prepared = false;
        let managerKeys!: ReturnType<typeof tweetnacl.box.keyPair>;
        const request = vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path === '/v2/sessions/data-key/envelopes/due') return Response.json({ items: [], embeds: [], nextCursor: null,
                teamMembers: [{ teamId: 'team-1', teamMembershipId: 'membership-catch-up', recipientAccountId: 'recipient-1' }] });
            expect(path).toBe('/v2/teams/team-1/members/membership-catch-up/sessions/data-key/envelopes');
            if (init?.method === 'PATCH') {
                prepared = true;
                return Response.json({ appliedCount: 1 });
            }
            return Response.json({ status: 'ready', recipientAccountId: 'recipient-1', currentRecipient: CURRENT_RECIPIENT,
                contentKey: { status: 'available', accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey, contentPublicKey: recipientContent.publicKey,
                    }), 'base64') },
                items: prepared ? [] : [{ sessionId: 'session-1', callerDataKeyEnvelope: encryptDataKeyForRecipientV0(
                    new Uint8Array(32).fill(7), encodeBase64(managerKeys.publicKey, 'base64')), ...SESSION_1_BOUND_METADATA }],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 }, nextCursor: null,
            });
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        managerKeys = setup.managerKeys;
        const context = createMountedContext(setup.profile.id, vi.fn(), 'membership-catch-up');
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, { context }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).not.toBeNull());

        const { deliverDueSessionDataKeyEnvelopes } = await import('@/sync/api/session/sessionDataKeyEnvelopesApi');
        await act(async () => {
            await deliverDueSessionDataKeyEnvelopes({ scope: context.scope, scopeGeneration: 1, requestConcurrencyLimit: 2 });
        });
        expect(prepared).toBe(true);

        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).toBeNull());
        expect(screen.findRow('team-member-encryption-status')?.props.detail).toBe(t('teams.members.encryption.ready'));
    });
    it.each([
        [
            'Team',
            undefined,
            '/v2/teams/team-1/members/membership-1/sessions/data-key/envelopes',
        ],
        [
            'exact Group',
            { kind: 'group' as const, teamGroupId: 'group-1', accountId: 'recipient-1' },
            '/v2/teams/team-1/groups/group-1/members/recipient-1/sessions/data-key/envelopes',
        ],
    ])('refreshes and conceals a removed %s membership after PATCH instead of offering a failed retry', async (
        _label,
        target,
        expectedPath,
    ) => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        const refresh = vi.fn();
        let collectionGets = 0;
        let collectionPatches = 0;
        let managerKeys!: ReturnType<typeof tweetnacl.box.keyPair>;

        const request = vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) {
                return new Response(JSON.stringify({
                    mode: 'e2ee',
                    version: 1,
                    signingKeyFingerprint: 'signing-current',
                    contentKeyFingerprint: 'content-current',
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'available' },
                }));
            }
            expect(path).toBe(expectedPath);
            if (init?.method === 'PATCH') {
                collectionPatches += 1;
                return new Response(JSON.stringify({ error: 'membership_not_found' }), { status: 404 });
            }
            collectionGets += 1;
            if (collectionGets === 3) {
                return new Response(JSON.stringify({ error: 'membership_not_found' }), { status: 404 });
            }
            return new Response(JSON.stringify({
                status: 'ready',
                recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: {
                    status: 'available',
                    accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey,
                        contentPublicKey: recipientContent.publicKey,
                    }), 'base64'),
                },
                items: [{
                    sessionId: 'session-1',
                    callerDataKeyEnvelope: encryptDataKeyForRecipientV0(
                        new Uint8Array(32).fill(7),
                        encodeBase64(managerKeys.publicKey, 'base64'),
                    ),
                    ...SESSION_1_BOUND_METADATA,
                }],
                exceptions: {
                    callerEnvelopeRepairRequiredCount: 0,
                    callerVisibleNonTransferableSessionCount: 0,
                },
                nextCursor: null,
            }));
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        managerKeys = setup.managerKeys;
        const context = createMountedContext(setup.profile.id, refresh);
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context,
            target,
        }));

        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).not.toBeNull());
        screen.pressRow('team-member-encryption-prepare');

        await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(collectionGets).toBe(3));
        await vi.waitFor(() => expect(screen.findGroup('Encrypted access')).toBeNull());
        expect(screen.findRow('team-member-encryption-retry')).toBeNull();
        expect(collectionPatches).toBe(1);
    });

    it('explains why a Session without a Team share statement was skipped', async () => {
        const sessionKey = new Uint8Array(32).fill(7);
        const metadata = encodeBase64((await new AES256Encryption(sessionKey).encrypt([{ v: 1 }]))[0]!, 'base64');
        let managerKeys!: ReturnType<typeof tweetnacl.box.keyPair>;
        const request = vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.method === 'PATCH') return Response.json({ appliedCount: 1 });
            return Response.json({
                status: 'ready',
                recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                items: [{
                    sessionId: 'session-without-team-statement',
                    metadata,
                    metadataLayoutVersion: 1,
                    callerDataKeyEnvelope: encryptDataKeyForRecipientV0(
                        sessionKey, encodeBase64(managerKeys.publicKey, 'base64'),
                    ),
                }],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
                nextCursor: null,
            });
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        managerKeys = setup.managerKeys;
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn(), 'membership-without-team-statement'),
        }));
        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-prepare')).not.toBeNull());
        await act(async () => { screen.pressRow('team-member-encryption-prepare'); });

        await vi.waitFor(() => expect(screen.getTextContent()).toContain('1 skipped'));
        expect(request.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    });

    it('renders an inconsistent recipient binding as repair rather than setup', async () => {
        const request = vi.fn(async (url: string) => {
            const path = new URL(url).pathname;
            expect(path).toBe('/v2/teams/team-1/members/membership-1/sessions/data-key/envelopes');
            return new Response(JSON.stringify({
                status: 'recipient_unavailable',
                recipientAccountId: 'recipient-1',
                contentKey: { status: 'unavailable', reason: 'encryption_inconsistent' },
            }));
        });
        const setup = await setupMountedMemberRequest(request);
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn()),
        }));

        await vi.waitFor(() => expect(screen.findRow('team-member-encryption-setup-required')).not.toBeNull());
        // Assert the rendered copy, not the row instance's props: `findRow` resolves the
        // deepest host node, which never carries the composite `Item`'s `detail` prop, so a
        // props assertion here reads `undefined` for both the repair and the setup branch.
        const rendered = screen.getTextContent();
        expect(rendered).toContain(t('teams.members.encryption.repairRequired'));
        expect(rendered).not.toContain(t('teams.members.encryption.setupRequired'));
    });

    it('keeps settled setup state visible while a retry is checking the Home', async () => {
        const recipientContent = tweetnacl.box.keyPair();
        const recipientSigning = tweetnacl.sign.keyPair();
        const retry = createDeferred<Response>();
        let collectionGets = 0;
        const request = vi.fn(async (url: string) => {
            const path = new URL(url).pathname;
            if (path.includes('/account/encryption')) {
                return new Response(JSON.stringify({
                    mode: 'e2ee',
                    version: 1,
                    signingKeyFingerprint: 'signing-current',
                    contentKeyFingerprint: 'content-current',
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'available' },
                }));
            }
            collectionGets += 1;
            if (collectionGets === 1) {
                return new Response(JSON.stringify({
                    status: 'recipient_unavailable',
                    recipientAccountId: 'recipient-1',
                    contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                }));
            }
            return await retry.promise;
        });
        const setup = await setupMountedMemberRequest(request, { accountEncryption: 'e2ee' });
        const screen = await renderSettingsView(React.createElement(TeamMemberEncryptionSection, {
            context: createMountedContext(setup.profile.id, vi.fn()),
        }));

        await vi.waitFor(() => expect(screen.findByTestId('team-member-encryption-check-again')).not.toBeNull());
        await act(async () => { screen.findByTestId('team-member-encryption-check-again')?.props.onPress(); });

        expect(screen.findByTestId('team-member-encryption-setup-required')).not.toBeNull();
        expect(screen.findByTestId('team-member-encryption-setup-required')?.props.accessibilityState?.busy).toBe(true);

        await act(async () => {
            retry.resolve(new Response(JSON.stringify({
                status: 'ready',
                recipientAccountId: 'recipient-1',
                currentRecipient: CURRENT_RECIPIENT,
                contentKey: {
                    status: 'available',
                    accountSigningPublicKey: encodeHex(recipientSigning.publicKey),
                    contentPublicKey: encodeBase64(recipientContent.publicKey, 'base64'),
                    contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: recipientSigning.secretKey,
                        contentPublicKey: recipientContent.publicKey,
                    }), 'base64'),
                },
                items: [],
                exceptions: { callerEnvelopeRepairRequiredCount: 0, callerVisibleNonTransferableSessionCount: 0 },
                nextCursor: null,
            })));
        });
        await vi.waitFor(() => expect(screen.findByTestId('team-member-encryption-status')).not.toBeNull());
    });
});
