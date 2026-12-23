import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiHostApiClient } from '@happier-dev/plugin-sdk/ui/client';
import type { PluginHostedWebBridgeHostMessageEnvelopeV1, PluginUiHostMethodV1,
    PluginUiJsonValueV1, PluginUiSurfaceContextV1, PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui';

import { createPluginHostedWebHostApiBridgeHandler, type PluginHostedWebHostApiRequestHandler } from '@/components/plugins/hostApi/hostedWebAdapter';

/** Supplies the frame transport while the production guest and host own the wire. */
export async function connectHostedWebActionClient(input: Readonly<{
    requestSurface: PluginUiSurfaceContextV1;
    surface: SurfaceContext;
    identity: PluginUiHostApiWireIdentityV1;
    methods: readonly PluginUiHostMethodV1[];
    handleRequest?: PluginHostedWebHostApiRequestHandler;
    withPushChannel?: boolean;
    observeReply?: (payload: PluginUiJsonValueV1) => void;
}>) {
    const { requestSurface, identity, handleRequest, methods } = input;
    const pushed: PluginHostedWebBridgeHostMessageEnvelopeV1[] = [];
    const sent: unknown[] = [];
    let sequence = 0;
    let deliver: ((message: unknown) => void) | undefined;
    const handler = createPluginHostedWebHostApiBridgeHandler({
        surface: requestSurface,
        requestIdPrefix: 'hosted-web',
        identity,
        ...(handleRequest ? { handleRequest } : {}),
        canonicalHostApi: { identity, surface: input.surface as unknown as PluginUiJsonValueV1, methods: [...methods] },
        ...(input.withPushChannel ? { postToFrame(envelope: PluginHostedWebBridgeHostMessageEnvelopeV1) {
            pushed.push(envelope);
            deliver?.(envelope.payload);
        } } : {}),
    });
    await handler({ version: 1, identity, sequence: ++sequence, kind: 'ready', payload: { ready: true } });
    pushed.length = 0;
    const bootstrapKey = '__HAPPIER_PLUGIN_UI_HOST_API_CLIENT_V1__';
    const previousBootstrap = Reflect.get(globalThis, bootstrapKey);
    Reflect.set(globalThis, bootstrapKey, {
        identity,
        transport: {
            send(message: unknown) {
                sent.push(message);
                void handler({ version: 1, identity, sequence: ++sequence, kind: 'hostApi', payload: message as PluginUiJsonValueV1 })
                    .then(response => {
                        if (response.kind !== 'result') return;
                        input.observeReply?.(response.payload);
                        deliver?.(response.payload);
                    });
            },
            subscribe(listener: (message: unknown) => void) {
                deliver = listener;
                return { dispose: () => { deliver = undefined; } };
            },
        },
    });
    try { return { client: await createPluginUiHostApiClient(), handler, pushed, sent }; }
    finally {
        if (previousBootstrap === undefined) Reflect.deleteProperty(globalThis, bootstrapKey);
        else Reflect.set(globalThis, bootstrapKey, previousBootstrap);
    }
}
