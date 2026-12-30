import * as React from 'react';
import { resolveFollowDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { afterEach, expect, it, vi } from 'vitest';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { act, createSessionAccessFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture, standardCleanup } from '@/dev/testkit';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';

installSettingsViewCommonModuleMocks({ storage: 'real' });
const { t } = await import('@/text');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { ActivityPersonalSessionMembershipProvider, useActivityFollowRulesByServerId } =
    await import('@/activity/source/activityPersonalSessionMembership');
const { readActivitySessionRuleMatches } = await import('@/activity/source/readActivitySessionRulePolicies');
const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
const { useSessionFollowRules } = await import('./useSessionFollowRules');
const { AccountSessionFollowControl } = await import('./AccountSessionFollowControl');
const { SessionFollowHeaderChip } = await import('./SessionFollowHeaderChip');
const initialState = storage.getState();

afterEach(async () => {
    await standardCleanup();
    storage.setState(initialState, true);
    await home.reset();
});

it('allows unfollowing one of two Sessions matched by the same private Follow rule', async () => {
    const serverUrl = 'https://follow-editor-rules.test';
    const accountId = 'follow-account';
    const serverId = await home.addHome({ name: 'Private Follow rules', serverUrl, accountId, currentAccount: true, followingEnabled: true });
    const sessions = ['session-a', 'session-b'];
    const unfollowed = new Set<string>();
    const row = (id: string) => createSessionListRenderableSessionFixture({
        id, owner: 'another-account', access: createSessionAccessFixture('edit'),
        encryptionMode: 'plain',
        viewer: createSessionViewerFixture({
            follow: { follows: false, notificationLevel: unfollowed.has(id) ? 'none' : null },
        }),
    });
    const publishRows = () => storage.setState({
        sessions: Object.fromEntries(sessions.map(id => [id, createSessionFixture({
            id, serverId, access: createSessionAccessFixture('edit'), viewer: row(id).viewer,
        })])),
        sessionListRowsByServerId: { [serverId]: Object.fromEntries(sessions.map(id => [id, row(id)])) },
    });
    const emptySessions = { body: { sessions: [], hasNext: false, nextCursor: null } };
    home.answer(serverId, '/v2/sessions', emptySessions);
    home.answer(serverId, '/v2/sessions/active', emptySessions);
    home.answer(serverId, '/v2/sessions/query', { body: { sessions: [], hasNext: false, nextCursor: null,
        attentionHasNext: false, attentionNextCursor: null } });
    home.answer(serverId, '/v2/account/session-follow-preferences', {
        body: { assigned: false, direct: false, team: false, group: false },
    });
    home.answer(serverId, '/v2/account/session-delivery-mutes', { body: { scopes: [] } });
    home.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [{
        ruleId: 'my-rule', receiver: { kind: 'account' }, version: 1, inception: { createdAt: 1 }, sources: [],
        content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'important' },
            filter: normalizeSessionListFilterV1({ scope: 'all_accessible', homeServerIds: [serverId],
                startedBy: ['you', 'other_account', 'triggers', 'agents'] }) } },
    }] } });
    for (const sessionId of sessions) {
        home.answer(serverId, `GET /v2/sessions/${sessionId}/follow`, { select: () => ({ body: {
            follow: unfollowed.has(sessionId)
                ? { sessionId, following: false, notificationLevel: 'none', includeInVoice: false } : null,
            isSessionOwner: false, capabilities: { manageFollow: true }, voiceInitialSnapshotPending: false,
        } }) });
        home.answer(serverId, `DELETE /v2/sessions/${sessionId}/follow`, { select: () => {
            unfollowed.add(sessionId);
            publishRows();
            return { body: { changed: true } };
        } });
    }
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: home.request });
    let ruleSnapshots: ReturnType<typeof useActivityFollowRulesByServerId>;
    function RuleProbe() {
        ruleSnapshots = useActivityFollowRulesByServerId();
        return null;
    }
    const selectsFinished = (sessionId: string) => {
        const session = storage.getState().sessionListRowsByServerId[serverId]![sessionId]!;
        const policies = readActivitySessionRuleMatches({ personalFollowRulesByServerId: ruleSnapshots },
            { serverId, sessionId }, session, Date.now()).map(match => match.policy);
        return resolveFollowDeliveryV1({ policies, event: { kind: 'finished' } }).selected;
    };
    const anchorRef = React.createRef<React.ComponentRef<typeof import('react-native').View>>();
    const open = (sessionId: string) => renderSettingsView(<ActivityPersonalSessionMembershipProvider enabled>
        <RuleProbe />
        <SessionFollowHeaderChip sessionId={sessionId} serverId={serverId} compact={false} anchorRef={anchorRef} open={false} onPress={() => {}} />
        <AccountSessionFollowControl address={{ serverId, sessionId }} />
    </ActivityPersonalSessionMembershipProvider>);
    try {
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        publishRows();
        const first = await open('session-a');
        try {
            await vi.waitFor(() => expect(selectsFinished('session-a')).toBe(true));
            await vi.waitFor(() => expect(first.findByTestId('session-follow-unfollow')).not.toBeNull());
            expect(first.findByTestId('session-header-follow-chip')?.props.accessibilityLabel)
                .toBe(`${t('session.follow.editor.title')}: ${t('session.follow.policy.important')}`);
            await act(async () => { first.findByTestId('session-follow-unfollow')?.props.onPress(); });
            await vi.waitFor(() => expect(first.findByTestId('session-follow-unfollow')).toBeNull());
            expect([...unfollowed]).toEqual(['session-a']);
            expect(selectsFinished('session-a')).toBe(false);
            expect(first.findByTestId('session-header-follow-chip')?.props.accessibilityLabel)
                .toBe(`${t('session.follow.editor.title')}: ${t('session.follow.follow')}`);
            expect(selectsFinished('session-b')).toBe(true);
        } finally {
            await first.unmount();
        }
        const second = await open('session-b');
        try {
            await vi.waitFor(() => expect(second.findByTestId('session-follow-unfollow')).not.toBeNull());
            expect([...unfollowed]).toEqual(['session-a']);
        } finally {
            await second.unmount();
        }
    } finally {
        await connection.dispose();
    }
});

