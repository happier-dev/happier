import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import axios from 'axios';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { getBuiltInThemeLibraryEntries } from '@/theme/profiles/builtInThemeProfiles';
import { storage } from '@/sync/domains/state/storage';
import { createDeferred } from '@/dev/testkit';
import { TokenStorage, subscribeHomeCredentialMutations } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { buildVoiceTranscriptHistorySessionMetadata, VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@/voice/persistence/voiceTranscriptHistorySession';
import { buildRealtimeConversationRawRecord } from '@/voice/transcript/VoiceTranscriptProjector';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Appearance: { getColorScheme: () => 'light' },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const originalState = storage.getState();
const originalAxiosAdapter = axios.defaults.adapter;
afterEach(() => {
    standardCleanup();
    storage.setState(originalState, true);
    axios.defaults.adapter = originalAxiosAdapter;
    vi.unstubAllGlobals();
});

const artifactId = 'scope-fixture';
const artifactPath = `/v1/artifacts/${artifactId}`;

function bearer(jti: string, sub = 'account-a', sid: string | null = 'artifact-sign-in'): string {
    return `e30.${Buffer.from(JSON.stringify({
        sub,
        ...(sid === null ? {} : { sid, provenance: { v: 1, kind: 'account', authority: 'present_user' } }),
        jti,
        tokenEpoch: 0,
        exp: 4_102_444_800,
    })).toString('base64url')}.signature`;
}

async function openRenewingAccount(handleRequest: (path: string, init?: RequestInit) => Promise<Response | null>) {
    const bootstrap = createDeferred<void>();
    const published = createDeferred<void>();
    const renewed = bearer('after');
    const unsubscribe = subscribeHomeCredentialMutations(event => {
        if (event.kind === 'credentials_set' && event.credentials?.token === renewed) published.resolve();
    });
    const disposeRenewal = () => { bootstrap.resolve(); unsubscribe(); };
    try {
        const account = await createSecretSettingsTestHarness({
            token: bearer('before'),
            handleRequest: async (path, init) => {
                if (path !== ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1) return handleRequest(path, init);
                await bootstrap.promise;
                return Response.json({ token: renewed, refreshCredential: 'hpr1.signin.test-secret' });
            },
        });
        return {
            ...account,
            renew: async () => { bootstrap.resolve(); await published.promise; },
            dispose: async () => { disposeRenewal(); standardCleanup(); await account.dispose(); },
        };
    } catch (error) {
        disposeRenewal();
        throw error;
    }
}

describe('theme library Account scope admission', () => {
    it('dispatches the next Artifact read with the renewed bearer for the same sign-in', async () => {
        const authorizedReads: Array<'initial' | 'renewed' | 'unexpected'> = [];
        const account = await openRenewingAccount(async (path, init) => {
            if (path !== artifactPath) return null;
            const authorization = new Headers(init?.headers).get('authorization');
            authorizedReads.push(authorization === `Bearer ${bearer('before')}` ? 'initial'
                : authorization === `Bearer ${bearer('after')}` ? 'renewed' : 'unexpected');
            return Response.json({ error: 'Artifact not found' }, { status: 404 });
        });
        try {
            const read = () => sync.fetchArtifactWithBody(artifactId, { fresh: true, expectedScope: account.scope });
            await expect(read()).resolves.toBeNull();
            expect(authorizedReads).toEqual(['initial']);
            await account.renew();
            await expect(read()).resolves.toBeNull();
            expect(authorizedReads).toEqual(['initial', 'renewed']);
        } finally { await account.dispose(); }
    });

    const retiredScope = /Artifact Account scope (?:is unavailable|changed)/;
    it.each([
        { change: 'Account', before: bearer('before'), next: { token: bearer('after', 'account-b') },
            refusal: /Artifact Account scope (?:is unavailable|changed)|authenticated account does not match requested scope/ },
        { change: 'sign-in', before: bearer('before'), next: { token: bearer('after', 'account-a', 'another-sign-in') }, refusal: retiredScope },
        { change: 'key material', before: bearer('before'), next: {
            token: bearer('after'), secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url'),
        }, refusal: /Artifact Account scope (?:is unavailable|changed)|this device holds its active encryption keys/ },
        { change: 'legacy bearer', before: bearer('before', 'account-a', null), next: { token: bearer('after', 'account-a', null) }, refusal: retiredScope },
    ])('refuses an Artifact read after a stored $change change without dispatch', async ({ before, next, refusal }) => {
        const serverUrl = `https://artifact-scope-${crypto.randomUUID()}.example.test`;
        const account = await createSecretSettingsTestHarness({ serverUrl, token: before });
        try {
            await expect(TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: account.scope.serverId }, next)).resolves.toBe(true);
            await expect(sync.fetchArtifactWithBody(artifactId, { fresh: true, expectedScope: account.scope }))
                .rejects.toThrow(refusal);
            expect(account.request.mock.calls.some(([input]) => new URL(String(input)).pathname === artifactPath)).toBe(false);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('refuses an Artifact read for a different Home with its own stored credentials', async () => {
        const account = await createSecretSettingsTestHarness({ token: bearer('before') });
        const otherHome = await upsertServerProfile({ serverUrl: `https://artifact-other-${crypto.randomUUID()}.example.test` });
        try {
            const otherScope = { serverId: otherHome.id, accountId: account.scope.accountId };
            await expect(TokenStorage.setCredentialsForServerUrl(otherHome.serverUrl, otherScope, account.credentials)).resolves.toBe(true);
            await expect(sync.fetchArtifactWithBody(artifactId, { fresh: true, expectedScope: otherScope }))
                .rejects.toThrow('Artifact Account scope changed');
            expect(account.request.mock.calls.some(([input]) => new URL(String(input)).pathname === artifactPath)).toBe(false);
        } finally {
            await TokenStorage.removeCredentialsForServerUrl(otherHome.serverUrl, { serverId: otherHome.id });
            await removeServerProfile(otherHome.id);
            standardCleanup();
            await account.dispose();
        }
    });

    it('ensures a hosted Session and persists its voice transcript after renewal', async () => {
        const sessionId = 'renewed-hosted-session';
        const localId = 'after-renewal';
        const sessionHttp = createSessionMetadataHttpBoundary(() => ({}));
        const renewedWrites: string[] = [];
        const account = await openRenewingAccount(async (path, init) => {
            if (init?.method !== 'POST') return null;
            if (path === '/v1/sessions' || path === `/v2/sessions/${sessionId}/messages`) {
                if (new Headers(init.headers).get('authorization') !== `Bearer ${bearer('after')}`) {
                    return Response.json({ error: 'unauthorized' }, { status: 401 });
                }
                renewedWrites.push(path);
            }
            if (path === '/v1/sessions') return sessionHttp.createSessionFromPost(sessionId, init);
            if (path === `/v2/sessions/${sessionId}/messages`) {
                return Response.json({ didWrite: true, message: { id: 'renewed-message', seq: 1, localId, createdAt: 100 } });
            }
            return null;
        });
        const request = account.request.getMockImplementation();
        if (!request) throw new Error('Account HTTP boundary missing');
        account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (input, init) =>
            sessionHttp.handle(input, init) ?? request(input, init)));
        try {
            await account.renew();
            await expect(sync.ensureHostedSystemSession({
                tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
                metadata: buildVoiceTranscriptHistorySessionMetadata(),
            })).resolves.toMatchObject({ sessionId });
            await sync.persistSessionTranscriptMessage({
                sessionId, localId, createdAt: 100, messageRole: 'agent',
                rawRecord: buildRealtimeConversationRawRecord({ id: localId, role: 'assistant', text: 'Renewed transcript' }),
            });
            expect(renewedWrites).toEqual(['/v1/sessions', `/v2/sessions/${sessionId}/messages`]);
        } finally { await account.dispose(); }
    });

    it('refuses explicit absent Account scope without borrowing the active library', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        try {
            await sync.awaitBootstrapForegroundAcquisition();
            await expect(sync.withThemeProfileLibrary(async () => 'admitted', { expectedScope: account.scope }))
                .resolves.toBe('admitted');
            await expect(sync.withThemeProfileLibrary(async () => 'borrowed current Account', { expectedScope: null }))
                .rejects.toThrow('Artifact Account scope changed');
        } finally {
            standardCleanup();
            await account.dispose();
        }
    });
    it('animates one visible library selection and preserves preferences changed before the effect', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { JSDOM } = await import('jsdom');
        const dom = new JSDOM('', { pretendToBeVisual: true });
        const reference = getBuiltInThemeLibraryEntries().find(entry => entry.mode === 'light')!.reference;
        const darkReference = getBuiltInThemeLibraryEntries().find(entry => entry.mode === 'dark')!.reference;
        const transition = vi.fn((update: () => Promise<void>) => {
            const committed = Promise.resolve().then(async () => {
                storage.getState().applyLocalSettings({ themePreference: 'dark', uiFontScale: 1.2,
                    themeProfileSelection: { light: null, dark: darkReference } });
                await update();
            });
            return { ready: committed, updateCallbackDone: committed };
        });
        Object.assign(dom.window.document.documentElement, { animate: vi.fn() });
        Object.assign(dom.window.document, { startViewTransition: transition });
        vi.stubGlobal('document', dom.window.document);
        try {
            await sync.awaitBootstrapForegroundAcquisition();
            storage.getState().applyLocalSettings({ themePreference: 'light', themeProfileSelection: { light: null, dark: null } });
            await sync.withThemeProfileLibrary(library => library.select({ mode: 'light', reference }), { expectedScope: account.scope });
            expect(transition).toHaveBeenCalledTimes(1);
            expect(storage.getState().localSettings).toMatchObject({ themePreference: 'dark', uiFontScale: 1.2,
                themeProfileSelection: { light: reference, dark: darkReference } });
            // An unchanged reference is a library no-op; changing the hidden mode does not paint.
            await sync.withThemeProfileLibrary(library => library.select({ mode: 'light', reference }), { expectedScope: account.scope });
            await sync.withThemeProfileLibrary(library => library.select({ mode: 'light', reference: null }), { expectedScope: account.scope });
            expect(transition).toHaveBeenCalledTimes(1);
            expect(storage.getState().localSettings.themeProfileSelection).toEqual({ light: null, dark: darkReference });
        } finally { standardCleanup(); await account.dispose(); vi.unstubAllGlobals(); dom.window.close(); }
    });

});
