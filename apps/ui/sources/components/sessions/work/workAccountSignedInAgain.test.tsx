import * as React from 'react';
import { act } from 'react-test-renderer';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { Modal } from '@/modal';
import type { Session } from '@/sync/domains/state/storageTypes';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The card names the account and its sign-in, so the words themselves are read here.
vi.mock('@/text', async () => vi.importActual<typeof import('@/text')>('@/text'));
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
const { NO_SESSION_AGENT_ACTIVITY_ATTENTION } = await import('@/sync/domains/session/agentActivity');
const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
const { useSessionWorkSourcesOwner } = await import('./sessionWorkSources');
const { WorkConnectedAccountCards } = await import('./WorkFailureCards');
type Projection = ReturnType<typeof useSessionWorkSourcesOwner>['projection'];

const ACCOUNT = 'work-owner';
const SERVICE = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const REFUSED_AT = Date.now();
const initial = storage.getState();
let home: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let serverId = '';
let profileReads = 0;

beforeEach(async () => {
    profileReads = 0;
    home = await restoreServerAccountForTest({ serverUrl: 'https://work-signed-in-again.test', serverIdentityId: 'srv_work_signed_in_again', accountId: ACCOUNT,
        request: async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') profileReads += 1;
            return path === '/v1/account/encryption/currentness' ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : null;
        } });
    serverId = home.serverId;
    storage.getState().activateProfileScope({ serverId, accountId: ACCOUNT });
});
afterEach(async () => { storage.setState(initial, true); await home.dispose(); await standardCleanup(); });

const showAccount = (status: 'needs_reauth' | 'connected', lastRefreshSuccessAt?: number) => storage.getState().applyProfile({
    ...storage.getState().profile, id: ACCOUNT, connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: SERVICE, accountId: 'work' }, status, authenticationModeId: 'oauth', displayName: 'Work login',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: null,
        ...(lastRefreshSuccessAt === undefined ? {} : { lastRefreshSuccessAt }),
    })] });

const refusal = (keyRefused: boolean) => ({ v: 1, scope: 'primary_session', status: 'failed', agentId: 'codex', agentTurnId: 'helper-turn', occurredAt: REFUSED_AT,
    source: 'auth_error', code: 'provider_endpoint_auth_required',
    usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
        connectedService: { serviceId: 'happier.agent.codex/openai-codex', groupId: null, profileId: 'work' },
        ...(keyRefused ? { limitCategory: 'auth_invalid' } : {}) } }) as SessionRuntimeIssueV1;

/** The lead and, unless a Run was refused, its helper: what the Home stores of them stays as it is from here on. */
function showSessions(helper: Partial<Session> | null) {
    const sessions = [
        createSessionFixture({ id: 'lead', serverId, encryptionMode: 'plain', access: createSessionAccessFixture() }),
        ...(helper ? [createSessionFixture({ id: 'helper', serverId, encryptionMode: 'plain', manager: { sessionId: 'lead' }, access: createSessionAccessFixture(),
            active: true, activeAt: REFUSED_AT, latestTurnId: 'helper-turn', latestTurnStatus: 'failed', latestTurnStatusObservedAt: REFUSED_AT,
            viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }), ...helper })] : []),
    ];
    storage.setState({ sessions: Object.fromEntries(sessions.map(session => [session.id, session])),
        sessionListRowsByServerId: { [serverId]: Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])) } });
}