it('keeps the rule refresh pending until the post-save policy is read', async () => {
    const serverUrl = 'https://follow-editor-refresh.test';
    const accountId = 'follow-account';
    const serverId = await home.addHome({ name: 'Follow rules', serverUrl, accountId, currentAccount: true, followingEnabled: true });
    const stale = createDeferred<void>();
    const fresh = createDeferred<void>();
    let reads = 0;
    home.answer(serverId, '/v2/account/session-follow-rules', { select: () => {
        const version = ++reads;
        return { respondAfter: version === 1 ? stale.promise : fresh.promise, body: { rules: [{
            ruleId: 'updated-rule', receiver: { kind: 'session', sessionId: 'session-a' },
            version, inception: { createdAt: 1 }, sources: [],
            content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: version === 1 ? 'quiet' : 'important' },
                filter: normalizeSessionListFilterV1({ show: ['sessions'] }) } },
        }] } };
    } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: home.request });
    let refresh!: ReturnType<typeof useSessionFollowRules>['refresh'];
    function Rules() {
        refresh = useSessionFollowRules(serverId, true).refresh;
        return null;
    }
    const screen = await renderSettingsView(<Rules />);
    try {
        await vi.waitFor(() => expect(reads).toBe(1));
        let result: Awaited<ReturnType<typeof refresh>> | undefined;
        let pending!: Promise<void>;
        await act(async () => { pending = refresh().then(snapshot => { result = snapshot; }); });
        await act(async () => stale.resolve());
        await vi.waitFor(() => expect(reads).toBe(2));
        expect(result).toBeUndefined();
        await act(async () => { fresh.resolve(); await pending; });
        expect(result).toMatchObject({ status: 'ready', rules: [{ version: 2, definition: { policy: { preset: 'important' } } }] });
    } finally {
        stale.resolve();
        fresh.resolve();
        await screen.unmount();
        await connection.dispose();
    }
});
