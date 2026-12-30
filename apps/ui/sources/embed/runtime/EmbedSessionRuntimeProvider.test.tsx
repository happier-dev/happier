// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.happier.dev/embed/new" }

import * as React from 'react';
import { act } from 'react-test-renderer';
import { UnistylesRuntime } from 'react-native-unistyles';
import { ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1, AccountApiTokenSelfV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { EmbedHostToFrameEnvelopeV1Schema, EmbedPublicKeyV1Schema, type EmbedStyleV1 } from '@happier-dev/protocol/embed';
import { EmbedBridgeRuntime } from '@/embed/bridge/EmbedBridgeRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { darkTheme, lightTheme, type Theme } from '@/theme';
import { readThemeRuntimeInk } from '@/theme/profiles/themeProfileRuntime';
import { resolveThemeStyleScales } from '@/theme/themeStyleScales';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installBrowserStorageLockBoundary, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { EmbedSessionRuntimeProvider, useEmbedSessionRuntime } from './EmbedSessionRuntimeProvider';
import type { EmbedSessionRuntime } from './createEmbedSessionRuntime';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
afterEach(() => { resetRuntimeFetch(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('frame-owned runtime mount', () => {
    it('applies replacement host styles like a fresh frame and keeps them on UI-only updates', async () => {
        const savedStyle: EmbedStyleV1 = { v: 1, mode: 'light', radius: 'sharp', colors: { light: { 'text.primary': '#345678' } } };
        const firstStyle: EmbedStyleV1 = {
            v: 1, mode: 'dark', radius: 'round', parts: { composer: { radius: 'xxl' } },
            colors: { dark: { 'text.primary': '#abcdef' }, light: { 'text.primary': '#654321' } },
        };
        const nextStyle: EmbedStyleV1 = { v: 1, radius: 'soft' };
        const parentOrigin = 'https://allowed.example';
        const self = AccountApiTokenSelfV1Schema.parse({
            accountId: 'account', accountEncryptionMode: 'plain', expiresAt: null, parentTokenId: null,
            credentialId: '00000000-0000-4000-8000-000000000001',
            grant: { v: 1, actions: { families: [], ids: ['session.spawn_new'] },
                targets: { sessions: [], machines: ['bound-machine'] }, approve: false, origins: [parentOrigin],
                models: null, permissionModes: null, create: { machineId: 'bound-machine',
                    agentTargetKey: 'agent:happier.agent.claude/claude', directory: 'managed',
                    placement: { folderId: null, tagIds: [] } } },
            embedConfig: { v: 1, ui: { attachments: true }, newChat: { enabled: true },
                organization: { folderId: null, tagIds: [] }, style: savedStyle },
        });
        setRuntimeFetch(async (url) => {
            const path = new URL(String(url)).pathname;
            if (path === ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1) return Response.json(self);
            if (path === '/v1/actions/action.options.resolve') return Response.json({
                v: 1, actionId: 'action.options.resolve', execution: { ok: true,
                    result: { actionId: 'session.spawn_new', fieldPath: 'modelSelection', optionsSourceId: null, options: [] } },
            });
            throw new Error(`Unexpected request: ${path}`);
        });
        const themes: Record<'light' | 'dark', Theme> = { light: lightTheme, dark: darkTheme };
        vi.spyOn(UnistylesRuntime, 'updateTheme').mockImplementation((mode, update) => {
            if (mode === 'light' || mode === 'dark') themes[mode] = update(themes[mode]);
        });
        let visibleTheme: 'light' | 'dark' = 'light';
        vi.spyOn(UnistylesRuntime, 'setTheme').mockImplementation(mode => {
            if (mode === 'light' || mode === 'dark') visibleTheme = mode;
        });
        const appearance = () => ({
            ink: readThemeRuntimeInk().toLowerCase(),
            radius: themes[visibleTheme].borderRadius.xl,
            composerRadius: themes[visibleTheme].parts.composer.radius,
        });
        let latest: ReturnType<typeof useEmbedSessionRuntime> | undefined;
        function Probe() { latest = useEmbedSessionRuntime(); return null; }

        const identity = { instanceId: 'instance', mountNonce: 'nonce' };
        const originalUrl = window.location.href;
        window.history.replaceState(null, '', '?i=instance&n=nonce');
        const ready = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
        const inFrame = async (initial: EmbedStyleV1, verify: (configure: (style?: EmbedStyleV1) => void) => Promise<void>) => {
            latest = undefined;
            ready.mockClear();
            const channel = new MessageChannel();
            const screen = await renderScreen(<EmbedSessionRuntimeProvider endpointUrl="https://home.example">
                <EmbedBridgeRuntime /><Probe />
            </EmbedSessionRuntimeProvider>);
            try {
                await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ready' }), '*'));
                const envelope = (sequence: number, payload: unknown) =>
                    EmbedHostToFrameEnvelopeV1Schema.parse({ direction: 'hostToFrame', version: 1, identity, sequence, payload });
                await act(async () => {
                    window.dispatchEvent(new MessageEvent('message', { source: window.parent, origin: parentOrigin,
                        data: envelope(0, { kind: 'init', identity, style: initial, credential: {
                            token: 'test-credential', expiresAt: new Date(Date.now() + 900_000).toISOString(),
                        } }), ports: [channel.port2] }));
                });
                await vi.waitFor(() => expect(latest?.snapshot.phase).toBe('ready'));
                let sequence = 0;
                await verify(style => channel.port1.postMessage(envelope(++sequence, style
                    ? { kind: 'configure', style, ui: { modelPicker: true } }
                    : { kind: 'configure', ui: { modelPicker: false } })));
            } finally {
                await screen.unmount();
                channel.port1.close();
                channel.port2.close();
            }
        };
        try {
            let fresh: ReturnType<typeof appearance> | undefined;
            await inFrame(nextStyle, async () => {
                await vi.waitFor(() => expect(appearance().ink).toBe('#345678'));
                fresh = appearance();
            });
            await inFrame(firstStyle, async (configure) => {
                await vi.waitFor(() => expect(appearance().ink).toBe('#abcdef'));
                expect(appearance().radius).not.toBe(fresh?.radius);
                expect(appearance().composerRadius).not.toBe(fresh?.composerRadius);
                configure(nextStyle);
                await vi.waitFor(() => expect(latest?.snapshot.ui.modelPicker).toBe(true));
                expect(appearance()).toEqual(fresh);
                configure();
                await vi.waitFor(() => expect(latest?.snapshot.ui.modelPicker).toBe(false));
                expect(appearance()).toEqual(fresh);
                configure({ v: 1 });
                await vi.waitFor(() => expect(latest?.snapshot.ui.modelPicker).toBe(true));
                const saved = resolveThemeStyleScales({ radius: savedStyle.radius });
                expect(appearance()).toEqual({
                    ink: '#345678', radius: saved.borderRadius.xl, composerRadius: saved.parts.composer.radius,
                });
            });
        } finally {
            window.history.replaceState(null, '', originalUrl);
        }
    });
    it('resolves the runtime Home from the frame server selection', async () => {
        const restoreBrowserStorageLock = installBrowserStorageLockBoundary();
        const events = new EventTarget();
        vi.stubGlobal('window', {
            location: new URL('https://app.happier.dev/embed/new?server=https%3A%2F%2Fcredential-home.example&i=instance&n=nonce'),
            addEventListener: events.addEventListener.bind(events),
            removeEventListener: events.removeEventListener.bind(events),
        });
        let observedEndpoint: string | null = null;
        function Probe() {
            observedEndpoint = useEmbedSessionRuntime().runtime.endpointUrl;
            return React.createElement('RuntimeProbe');
        }
        const screen = await renderScreen(<EmbedSessionRuntimeProvider><Probe /></EmbedSessionRuntimeProvider>);
        try {
            await vi.waitFor(() => expect(observedEndpoint).toBe('https://credential-home.example'));
        } finally {
            await screen.unmount();
            restoreBrowserStorageLock();
        }
    });
    it('provides an unadmitted loading runtime with an ephemeral public recipient and no credential', async () => {
        const observed: Array<{ phase: string; token: string | null; publicKey: string; endpoint: string }> = [];
        function Probe() {
            const { runtime, snapshot } = useEmbedSessionRuntime();
            observed.push({ phase: snapshot.phase, token: snapshot.credential?.token ?? null,
                publicKey: runtime.embedPublicKey, endpoint: runtime.endpointUrl });
            return React.createElement('RuntimeProbe');
        }
        const screen = await renderScreen(<EmbedSessionRuntimeProvider endpointUrl="https://home.example"><Probe /></EmbedSessionRuntimeProvider>);
        try {
            await waitForTestEvent(screen.subscribe, () => observed.at(-1), value => value !== undefined);
            expect(observed.at(-1)).toMatchObject({ phase: 'loading', token: null, endpoint: 'https://home.example' });
            expect(EmbedPublicKeyV1Schema.safeParse(observed.at(-1)?.publicKey).success).toBe(true);
        } finally {
            await screen.unmount();
        }
    });
    it('retires the page on hide and creates a different recipient after a browser restore', async () => {
        const events = new EventTarget();
        // Browser lifecycle is the genuine external boundary; crypto/runtime owners stay real.
        vi.stubGlobal('window', { location: new URL('https://home.example/embed/new'),
            addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) });
        const roots: EmbedSessionRuntime[] = [];
        function Probe() {
            const { runtime } = useEmbedSessionRuntime();
            if (roots.at(-1) !== runtime) roots.push(runtime);
            return React.createElement('RuntimeProbe');
        }
        const screen = await renderScreen(<EmbedSessionRuntimeProvider endpointUrl="https://home.example"><Probe /></EmbedSessionRuntimeProvider>);
        await vi.waitFor(() => expect(roots).toHaveLength(1));
        const first = roots[0]!;
        await act(async () => { events.dispatchEvent(new Event('pagehide')); });
        expect(first.getSnapshot().credential).toBeNull();
        expect(first.getSnapshot().phase).toBe('error');
        await act(async () => { events.dispatchEvent(new Event('pageshow')); });
        await vi.waitFor(() => expect(roots).toHaveLength(2));
        expect(roots[1]!.embedPublicKey).not.toBe(first.embedPublicKey);
        expect(roots[1]!.getSnapshot().credential).toBeNull();
        await screen.unmount();
    });
});
