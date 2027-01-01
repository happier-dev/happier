import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/discussions/access';
import { HELPER_QUIET_REPORT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';

import { renderHook, standardCleanup, teamMembershipFixture } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import {
    answerDiscussionThreadForTests, createAccountTokenForTests, createHomeGovernanceHarness,
    installHomeGovernanceBoundaries, waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveItemShareRecord } from '@/dev/testkit/harness/itemShareRecordHome';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { askAboutLeveledSetting, useWhoCanChangeLeveledSetting } = await import('./useLeveledSettingAsk');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { Encryption } = await import('@/sync/encryption/encryption');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');

beforeEach(async () => {
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    resetTeamActionClientForTests();
    await home.reset();
});
afterEach(async () => {
    standardCleanup();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    resetTeamActionClientForTests();
    await home.reset();
});

const accountId = 'account-asking';
const teamId = 'team-1';
const otherTeamId = 'team-2';
const nora = 'account-nora';
const settingId = HELPER_QUIET_REPORT_SETTING_ID;
const message = { title: 'Quiet helper · Little Kiln', text: 'Can we allow a longer quiet period?' };
const teamDecision = { source: 'team', lock: { organization: 'Little Kiln' } } as const;

function rosterPath(teamId: string) {
    return bindHomeDomainActionHttpRequestV1('teams.members.list', { v: 1, teamId, filter: 'owners_admins' }).path;
}

function membership(accountId: string, role: TeamMembershipV1['role'], overrides?: Partial<TeamMembershipV1>) {
    return teamMembershipFixture({ id: `membership-${accountId}`, accountId, role, ...overrides });
}

async function selectAdmin(scope: Readonly<{ serverId: string; accountId: string }>) {
    home.answer(scope.serverId, rosterPath(teamId), {
        body: { items: [membership(nora, 'admin')], nextCursor: null },
    });
    const view = await renderHook(() => useWhoCanChangeLeveledSetting({ scope, teamId, enabled: true, decision: teamDecision }));
    try {
        await waitForHomeGovernance(() => expect(view.getCurrent()).toMatchObject({
            kind: 'team', recipient: { accountId: nora },
        }));
        const current = view.getCurrent();
        if (current.kind !== 'team' || !current.recipient) throw new Error('Expected the Team contact');
        return current.recipient;
    } finally {
        await view.unmount();
    }
}

describe('Leveled setting Ask', () => {
    it('needs the selected Team roster and picks the first active owner by Account id across pages', async () => {
        const serverId = await home.addHome({ name: 'Ask Home', serverUrl: 'https://setting-ask.example.test', accountId, teamsEnabled: true });
        const scope = { serverId, accountId };
        const path = rosterPath(teamId);
        home.answer(serverId, path, { select: raw => {
            const request = raw as { cursor?: string; teamId: string };
            if (request.teamId === otherTeamId) {
                return { body: { items: [membership('account-0-foreign', 'owner', { teamId: otherTeamId })], nextCursor: null } };
            }
            const { cursor } = request;
            return { body: cursor ? {
                items: [membership('account-nora', 'owner')], nextCursor: null,
            } : {
                items: [
                    membership(accountId, 'owner'),
                    membership('account-0-suspended', 'owner', { status: 'suspended' }),
                    membership('account-0-admin', 'admin'),
                    membership('account-zoe', 'owner'),
                ],
                nextCursor: 'second-page',
            } };
        } });
        const result = await renderHook(() => useWhoCanChangeLeveledSetting({ scope, teamId, enabled: true, decision: teamDecision }));
        await waitForHomeGovernance(() => expect(result.getCurrent()).toMatchObject({
            kind: 'team', recipient: { accountId: 'account-nora' },
        }));
        expect(home.requestsFor(path).map(request => request.input)).toEqual([
            expect.objectContaining({ teamId, filter: 'owners_admins' }),
            expect.objectContaining({ teamId, filter: 'owners_admins', cursor: 'second-page' }),
        ]);
        await result.unmount();
    });

    it('exposes Company support without requesting a Team roster', async () => {
        const serverId = await home.addHome({ name: 'Ask Home', serverUrl: 'https://company-ask.example.test', accountId, teamsEnabled: true });
        const lock = { organization: 'Clay House', supportUrl: 'https://support.example.test' };
        const result = await renderHook(() => useWhoCanChangeLeveledSetting({
            scope: { serverId, accountId }, teamId, enabled: true, decision: { source: 'policy', lock },
        }));
        expect(result.getCurrent()).toEqual({ kind: 'company', ...lock });
        expect(home.requestsFor(rosterPath(teamId))).toHaveLength(0);
        await result.unmount();
    });


    it('sends an encrypted Ask to the selected admin and retries the same stored Discussion after a lost response', async () => {
        const ownerSecret = new Uint8Array(32).fill(17);
        const recipientSecret = new Uint8Array(32).fill(31);
        const homeId = 'srv_settings_ask';
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const localServerId = await home.addHome({ name: 'Ask Home', serverUrl: 'https://encrypted-setting-ask.example.test',
            serverIdentityId: homeId, accountId, currentAccount: true, teamsEnabled: true, conversationsEnabled: true,
            accountEncryptionMode: 'e2ee', credentials: { token, secret: encodeBase64(ownerSecret, 'base64url') },
        });
        const serverId = resolveServerProfileScopeIdForIdentifier(localServerId);
        const scope = { serverId, accountId };
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: ownerSecret, homeId, accountId });
        home.answer(serverId, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, { body: currentness });
        home.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, { body: currentness });
        serveItemShareRecord(home, serverId, 'discussion');

        const { projection, verified } = await makeSignedAccountResourceRecipient({ homeId, accountId: nora, recoverySecret: recipientSecret });
        const fixture = answerDiscussionThreadForTests(home, serverId, {
            accountId, mode: 'e2ee', loseCreate: true, loseFirstRejoin: false,
            encryptedRecipients: ({ discussion }) => ({ body: {
                discussionId: discussion.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
                dataEncryptionKey: discussion.dataEncryptionKey, callerDataEncryptionKey: discussion.dataEncryptionKey,
                recipients: [{ ...projection, recipientAccountId: nora,
                    contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                    contentPublicKeyFingerprint: verified.bindingFingerprint, encryptedDataKey: null,
                    recipientContentPublicKeyFingerprint: null,
                }],
            } }),
        });
        const recipient = await selectAdmin(scope);
        const failed = await askAboutLeveledSetting({ scope, teamId, settingId, recipient, message });
        expect(failed).toMatchObject({ kind: 'failed', failure: { errorCode: 'outcome_unknown' } });
        const first = fixture.stored();
        expect(first?.firstMessage).toMatchObject({ authorAccountId: accountId, content: { t: 'encrypted' } });
        if (failed.kind !== 'failed' || !failed.retry || !first) throw new Error('Expected a retryable committed Ask');

        const keyPath = `/v1/discussions/${first.discussion.id}/data-key/envelopes`;
        home.answer(serverId, `PUT ${keyPath}`, {
            body: { appliedRecipientAccountIds: [nora], skippedRecipientAccountIds: [] },
        });
        const sent = await failed.retry();
        expect(sent).toMatchObject({
            kind: 'sent', teamId, settingId, discussion: { serverId, discussionId: first.discussion.id }, firstMessageId: first.firstMessage.id,
        });
        const writes = home.requestsFor('/v1/discussions').filter(request => request.method === 'POST');
        expect(writes).toHaveLength(2);
        expect(writes.map(request => request.token)).toEqual([token, token]);
        const [initial, retried] = writes.map(request => DiscussionCreateRequestV1Schema.parse(request.input));
        expect(initial.participants).toEqual([{ kind: 'account', accountId: nora }]);
        expect(retried.creationLocalId).toBe(initial.creationLocalId);
        expect(retried.firstMessage.localId).toBe(initial.firstMessage.localId);
        expect(fixture.messages).toHaveLength(1);

        const deliveries = home.requestsFor(keyPath);
        expect(deliveries).toHaveLength(1);
        const { recipientKeyEnvelopes } = DiscussionRecipientKeyEnvelopeCommitInputV1Schema.parse(deliveries[0].input);
        expect(recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId)).toEqual([nora]);
        const [ownerEncryption, recipientEncryption] = await Promise.all([
            Encryption.create(ownerSecret), Encryption.create(recipientSecret),
        ]);
        const ownerDataKey = await ownerEncryption.decryptEncryptionKey(first.discussion.dataEncryptionKey!, { ...scope, dataKeyPurpose: 'discussion' });
        expect(ownerDataKey).not.toBeNull();
        expect(await recipientEncryption.decryptEncryptionKey(recipientKeyEnvelopes[0].encryptedDataKey, {
            serverId, accountId: nora, dataKeyPurpose: 'discussion',
        })).toEqual(ownerDataKey);
    });

    it('refuses another Team’s retained contact and returns the Discussion owner’s typed refusal for the selected Team', async () => {
        const serverId = await home.addHome({ name: 'Ask Home', serverUrl: 'https://refused-setting-ask.example.test',
            accountId, currentAccount: true, teamsEnabled: true, conversationsEnabled: true,
        });
        const scope = { serverId, accountId };
        const recipient = await selectAdmin(scope);
        const request = { scope, teamId, settingId, recipient, message } satisfies Parameters<typeof askAboutLeveledSetting>[0];
        expect(await askAboutLeveledSetting({ ...request, teamId: otherTeamId })).toMatchObject({
            kind: 'failed', failure: { errorCode: 'leveled_setting_ask_recipient_mismatch' },
        });
        expect(home.requestsFor('/v1/discussions').filter(request => request.method === 'POST')).toHaveLength(0);

        home.answer(serverId, 'POST /v1/discussions', {
            status: 403, body: { error: 'discussion_access_forbidden', missingAccountIds: [nora] },
        });
        expect(await askAboutLeveledSetting(request)).toMatchObject({
            kind: 'failed', failure: { errorCode: 'discussion_access_forbidden', missingAccountIds: [nora] },
        });
    });
});
