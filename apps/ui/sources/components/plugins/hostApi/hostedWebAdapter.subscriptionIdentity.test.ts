import { describe, expect, it, vi } from 'vitest';
import { createCallerHostedHtmlHostApiBridgeHandler } from './hostedWebAdapter';
import { createSessionCallerHostedHtmlRequestController } from '@/components/ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { formatQualifiedPluginResourcePolicyId, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

/**
 * The wire envelope owns a Resource subscription's identity. The real bridge,
 * caller request controller and local watch owner run here; only the daemon
 * Resource RPC is a boundary.
 */
describe('hosted web bridge subscription identity', () => {
it('keeps the wire subscription identity authoritative over guest payload and closes its real watch', async () => {
    const identity = { instanceId: 'review-frame', mountNonce: 'review-nonce' };
    const digest = `sha256:${'a'.repeat(64)}` as const;
    const resource = { pluginId: 'acme.preview', localId: 'status' };
    // Account Settings evidence is supplied at the controller's boundary; its real foreign-HTML policy still runs.
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {}, callerSurfacePolicies: {
        foreign_session_html: { [formatQualifiedPluginResourcePolicyId(resource)]: 'allowed' },
    } });
    const close = vi.fn(async () => undefined);
    const open = vi.fn(async () => ({
        supported: true as const,
        result: { ok: true as const, subscriptionId: 'wire-owned', digest },
    }));
    const controller = createSessionCallerHostedHtmlRequestController({
        sessionId: 'session-review', serverId: 'home-review', serverIdentityId: 'home-review', accountId: 'account-review',
        executeHostAction: async () => ({ ok: true, result: null }),
        readActionsSettings: async () => settings,
        isAccountCurrent: () => true, isSessionCurrent: () => true,
        pluginTarget: {
            machineId: 'machine-review', serverId: 'home-review', isCurrent: () => true,
            projection: {
                ...EMPTY_PLUGIN_UI_PROJECTION,
                generation: 1,
                installedPackagesById: {
                    'acme.preview': { id: 'acme.preview', displayName: 'Preview', enabled: true,
                        source: { kind: 'localPath', locator: 'acme.preview' }, occurrenceId: 'occurrence-review' },
                },
                resourcesById: {
                    'acme.preview/status': { id: 'status', pluginId: 'acme.preview', resourceKind: 'config',
                        scope: 'global', path: 'status.json', digest, contentType: 'application/json' },
                },
            },
        },
        publishResourceEvent: () => undefined, notify: () => undefined,
        // Genuine daemon Resource RPC boundary: the bridge and both local watch owners stay real.
        watchResource: {
            open, close,
            next: async (_machineId, input) => await new Promise((resolve) => {
                input.signal?.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
            }),
        },
    });
    const bridge = createCallerHostedHtmlHostApiBridgeHandler({
        callerAuthority: { kind: 'callerHostedHtml', sessionId: 'session-review', recordRevision: 'revision-review' },
        requestIdPrefix: 'review', identity,
        handleRequest: controller.handleRequest,
        canonicalHostApi: { identity, surface: {}, methods: ['watchResource'], activity: { active: true } },
        readInstalledMethods: () => ['watchResource'], postToFrame: () => undefined,
        isCurrent: () => true,
    });
    let sequence = 0;
    const send = async (kind: string, payload: unknown) => await bridge({
        version: 1, direction: 'frameToHost', identity, sequence: ++sequence, kind, payload,
    } as Parameters<typeof bridge>[0]);
    const dispatch = async (payload: unknown) => await send('hostApi', payload);
    try {
        // The canonical lifecycle: the frame reports ready before it negotiates.
        await send('ready', { ready: true });
        const negotiated = await dispatch({ wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        const subscribed = await dispatch({ wireVersion: 1, kind: 'subscribe', identity, requestId: 'watch-request',
            subscriptionId: 'wire-owned', method: 'watchResource',
            payload: { subscriptionId: 'payload-override', resource } });
        const disposed = await dispatch({ wireVersion: 1, kind: 'disposeHostResource', identity,
            requestId: 'dispose-request', subscriptionId: 'wire-owned' });
        expect(negotiated).toMatchObject({ kind: 'result' });
        // The admitted subscription is the one the envelope named, not the payload's.
        expect(subscribed).toMatchObject({ kind: 'result', payload: { result: { subscriptionId: 'wire-owned' } } });
        expect(disposed).toMatchObject({ kind: 'ack' });
        expect(open).toHaveBeenCalled();
        expect(close).toHaveBeenCalled();
    } finally {
        bridge.dispose();
        controller.dispose();
    }
});

it('answers a method this page was admitted for and refuses one it was not', async () => {
    const identity = { instanceId: 'work-frame', mountNonce: 'work-nonce' };
    const bridge = createCallerHostedHtmlHostApiBridgeHandler({
        callerAuthority: { kind: 'callerHostedHtml', sessionId: 'session-work', recordRevision: 'revision-work' },
        requestIdPrefix: 'work', identity,
        handleRequest: async request => ({ opened: (request.payload as { key: string }).key }),
        // A page that follows the Session's Work may open its rows; the fixed caller list doesn't name that.
        canonicalHostApi: { identity, surface: {}, methods: ['readResource', 'openResource'], activity: { active: true } },
        readInstalledMethods: () => ['readResource', 'openResource', 'openSurface'], postToFrame: () => undefined,
        isCurrent: () => true,
    });
    let sequence = 0;
    const send = async (kind: string, payload: unknown) => await bridge({
        version: 1, direction: 'frameToHost', identity, sequence: ++sequence, kind, payload,
    } as Parameters<typeof bridge>[0]);
    try {
        await send('ready', { ready: true });
        await send('hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        const request = async (method: string) => await send('hostApi', { wireVersion: 1, kind: 'request', identity,
            requestId: method, method, payload: { kind: 'sessionWorkRow', key: 'row-1' } });
        expect(await request('openResource')).toMatchObject({ payload: { kind: 'result', result: { opened: 'row-1' } } });
        expect(await request('openSurface')).toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
    } finally {
        bridge.dispose();
    }
});
});
