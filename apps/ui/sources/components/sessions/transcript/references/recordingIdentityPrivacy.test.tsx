import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createSessionFixture, renderHook, renderScreen, renderWithSessionTranscriptSource, createTestSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { t } from '@/text';
import { MetadataSchema } from '@happier-dev/session-core/state';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const initial = storage.getState();
beforeAll(loadSyncSingletonForTests);
const address = { serverId: 'home-a', sessionId: 'private-session' };
const title = 'Confidential acquisition';
beforeEach(() => {
    vi.spyOn(sync, 'hydrateSessionListRows').mockResolvedValue(undefined);
    const session = createSessionFixture({ id: address.sessionId, serverId: address.serverId,
        metadata: { ...createSessionFixture().metadata!, name: title } });
    storage.setState({ sessions: { [session.id]: session }, settings: { ...initial.settings,
        sessionListHiddenTagIdsWhileRecording: { [address.serverId]: ['private'] } },
        sessionOrganizationTagAssignmentsBySessionKey: {
            [buildSessionOrganizationSessionKey(address.serverId, session.id)]: { sessionId: session.id, tagIds: ['private'] },
        } });
    setScreenSharingPrivacyActive(true);
});
afterEach(async () => { await standardCleanup(); vi.restoreAllMocks(); setScreenSharingPrivacyActive(false); storage.setState(initial, true); });

