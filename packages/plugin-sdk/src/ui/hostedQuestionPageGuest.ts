import { PLUGIN_UI_HOST_API_WIRE_VERSION_V1 } from '@happier-dev/protocol/plugins/ui/hostApiVersions';
import type { PluginUiProposeAnswerRequestV1 } from '@happier-dev/protocol/plugins/ui/hostApiRequests';
import type { PluginUiHostApiWireEnvelopeV1 } from '@happier-dev/protocol/plugins/ui/hostApiWire';
import type { PluginUiLaunchInputV1 } from '@happier-dev/protocol/plugins/ui/semanticCommands';

import type { PluginUiHostApiClientBootstrap } from './clientBootstrap.js';
import { PluginUiHostApiClientError } from './clientError.js';

type HostedQuestionPageGuest = Readonly<{
    launchInput: PluginUiLaunchInputV1 | undefined;
    proposeAnswer(proposal: PluginUiProposeAnswerRequestV1): Promise<void>;
}>;

/** Installs the plain HTML API after the verified host bootstrap admits this page. */
export function installHostedQuestionPageGuest(
    realm: object,
    bootstrap: PluginUiHostApiClientBootstrap,
    signal: AbortSignal,
): void {
    const pending = new Map<string, Readonly<{ resolve(): void; reject(error: unknown): void }>>();
    const subscription = bootstrap.transport.subscribe(raw => {
        // The document transport has already parsed and matched the response identity.
        const reply = raw as PluginUiHostApiWireEnvelopeV1;
        if ((reply.kind !== 'result' && reply.kind !== 'error') || reply.method !== 'proposeAnswer') return;
        const request = pending.get(reply.requestId);
        if (!request) return;
        pending.delete(reply.requestId);
        if (reply.kind === 'error') request.reject(new PluginUiHostApiClientError(reply.error.code, reply.error.message, reply.error.retryable, { diagnostics: reply.error.diagnostics }));
        else request.resolve();
    });
    const disconnected = () => new PluginUiHostApiClientError('ui_host_bridge_disconnected');
    signal.addEventListener('abort', () => {
        subscription.dispose();
        for (const request of pending.values()) request.reject(disconnected());
        pending.clear();
    }, { once: true });
    let sequence = 0;
    const guest: HostedQuestionPageGuest = Object.freeze({
        launchInput: bootstrap.launchInput,
        async proposeAnswer(payload: PluginUiProposeAnswerRequestV1) {
            if (signal.aborted) throw disconnected();
            const requestId = `question-page:proposal:${++sequence}`;
            await new Promise<void>((resolve, reject) => {
                pending.set(requestId, { resolve, reject });
                try {
                    bootstrap.transport.send({
                        wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                        kind: 'request',
                        identity: bootstrap.identity,
                        requestId,
                        method: 'proposeAnswer',
                        payload,
                    });
                } catch (error) {
                    pending.delete(requestId);
                    reject(error);
                }
            });
        },
    });
    if (Reflect.defineProperty(realm, 'happier', { value: guest })) {
        const dispatch: unknown = Reflect.get(realm, 'dispatchEvent');
        if (typeof dispatch === 'function') Reflect.apply(dispatch, realm, [new Event('happier-ready')]);
    }
}
