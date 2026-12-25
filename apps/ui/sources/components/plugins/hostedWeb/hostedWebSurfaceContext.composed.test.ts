import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type {
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
    PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import { PLUGIN_UI_HOST_METHODS_V1, PluginUiHostApiWireEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui';
import type {
    PluginUiHostMethodV1,
    PluginUiResourceSubscriptionEventV1,
} from '@happier-dev/protocol/plugins/ui';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
import { HostedMountedRenderHostMessageV1Schema, mountedRenderMethodV1,
    type MountedRenderGuestTransport, type MountedRenderRequestV1, type MountedRenderResponseV1 } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { PluginHostedWebBridgeEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createContext, runInContext } from 'node:vm';

import { createPluginHostedWebHostApiBridgeHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import { connectHostedWebActionClient } from '@/dev/testkit/connectHostedWebActionClient';
import { createPluginSurfaceHostApiError } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { createPluginSurfaceContext } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { resolvePluginUiTranslationBundle } from '@/sync/domains/plugins/ui/i18n';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import { HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT } from './guestBootstrap.generated';

/**
 * §7 layer 3 — the public hosted-web client against the real host bridge, with
 * neither end hand-built.
 *
 * The host composes its snapshot through the one context owner and the one theme
 * projection; the guest parses it through the SDK's strict `readSurface`. A
 * disagreement about the exact target, the semantic theme or the translation
 * bundle fails here rather than at author time.
 */
const requestSurface: PluginUiSurfaceContextV1 = {
    pluginId: 'acme.preview',
    contributionId: 'preview-web',
    surfaceId: 'sessionSurface:acme.preview:preview-pane',
    sessionId: 'session-1',
    placement: 'sessionPane',
    platform: 'web',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

const identity = {
    instanceId: 'preview-instance-7',
    mountNonce: 'nonce-1',
} as const;

const translatedProjection: PluginUiProjectionModel = {
    ...EMPTY_PLUGIN_UI_PROJECTION,
    translationsByPluginId: {
        'acme.preview': {
            id: 'translations:acme.preview',
            pluginId: 'acme.preview',
            contributionKind: 'translations',
            locales: ['en', 'fr'],
            bundles: {
                en: { 'preview.title': 'Preview', 'preview.onlyEnglish': 'English only' },
                fr: { 'preview.title': 'Aperçu' },
            },
        },
    },
} as unknown as PluginUiProjectionModel;

const targetedContributions = {
    target: {
        pluginId: 'acme.target',
        occurrenceId: 'target-occurrence-1',
        sourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'target-generation-1',
            installSource: 'archive',
        },
    },
    points: [],
} as const satisfies SurfaceContext['targetedContributions'];

function themeForProfile(index: number, mode: 'light' | 'dark' = 'dark') {
    const definition = BUILT_IN_THEME_PROFILES[index];
    if (!definition) throw new Error('missing built-in theme profile fixture');
    return projectPluginUiTheme(resolveThemeProfile({ mode, profile: definition.profile }));
}

function createHostSurface(input: Readonly<{
    themeProfileIndex: number;
    locale: string;
    accountEncryptionMode?: SurfaceContext['accountEncryptionMode'];
    target?: SurfaceContext['target'];
}>): SurfaceContext {
    return createPluginSurfaceContext({
        mount: {
            kind: 'destination',
            destination: { pluginId: 'acme.preview', localId: 'preview-web' },
            container: 'rightPane',
        },
        target: input.target ?? { kind: 'session', sessionId: 'session-1', agentId: 'codex' },
        accountEncryptionMode: input.accountEncryptionMode ?? 'e2ee',
        environment: {
            platform: 'web',
            locale: input.locale,
            direction: 'ltr',
            colorScheme: 'dark',
            contrast: 'normal',
            textScale: 1,
            reducedMotion: false,
            screenReaderEnabled: false,
            safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
            theme: themeForProfile(input.themeProfileIndex),
            columnVisible: false,
        },
        translations: resolvePluginUiTranslationBundle({
            projection: translatedProjection,
            pluginId: 'acme.preview',
            locale: input.locale,
        }),
        targetedContributions,
    });
}

function connectClient(input: Readonly<{
    surface: SurfaceContext;
    handleRequest?: (request: PluginUiHostApiRequestEnvelopeV1) => PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1>;
    withPushChannel?: boolean;
    methods?: readonly PluginUiHostMethodV1[];
    observeReply?: (payload: PluginUiJsonValueV1) => void;
}>) {
    return connectHostedWebActionClient({ ...input, requestSurface, identity, methods: input.methods ?? PLUGIN_UI_HOST_METHODS_V1 });
}

describe('hosted-web surface context over the real bridge and public client (§3.2, §3.3)', () => {
    it.each([false, true, undefined])('carries the effect evidence of a hosted Action refusal (%s)', async effectAttempted => {
        const reply = createDeferred<PluginUiJsonValueV1>();
        const { client, handler } = await connectClient({
            surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
            methods: ['executeAction'],
            withPushChannel: true,
            observeReply(payload) {
                if (payload && typeof payload === 'object' && !Array.isArray(payload)
                    && 'method' in payload && payload.method === 'executeAction') reply.resolve(payload);
            },
            handleRequest: () => createPluginSurfaceHostApiError('approval_canceled', [], undefined, {
                details: 'owner-supplied detail',
                ...(effectAttempted === undefined ? {} : { effectAttempted }),
            }),
        });
        onTestFinished(() => handler.dispose());

        const result = client.executeAction({ pluginId: requestSurface.pluginId, localId: 'work/fill' }, {}).catch((error: unknown) => error);
        expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse(await reply.promise).success).toBe(true);
        const failure = await result;
        expect(failure).toMatchObject({ code: 'approval_canceled', details: 'owner-supplied detail' });
        if (effectAttempted === undefined) {
            expect(failure).not.toHaveProperty('data.effectAttempted');
        } else {
            expect(failure).toMatchObject({ data: { effectAttempted } });
        }
    });

    it('opens a Project page and dispatches its qualified Action over the installed bridge', async () => {
        const projectKey = 'pricing-project';
        const action = { pluginId: requestSurface.pluginId, localId: 'work/list' };
        const { targetedContributions: _unmounted, ...surface } = createHostSurface({
            themeProfileIndex: 0, locale: 'en', target: { kind: 'project', projectKey },
        });
        const { client, handler } = await connectHostedWebActionClient({
            requestSurface: { pluginId: requestSurface.pluginId, contributionId: requestSurface.contributionId,
                surfaceId: 'project-preview', placement: 'projectSurface', platform: 'web', channel: 'internal',
                resourceScope: [], diagnostics: [] },
            surface: { ...surface, mount: { kind: 'destination', container: 'appPage',
                destination: { pluginId: requestSurface.pluginId, localId: 'project-preview' } } },
            identity, methods: ['context', 'executeAction'],
            handleRequest(request) { return request.payload ?? null; },
        });
        onTestFinished(() => handler.dispose());
        await expect(client.context()).resolves.toMatchObject({ target: { kind: 'project', projectKey } });
        await expect(client.executeAction(action, { projectKey })).resolves.toEqual({ action, input: { projectKey } });
    });

    it.each(['installed SDK', 'generated hosted document'] as const)('negotiates exact render readiness and retires it with the %s', async entry => {
        const listeners = new Set<(event: { data: unknown }) => void>();
        const dispatch = (data: unknown) => { for (const listener of listeners) listener({ data }); };
        const surface = createHostSurface({ themeProfileIndex: 0, locale: 'en' });
        const activeAccount = new AbortController();
        let publishAccess: ((active: boolean) => void) | undefined;
        const handlers = new Map<string, (raw: unknown, signal?: AbortSignal) => Promise<MountedRenderResponseV1>>();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface: requestSurface, requestIdPrefix: 'installed-guest', identity,
            bootstrap: { frameOrigin: 'null' },
            canonicalHostApi: { identity, authorPlugin: { id: 'acme.preview', version: '1.0.0' },
                surface: surface as unknown as PluginUiJsonValueV1, methods: [...PLUGIN_UI_HOST_METHODS_V1] },
            mountedRender: { machineId: 'machine', accountId: 'requester', serverId: 'home',
                onRetire(cancel) {
                    if (activeAccount.signal.aborted) cancel();
                    else activeAccount.signal.addEventListener('abort', cancel, { once: true });
                    return { dispose: () => activeAccount.signal.removeEventListener('abort', cancel) };
                },
                watchArtifactAccess(artifactId, listener) {
                    expect(artifactId).toBe('work');
                    publishAccess = listener;
                    return () => { publishAccess = undefined; };
                },
                register(method, invoke) {
                    handlers.set(method, invoke);
                    return () => { handlers.delete(method); };
                },
            },
            postToFrame: dispatch,
        });
        const guestWindow = {
            addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
            removeEventListener: (_type: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
            __HAPPIER_UI_FRAME_BOOTSTRAP_V1__: { identity, frameOrigin: 'null', hostOrigin: 'https://host.test' },
            ReactNativeWebView: { postMessage: (raw: string) => {
                const envelope = PluginHostedWebBridgeEnvelopeV1Schema.parse(JSON.parse(raw));
                void handler(envelope).then(dispatch);
            } },
        };
        onTestFinished(() => { handler.dispose(); vi.unstubAllGlobals(); });
        if (entry === 'generated hosted document') {
            const realm = createContext({ ...guestWindow, TextEncoder, TextDecoder, AbortController, URL });
            runInContext(`globalThis.window = globalThis;
${HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT}`, realm);
            vi.stubGlobal('window', runInContext('window', realm));
        } else {
            vi.stubGlobal('window', guestWindow);
        }
        const context = await createPluginUiRenderContext();
        const transport: MountedRenderGuestTransport | undefined = Reflect.get(context, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY);
        expect(transport).toBeDefined();
        if (!transport) throw new Error('The hosted guest has no mounted render transport');
        const request: MountedRenderRequestV1 = { v: 1, requesterAccountId: 'requester', target: {
            ref: { serverId: 'home', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 2 },
            frameId: 'hero', frameRevision: 3, viewportId: 'phone', modeId: 'light',
        }, operation: { kind: 'styles', nodeIds: ['hero'], properties: ['color'] } };
        const result = { v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
            viewport: { width: 390, height: 844 }, engine: 'webkit', observation: { kind: 'styles', observation: {
                nodes: [{ nodeId: 'hero', bounds: { x: 0, y: 0, width: 390, height: 40 }, properties: { color: 'rgb(0, 0, 0)' } }],
                missingNodeIds: [], unsupportedProperties: [], unavailableFonts: [],
            } } } satisfies MountedRenderResponseV1;
        let received: MountedRenderRequestV1 | undefined;
        transport.subscribe(raw => {
            const message = HostedMountedRenderHostMessageV1Schema.parse(raw);
            if (message.kind !== 'capture') return;
            received = message.request;
            transport.send({ kind: 'result', requestId: message.requestId, response: result });
        });
        expect(handlers.size).toBe(0);
        transport.send({ kind: 'ready', targets: [request.target] });
        expect(handlers.size).toBe(0);
        expect(publishAccess).toBeDefined();
        publishAccess?.(true);
        const execute = handlers.get(mountedRenderMethodV1(request));
        expect(execute).toBeDefined();
        await expect(execute!(request, new AbortController().signal)).resolves.toEqual(result);
        expect(received).toEqual(request);
        publishAccess?.(false);
        expect(handlers.size).toBe(0);
        handler.dispose();
        expect(publishAccess).toBeUndefined();
        expect(context.signal.aborted).toBe(true);
        expect(handlers.size).toBe(0);
    });

    it('loads the generated guest with the current host theme, including named hues', async () => {
        const surface = createHostSurface({ themeProfileIndex: 0, locale: 'en' });
        const styles = new Map<string, string>();
        const listeners = new Set<(event: unknown) => void>();
        const requests: Promise<unknown>[] = [];
        let presented!: () => void;
        let failed!: (error: Error) => void;
        const presentation = new Promise<void>((resolve, reject) => { presented = resolve; failed = reject; });
        // The WebView/DOM and realm are genuine system boundaries. The generated
        // guest, strict readers, negotiation and host bridge all remain real.
        const realm = createContext({
            TextEncoder, TextDecoder, AbortController, URL,
            addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.add(listener),
            removeEventListener: (_type: string, listener: (event: unknown) => void) => listeners.delete(listener),
            document: {
                documentElement: {
                    style: { setProperty: (key: string, value: string) => {
                        styles.set(key, value);
                        if (key === 'color') presented();
                    } },
                    getBoundingClientRect: () => ({ height: 1 }),
                },
            },
            ReactNativeWebView: { postMessage: (raw: string) => {
                const envelope = JSON.parse(raw);
                if (envelope.kind === 'error') failed(new Error(envelope.payload.code));
                requests.push(handler(envelope).then(dispatch));
            } },
        });
        const dispatch = (message: unknown) => {
            const data: unknown = runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(message))})`, realm);
            for (const listener of listeners) listener({ data });
        };
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface: requestSurface,
            requestIdPrefix: 'generated-guest',
            identity,
            bootstrap: { frameOrigin: 'null' },
            canonicalHostApi: { identity, surface: surface as unknown as PluginUiJsonValueV1, methods: [...PLUGIN_UI_HOST_METHODS_V1] },
            postToFrame: dispatch,
        });
        runInContext(`globalThis.window = globalThis; globalThis.__HAPPIER_UI_FRAME_BOOTSTRAP_V1__ = ${JSON.stringify({
            identity, frameOrigin: 'null', hostOrigin: 'https://host.test',
        })};\n${HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT}`, realm);
        await presentation;
        expect(styles.get('--happier-plugin-color-blue')).toBe(surface.theme.colors.blue);
        expect(styles.get('--happier-plugin-color-purple')).toBe(surface.theme.colors.purple);
        await Promise.all(requests);
    });
    it('carries optional spinner preferences through the existing hosted context without changing motion policy', async () => {
        const initial = createHostSurface({ themeProfileIndex: 0, locale: 'en' });
        const spinner = { style: 'hWave', speed: 'slow', pause: 'long' };
        const hostSurface = { ...initial, reducedMotion: true, theme: { ...initial.theme, spinner } };
        const { client } = await connectClient({ surface: hostSurface });
        const observed = await client.context();
        expect(observed.theme.spinner).toEqual(spinner);
        expect(observed.reducedMotion).toBe(true);
        expect(observed.target).toEqual(initial.target);
    });
    it('delivers the exact target, the semantic theme and the plugin translation bundle', async () => {
        const hostSurface = createHostSurface({ themeProfileIndex: 0, locale: 'fr' });
        const { client } = await connectClient({ surface: hostSurface });

        const observed = await client.context();
        expect(observed.mount).toEqual(hostSurface.mount);
        expect(observed.target).toEqual({ kind: 'session', sessionId: 'session-1', agentId: 'codex' });
        expect(observed.accountEncryptionMode).toBe('e2ee');
        expect(observed.targetedContributions).toEqual(targetedContributions);
        expect(observed.theme).toEqual(hostSurface.theme);
        // Preferred locale wins per key; the English bundle still supplies the
        // keys the preferred locale does not translate.
        expect(observed.translations).toEqual({
            'preview.title': 'Aperçu',
            'preview.onlyEnglish': 'English only',
        });
    });

    it('changes the observed theme when the ACTIVE theme profile changes', async () => {
        const first = await connectClient({ surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }) });
        const second = await connectClient({ surface: createHostSurface({ themeProfileIndex: 1, locale: 'en' }) });

        const before = (await first.client.context()).theme;
        const after = (await second.client.context()).theme;
        expect(after).not.toEqual(before);
        expect(Object.keys(after.colors).some((key) => (
            after.colors[key as keyof typeof after.colors] !== before.colors[key as keyof typeof before.colors]
        ))).toBe(true);
    });

    it('rejects a target that is not exact instead of degrading it', async () => {
        // A session arm with no session id is a malformed host payload. The
        // client must refuse it rather than hand the author an identity-less
        // target — which is exactly what the retired optional `session?` bag
        // allowed. The client reads its surface from the canonical context
        // read, so that read is where the malformed target is refused.
        const inexact = {
            ...createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
            target: { kind: 'session' },
        } as unknown as SurfaceContext;
        const { client } = await connectClient({ surface: inexact });
        await expect(client.context()).rejects.toMatchObject({
            code: 'invalid_payload',
        });
    });

    it('serves notify and confirm over the bridge and returns the user answer', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handleRequest = vi.fn(async (request: PluginUiHostApiRequestEnvelopeV1) => {
            requests.push(request);
            return request.method === 'confirm' ? { confirmed: true } : null;
        });
        const { client } = await connectClient({
            surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
            handleRequest,
        });

        expect(client.version().methods).toEqual(expect.arrayContaining(['notify', 'confirm']));
        await expect(client.notify('Saved', { severity: 'warning' })).resolves.toBeUndefined();
        await expect(client.confirm('Delete it?', { title: 'Confirm' })).resolves.toBe(true);
        expect(requests.map((request) => request.method)).toEqual(['notify', 'confirm']);
        expect(requests[0]?.payload).toEqual({ message: 'Saved', severity: 'warning' });
        expect(requests[1]?.payload).toEqual({ message: 'Delete it?', title: 'Confirm' });
    });
});

/**
 * §7 layer 3 for the host->frame direction (EU-8). The bridge had no unsolicited
 * push path at all, so a mounted hosted-web surface could not observe a locale,
 * theme, direction or accessibility change, and host-side retirement never
 * reached it. Every assertion below runs the REAL bridge handler against the
 * REAL public client — neither end hand-builds the other's envelope.
 */
describe('hosted-web host->frame push channel (§3.12, EU-8)', () => {
    it('delivers a host context update to a watchContext subscriber', async () => {
        const before = createHostSurface({ themeProfileIndex: 0, locale: 'en' });
        const after = createHostSurface({
            themeProfileIndex: 1,
            locale: 'fr',
            accountEncryptionMode: 'plain',
        });
        const { client, handler, pushed } = await connectClient({ surface: before, withPushChannel: true });

        expect(client.version().methods).toContain('watchContext');
        const observed: SurfaceContext[] = [];
        const subscription = await client.watchContext((context) => { observed.push(context); });

        handler.pushSurfaceContext(after as unknown as PluginUiJsonValueV1);
        await vi.waitFor(() => expect(observed).toHaveLength(1));
        expect(observed[0]?.theme).toEqual(after.theme);
        expect(observed[0]?.accountEncryptionMode).toBe('plain');
        expect(observed[0]?.translations['preview.title']).toBe('Aperçu');
        // The push rides the canonical wire inside a `hostToFrame` envelope; a
        // second host->frame language would show up here.
        expect(pushed[0]).toMatchObject({
            direction: 'hostToFrame',
            kind: 'hostApi',
            payload: { wireVersion: 1, kind: 'subscription', identity },
        });

        // Wrong-implementation control: an identical snapshot is not a change,
        // and a retired subscription observes nothing more.
        handler.pushSurfaceContext(after as unknown as PluginUiJsonValueV1);
        subscription.dispose();
        handler.pushSurfaceContext(before as unknown as PluginUiJsonValueV1);
        await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(0));
        expect(observed).toHaveLength(1);
        // Disposing the final watch listener stops only that listener. A later
        // direct read must still consult the host's one current snapshot rather
        // than being frozen at the subscriber's last delivered value.
        await expect(client.context()).resolves.toEqual(before);
    });

    it('refuses to advertise watchContext when the transport has no push channel', async () => {
        // The wrong implementation advertises a subscription it cannot deliver:
        // the author would establish it and observe nothing forever.
        const { client } = await connectClient({
            surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
        });
        expect(client.version().methods).not.toContain('watchContext');
        await expect(client.watchContext(() => undefined)).rejects.toMatchObject({
            code: 'unsupported_method',
        });
    });

    it('retires the surface at the guest when the host disposes it', async () => {
        const { client, handler } = await connectClient({
            surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
            withPushChannel: true,
            // A request the host never settles: without a push the guest would
            // wait out its whole timeout on a surface that is already gone.
            handleRequest: () => new Promise<PluginUiJsonValueV1>(() => undefined),
        });
        const observed: SurfaceContext[] = [];
        await client.watchContext((context) => { observed.push(context); });
        const inFlight = client.confirm('Still there?');
        // Do not leave the rejection unobserved while the assertions below run.
        const settled = inFlight.then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error }),
        );
        await expect(client.context()).resolves.toBeDefined();

        handler.dispose();

        // The guest learns immediately rather than discovering retirement on its
        // next request: the in-flight call settles with the host's own reason,
        // the surface becomes inert, and a later host push reaches nobody.
        await expect(settled).resolves.toMatchObject({
            ok: false,
            error: { code: 'host_api_handler_disposed' },
        });
        await expect(client.context()).rejects.toMatchObject({ code: 'ui_host_unavailable' });
        handler.pushSurfaceContext(
            createHostSurface({ themeProfileIndex: 1, locale: 'fr' }) as unknown as PluginUiJsonValueV1,
        );
        expect(observed).toHaveLength(0);
    });

    it('serves a live resource subscription over the bridge and pushes its invalidation (EU-4b)', async () => {
        // Composed: the PUBLIC SDK client establishes `watchResource` through
        // the real bridge, the mount's own handler admits it, and the mount's
        // invalidation sink reaches the guest listener over the host->frame push
        // channel. Nothing here re-implements a subscription registry.
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        // The return type is annotated rather than inferred: TypeScript would
        // otherwise widen the two branches into a union carrying `retired?:
        // undefined`, which no JSON value can hold.
        const handleRequest = vi.fn(async (
            request: PluginUiHostApiRequestEnvelopeV1,
        ): Promise<PluginUiJsonValueV1> => {
            requests.push(request);
            return request.method === 'watchResource'
                ? {
                    subscriptionId: (request.payload as { subscriptionId: string }).subscriptionId,
                    digest: `sha256:${'a'.repeat(64)}`,
                }
                : { retired: true };
        });
        const { client, handler, sent } = await connectClient({
            surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
            handleRequest,
            withPushChannel: true,
            methods: [...PLUGIN_UI_HOST_METHODS_V1],
        });

        const observed: PluginUiResourceSubscriptionEventV1[] = [];
        const subscription = await client.watchResource(
            'live-status',
            (event) => { observed.push(event as PluginUiResourceSubscriptionEventV1); },
        );
        const establishment = requests.find((request) => request.method === 'watchResource');
        expect(establishment?.payload).toMatchObject({
            resource: 'live-status',
            subscriptionId: expect.any(String),
        });

        const subscriptionId = (establishment?.payload as { subscriptionId: string }).subscriptionId;
        expect(subscription).toMatchObject({ admittedDigest: `sha256:${'a'.repeat(64)}` });
        expect(handler.publishResourceSubscriptionEvent({
            version: 1,
            subscriptionId,
            kind: 'invalidated',
            digest: `sha256:${'b'.repeat(64)}`,
        })).toBe(true);
        await vi.waitFor(() => { expect(observed).toHaveLength(1); });
        expect(observed[0]).toMatchObject({ kind: 'invalidated', digest: `sha256:${'b'.repeat(64)}` });

        // Negative control: an event naming a subscription this transport never
        // admitted is not pushed at all.
        expect(handler.publishResourceSubscriptionEvent({
            version: 1,
            subscriptionId: 'never-established',
            kind: 'invalidated',
            digest: `sha256:${'c'.repeat(64)}`,
        })).toBe(false);

        subscription.dispose();
        expect(sent).toContainEqual(expect.objectContaining({
            kind: 'disposeHostResource',
            subscriptionId,
        }));
        await vi.waitFor(() => {
            expect(requests.some((request) => request.method === 'disposeHostResource')).toBe(true);
        });
    });

    it('refuses a live resource subscription on a mount that did not install it', async () => {
        const { client } = await connectClient({
            surface: createHostSurface({ themeProfileIndex: 0, locale: 'en' }),
            handleRequest: async () => null,
            withPushChannel: true,
            // This transport can push, but the mounted controller did not
            // install the Resource handler. Keep the factual method set
            // separate from transport capability so the real negotiation
            // owner—not this harness—refuses the request.
            methods: PLUGIN_UI_HOST_METHODS_V1.filter((method) => method !== 'watchResource'),
        });
        await expect(client.watchResource('live-status', () => undefined))
            .rejects.toMatchObject({ code: 'unsupported_method' });
    });

    it('boots a callerPresentation guest in 1 round-trip with theme applied before first heightChanged (zero FOUC)', async () => {
        const surface = createHostSurface({ themeProfileIndex: 0, locale: 'en' });
        const styles = new Map<string, string>();
        const listeners = new Set<(event: unknown) => void>();
        const sentEnvelopes: Array<{ kind: string; payload?: unknown }> = [];
        let themeAppliedAtFirstHeight: boolean | null = null;
        let presented!: () => void;
        let failed!: (error: Error) => void;
        const presentation = new Promise<void>((resolve, reject) => { presented = resolve; failed = reject; });
        const realm = createContext({
            TextEncoder, TextDecoder, AbortController, URL,
            addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.add(listener),
            removeEventListener: (_type: string, listener: (event: unknown) => void) => listeners.delete(listener),
            document: {
                documentElement: {
                    style: { setProperty: (key: string, value: string) => {
                        styles.set(key, value);
                        if (key === 'color') presented();
                    } },
                    // Simulate font/theme changing intrinsic height once theme vars are applied.
                    getBoundingClientRect: () => ({ height: styles.has('--happier-plugin-color-text') ? 140 : 100 }),
                },
            },
            ReactNativeWebView: { postMessage: (raw: string) => {
                const envelope = JSON.parse(raw);
                sentEnvelopes.push(envelope);
                if (envelope.kind === 'heightChanged' && themeAppliedAtFirstHeight === null) {
                    themeAppliedAtFirstHeight = styles.get('--happier-plugin-color-text') === surface.theme.colors.text
                        && styles.get('color') === surface.theme.colors.text;
                }
                if (envelope.kind === 'error') failed(new Error(envelope.payload.code));
                void handler(envelope).then(dispatch);
            } },
        });
        const dispatch = (message: unknown) => {
            const data: unknown = runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(message))})`, realm);
            for (const listener of listeners) listener({ data });
        };
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface: requestSurface,
            requestIdPrefix: 'generated-guest-1rtt',
            identity,
            // A guest measures itself only for a host that sizes by its content.
            onHeightChanged: () => {},
            bootstrap: { frameOrigin: 'null' },
            canonicalHostApi: { identity, surface: surface as unknown as PluginUiJsonValueV1, methods: [...PLUGIN_UI_HOST_METHODS_V1] },
            postToFrame: dispatch,
        });
        runInContext(`globalThis.window = globalThis; globalThis.__HAPPIER_UI_FRAME_BOOTSTRAP_V1__ = ${JSON.stringify({
            identity, frameOrigin: 'null', hostOrigin: 'https://host.test',
        })};\n${HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT}`, realm);
        await presentation;
        await vi.waitFor(() => {
            expect(sentEnvelopes.some((e) => e.kind === 'hostApi' && (e.payload as { method?: string })?.method === 'watchContext')).toBe(true);
            expect(sentEnvelopes.map((e) => e.kind)).toContain('heightChanged');
        });
        const hostApiEnvelopes = sentEnvelopes
            .filter((e) => e.kind === 'hostApi')
            .map((e) => e.payload as { kind?: string; method?: string });
        expect(themeAppliedAtFirstHeight).toBe(true);
        expect(sentEnvelopes.filter((e) => e.kind === 'heightChanged')).toHaveLength(1);
        expect(hostApiEnvelopes.filter((w) => w.kind === 'negotiate')).toHaveLength(0);
        expect(hostApiEnvelopes.filter((w) => w.kind === 'request' && w.method === 'context')).toHaveLength(0);
        expect(hostApiEnvelopes.filter((w) => w.kind === 'subscribe' && w.method === 'watchContext')).toHaveLength(1);

        // Live theme updates continue to flow through watchContext.
        const updatedSurface = createHostSurface({ themeProfileIndex: 1, locale: 'en' });
        handler.pushSurfaceContext(updatedSurface as unknown as PluginUiJsonValueV1, { active: true });
        await vi.waitFor(() => {
            expect(styles.get('--happier-plugin-color-text')).toBe(updatedSurface.theme.colors.text);
        });
    });
});