describe('incidental Session identity during recording', () => {
    it('masks transcript provenance and restores it when sharing ends', async () => {
        const { useTranscriptSessionIdentity } = await import('./useTranscriptSessionIdentity');
        const hook = await renderHook(() => useTranscriptSessionIdentity(address.sessionId, address.serverId));
        expect(hook.getCurrent().name).toBe(t('message.provenanceSession'));
        await act(async () => setScreenSharingPrivacyActive(false));
        expect(hook.getCurrent().name).toBe(title);
    });

    it('asks for the title of a Session nobody has opened, but not while it is hidden', async () => {
        const { useTranscriptSessionIdentity } = await import('./useTranscriptSessionIdentity');
        const row = (summaryText?: string) => createSessionListRenderableSessionFixture({ id: address.sessionId, serverId: address.serverId,
            encryptionMode: 'e2ee', encryptedContentAvailability: summaryText ? 'ready' : undefined,
            metadata: summaryText ? { ...createSessionListRenderableSessionFixture({ id: address.sessionId }).metadata!, name: undefined, summaryText } : null });
        storage.setState({ sessions: {}, sessionListRowsByServerId: { [address.serverId]: { [address.sessionId]: row() } } });
        const hydrate = vi.mocked(sync.hydrateSessionListRows).mockImplementation(async () => storage.setState({
            sessionListRowsByServerId: { [address.serverId]: { [address.sessionId]: row(title) } } }));
        const hook = await renderHook(() => useTranscriptSessionIdentity(address.sessionId, address.serverId));
        const askedWhileHidden = hydrate.mock.calls.length;
        await act(async () => setScreenSharingPrivacyActive(false));
        await vi.waitFor(() => expect(hook.getCurrent().name).toBe(title));
        const asked = hydrate.mock.calls.map(([addresses]) => addresses);
        expect(askedWhileHidden).toBe(0);
        expect(asked).toEqual([[address]]);
    });

    it('keeps the exact Agent identity for a transcript reference after unmasking', async () => {
        const { useTranscriptSessionIdentity } = await import('./useTranscriptSessionIdentity');
        const session = storage.getState().sessions[address.sessionId];
        storage.setState({ sessions: { [session.id]: { ...session, metadata: {
            ...session.metadata!,
            flavor: 'codex',
            runtimeDescriptorV1: { v: 1, agentId: 'acme.agent/codex', agent: {} },
        } } } });
        const hook = await renderHook(() => useTranscriptSessionIdentity(address.sessionId, address.serverId));
        expect(hook.getCurrent().agentId).toBeNull();
        await act(async () => setScreenSharingPrivacyActive(false));
        expect(hook.getCurrent().agentId).toBe('acme.agent/codex');
    });

    it('masks Artifact source identity while retaining the configured source link', async () => {
        const { ArtifactProvenanceLabel } = await import('@/components/artifacts/ArtifactProvenance');
        const screen = await renderScreen(<ArtifactProvenanceLabel provenance={{ sha: 'a'.repeat(64),
            sessionId: address.sessionId, machineId: 'machine-1', path: '/private/report.md' }}
            fallback="" access="owner" presentation="chip" testID="source" />);
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(title);
        expect(screen.findByTestId('source:open')).not.toBeNull();
    });

    it('masks structured reference live and captured labels without disabling navigation', async () => {
        const { StructuredReferencesRow } = await import('./StructuredReferencesRow');
        const navigate = vi.fn();
        const screen = await renderWithSessionTranscriptSource(<StructuredReferencesRow sessionId="opened-session"
            serverId={address.serverId} references={[{ kind: 'session', sessionId: address.sessionId, label: title }]}
            fileOpenEnabled={false} />, createTestSessionTranscriptSource({ sessionId: 'opened-session', navigate }));
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(title);
        await screen.pressByTestIdAsync(`transcript-session-reference:${address.sessionId}`);
        expect(navigate).toHaveBeenCalled();
    });

    it.each([true, undefined])('labels continued and forked origins from stored child lineage (%s)', async continuation => {
        setScreenSharingPrivacyActive(false);
        const child = createSessionFixture({ id: 'opened-session', serverId: address.serverId,
            metadata: MetadataSchema.parse({ ...createSessionFixture().metadata!, forkV1: { v: 1, parentSessionId: address.sessionId,
                parentCutoffSeqInclusive: 1, createdAtMs: 1, strategy: 'replay',
                ...(continuation ? { continuation: true } : {}) } }) });
        storage.setState({ sessions: { ...storage.getState().sessions, [child.id]: child } });
        const { ForkDividerRow } = await import('../forkContext/ForkDividerRow');
        const screen = await renderWithSessionTranscriptSource(<ForkDividerRow parentSessionId={address.sessionId}
            childSessionId={child.id} serverId={address.serverId} parentCutoffSeqInclusive={1} />,
        createTestSessionTranscriptSource({ sessionId: child.id, navigate: vi.fn() }));
        expect(JSON.stringify(screen.tree.toJSON())).toContain(continuation
            ? t('session.forking.continuedTitleWithParent', { parent: title })
            : t('session.forking.dividerTitleWithParent', { parent: title }));
        expect(JSON.stringify(screen.tree.toJSON())).toContain(title);
        await act(async () => setScreenSharingPrivacyActive(true));
        const masked = JSON.stringify(screen.tree.toJSON());
        expect(masked).not.toContain(title);
        expect(masked).toContain(t(continuation ? 'session.forking.continuedTitle' : 'session.forking.dividerTitle'));
    });

    it('masks a fork parent name while retaining its link', async () => {
        const { ForkDividerRow } = await import('../forkContext/ForkDividerRow');
        const screen = await renderWithSessionTranscriptSource(<ForkDividerRow parentSessionId={address.sessionId}
            childSessionId="opened-session" serverId={address.serverId} parentCutoffSeqInclusive={1} />,
        createTestSessionTranscriptSource({ sessionId: 'opened-session', navigate: vi.fn() }));
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(title);
        expect(screen.findByTestId(`transcript-fork-divider-open-parent:${address.sessionId}:opened-session`)).not.toBeNull();
    });

    it('opens the parent at the inclusive cutoff', async () => {
        const { ForkDividerRow } = await import('../forkContext/ForkDividerRow');
        const navigate = vi.fn();
        const screen = await renderWithSessionTranscriptSource(<ForkDividerRow parentSessionId={address.sessionId}
            childSessionId="opened-session" serverId={address.serverId} parentCutoffSeqInclusive={8} />,
        createTestSessionTranscriptSource({ sessionId: 'opened-session', navigate }));
        await screen.pressByTestIdAsync(`transcript-fork-divider-open-parent:${address.sessionId}:opened-session`);
        expect(navigate).toHaveBeenCalledWith(
            `/session/${address.sessionId}?serverId=${address.serverId}&jumpSeq=at-or-before%3A8`,
        );
    });

    it('does not borrow a private fork parent identity from another Home with the same Session id', async () => {
        const { ForkDividerRow } = await import('../forkContext/ForkDividerRow');
        const screen = await renderWithSessionTranscriptSource(<ForkDividerRow parentSessionId={address.sessionId}
            childSessionId="opened-session" serverId="home-b" parentCutoffSeqInclusive={1} />,
        createTestSessionTranscriptSource({ sessionId: 'opened-session', navigate: vi.fn() }));
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(title);
    });

    it('masks Voice target labels and distinctive avatars', async () => {
        const { useVoiceTargetName, VoiceTargetIdentity } = await import('@/components/voice/presence/VoiceTargetIdentity');
        const hook = await renderHook(() => useVoiceTargetName(address));
        expect(hook.getCurrent()).toBe(t('message.provenanceSession'));
        const screen = await renderScreen(<VoiceTargetIdentity address={address} size="pill" avatarOnly />);
        expect(screen.tree.toJSON()).toBeNull();
    });
});