/** The Work of the lead through its real sources, with the card that stands above it. */
async function openWork(refusedRun?: SessionRuntimeIssueV1) {
    let projection: Projection | null = null;
    const run = { id: 'review', kind: 'execution_run' as const, status: 'failed' as const, title: 'Review', metaDetail: null, startedAtMs: REFUSED_AT, endedAtMs: REFUSED_AT,
        provenance: 'local' as const, detailState: 'loaded' as const, parentId: null, runId: 'review', sidechainId: null, subagentId: 'review',
        attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION };
    const entries = [run];
    const readSubagentForEntry = () => ({
        capabilities: { canOpen: false, canSend: false, canStop: false, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: false },
        executionRunFailure: { code: 'provider_endpoint_auth_required', message: 'Refused', runtimeIssueV1: refusedRun } });
    function Work() {
        const activity = useSessionAgentActivity({ sessionId: 'lead', serverId });
        const agentActivity = React.useMemo(() => refusedRun
            ? { ...activity, entries, readSubagentForEntry } as unknown as typeof activity : activity, [activity]);
        projection = useSessionWorkSourcesOwner({ sessionId: 'lead', serverId, ownerMetadata: null, agentActivity }).projection;
        return <WorkConnectedAccountCards projection={projection} />;
    }
    const screen = await renderScreen(<Work />);
    return { screen, asks: () => screen.findByTestId('session-work-cause-repair') !== null,
        card: () => screen.findByTestId('session-work-waiting-together') !== null,
        statuses: () => [...projection!.sessions, ...projection!.backgroundRuns].map(({ status }) => status.bucket),
        runTone: () => projection!.backgroundRuns[0]?.status.tone };
}

describe('work that a refused account stopped', () => {
    it('asks for the sign-in only until the account works again, without waiting for the helper’s next turn', async () => {
        showAccount('needs_reauth');
        showSessions({ lastRuntimeIssue: refusal(false) });
        const work = await openWork();
        expect(work.asks()).toBe(true);
        expect(work.statuses()).toEqual(['needs_you']);
        await act(async () => showAccount('connected'));
        expect(work.card()).toBe(false);
        expect(work.statuses()).not.toContain('needs_you');
        await act(async () => showAccount('needs_reauth'));
        expect(work.asks()).toBe(true);
        await work.screen.unmount();
    });

    it('goes on asking for a refused key that still reads as connected, until a sign-in newer than the refusal', async () => {
        showAccount('connected', REFUSED_AT - 1);
        showSessions({ lastRuntimeIssue: refusal(true) });
        const work = await openWork();
        expect(work.asks()).toBe(true);
        await act(async () => showAccount('connected', REFUSED_AT + 1));
        expect(work.card()).toBe(false);
        await work.screen.unmount();
    });

    it('reads a refused bounded Run as an ordinary failed one once its key was replaced', async () => {
        showAccount('connected', REFUSED_AT - 1);
        showSessions(null);
        const work = await openWork(refusal(true));
        expect(work.asks()).toBe(true);
        expect(work.statuses()).toEqual(['needs_you']);
        await act(async () => showAccount('connected', REFUSED_AT + 1));
        expect(work.card()).toBe(false);
        expect(work.statuses()).toEqual(['finished']);
        expect(work.runTone()).toBe('danger');
        await work.screen.unmount();
    });

    it('never judges somebody else’s account by the reader’s own of the same id', async () => {
        showAccount('connected', REFUSED_AT + 1);
        showSessions({ lastRuntimeIssue: refusal(true), access: createSessionAccessFixture('view'), accessLevel: 'view' });
        const work = await openWork();
        expect(work.card()).toBe(true);
        expect(work.asks()).toBe(false);
        await work.screen.unmount();
    });

    it('reads the account again after the sign-in opened from the card, as its new time alone is not pushed', async () => {
        showAccount('connected', REFUSED_AT - 1);
        showSessions({ lastRuntimeIssue: refusal(true) });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        try {
            const work = await openWork();
            await pressTestInstanceAsync(work.screen.findByTestId('session-work-cause-repair')!);
            const { onResult } = show.mock.calls[0]![0].props as unknown as { onResult: (result: object) => void };
            const before = profileReads;
            await act(async () => onResult({ kind: 'connected', account: { service: SERVICE, accountId: 'work' } }));
            await vi.waitFor(() => expect(profileReads).toBeGreaterThan(before));
            await work.screen.unmount();
        } finally { show.mockRestore(); hide.mockRestore(); }
    });
});
