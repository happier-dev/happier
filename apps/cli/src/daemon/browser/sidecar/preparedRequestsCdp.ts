import type { BrowserSidecarCdpCommandScope, BrowserSidecarCdpEventSubscriber } from './controlAdapter';
import { BROWSER_REQUEST_RULES_UNSUPPORTED, type PreparedBrowserRequests } from './preparedRequests';

type Command = BrowserSidecarCdpCommandScope & { method: string; params?: Record<string, unknown>; sessionId?: string; targetId?: string };

const childTargets = { autoAttach: true, flatten: true, waitForDebuggerOnStart: true,
    filter: ['page', 'iframe', 'worker', 'service_worker', 'shared_worker'].map(type => ({ type })) };

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export async function attachPreparedBrowserRequests(input: {
    policy: PreparedBrowserRequests;
    scope: BrowserSidecarCdpCommandScope;
    send: (command: Command) => Promise<unknown>;
    closed: Promise<unknown>;
    subscribe: (listener: BrowserSidecarCdpEventSubscriber) => () => void;
}) {
    const targets = new Map<string, { sessionId: string; ready: Promise<string> }>();
    const subscriptions = new Set<(targetId: string) => void>();
    const unsupported = () => Object.assign(new Error(BROWSER_REQUEST_RULES_UNSUPPORTED), { code: BROWSER_REQUEST_RULES_UNSUPPORTED });

    const unsubscribe = input.subscribe(event => {
        if (event.method === 'Target.attachedToTarget') {
            const info = record(event.params?.targetInfo);
            const targetId = info?.targetId;
            const sessionId = event.params?.sessionId;
            if (typeof targetId !== 'string' || typeof sessionId !== 'string') return;
            if (targets.has(targetId)) {
                // A related worker can also appear in the browser-level target list.
                void input.send({ method: 'Target.detachFromTarget', params: { sessionId }, sessionId: event.sessionId }).catch(() => {});
                return;
            }
            const target = { targetId, sessionId };
            const initialize = async () => {
                await input.send({ ...target, method: 'Target.setAutoAttach', params: childTargets });
                // Dedicated-worker requests use the parent page's Fetch agent in managed Chromium.
                if (info?.type !== 'worker') await input.send({ ...target, method: 'Fetch.enable' });
                await input.send({ ...target, method: 'Runtime.runIfWaitingForDebugger' });
                return sessionId;
            };
            const ready = initialize();
            targets.set(targetId, { sessionId, ready });
            void ready.catch((error: unknown) => {
                // Transport lifecycle ends preparation when a child closes or the Browser is disposed.
                const code = error instanceof Error && 'code' in error ? error.code : undefined;
                if (code === 'cdp_page_detached' || code === 'cdp_transport_disposed') return;
                const subject = info?.type === 'iframe' ? 'frame' : info?.type === 'page' ? 'page' : 'worker';
                input.policy.recordSetupFailure(`Browser request rules could not be installed on a new ${subject}.`);
            });
            for (const listener of subscriptions) listener(targetId);
            return;
        }
        if (event.method === 'Target.detachedFromTarget' && typeof event.params?.targetId === 'string') {
            const targetId = event.params.targetId;
            if (targets.get(targetId)?.sessionId === event.params.sessionId) targets.delete(targetId);
            return;
        }
        if (event.method !== 'Fetch.requestPaused') return;
        const requestId = event.params?.requestId;
        const request = record(event.params?.request);
        if (typeof requestId !== 'string' || typeof request?.url !== 'string' || typeof request.method !== 'string') return;
        const decision = input.policy.answerRequest({ address: request.url, method: request.method, headers: record(request.headers) });
        const command = decision.kind === 'answer'
            ? { method: 'Fetch.fulfillRequest', params: {
                requestId, responseCode: decision.answer.status,
                responseHeaders: Object.entries(decision.answer.headers)
                    .filter(([name]) => !/^(?:content-length|content-encoding|transfer-encoding|connection)$/i.test(name))
                    .map(([name, value]) => ({ name, value })),
                body: decision.answer.body?.encoding === 'base64' ? decision.answer.body.data
                    : Buffer.from(decision.answer.body?.data ?? '', 'utf8').toString('base64'),
            } }
            : decision.kind === 'block'
                ? { method: 'Fetch.failRequest', params: { requestId, errorReason: 'BlockedByClient' } }
                : { method: 'Fetch.continueRequest', params: { requestId } };
        void input.send({ ...command, sessionId: event.sessionId }).catch(() => {
            if (decision.kind !== 'answer') return;
            void input.send({ method: 'Fetch.failRequest',
                params: { requestId, errorReason: 'Failed' }, sessionId: event.sessionId }).catch(() => {});
        });
    });
    try {
        await input.send({ ...input.scope, method: 'Target.setAutoAttach', params: childTargets });
        await Promise.all([...targets.values()].map(target => target.ready));
    } catch {
        unsubscribe();
        throw unsupported();
    }
    void input.closed.then(unsubscribe, unsubscribe);
    return {
        async attachedPage(targetId: string, scope: BrowserSidecarCdpCommandScope) {
            scope.signal?.throwIfAborted();
            const known = targets.get(targetId);
            if (known) return { targetId, sessionId: await known.ready };
            let stop = () => {};
            try {
                const sessionId = await Promise.race([
                    new Promise<string>((resolve, reject) => {
                        const abort = () => reject(scope.signal?.reason);
                        const receive = (id: string) => { if (id === targetId) targets.get(id)?.ready.then(resolve, reject); };
                        subscriptions.add(receive);
                        scope.signal?.addEventListener('abort', abort, { once: true });
                        stop = () => {
                            subscriptions.delete(receive);
                            scope.signal?.removeEventListener('abort', abort);
                        };
                    }),
                    input.closed.then(() => { throw unsupported(); }),
                ]);
                return { targetId, sessionId };
            } finally {
                stop();
            }
        },
    };
}
