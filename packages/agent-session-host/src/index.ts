import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';

export { composeNativeAgentSessionRuntimeContext, resolveNativeCloudSessionSource } from './nativeSessionContext.js';
export { HOST_SESSION_STATE_METADATA_CAPABILITIES, mergeHostSessionStateCapabilities } from './sessionStateMetadataCapabilities.js';
export {
    writeSessionStateFieldWithMetadataPort,
    writeSessionStateFieldWithMetadataPortBestEffort,
} from './writeSessionStateFieldWithMetadataPort.js';

export function openNativeAgentSessionUntilAbort(
    open: () => AgentSessionRuntime | Promise<AgentSessionRuntime>,
    signal: AbortSignal,
): Promise<AgentSessionRuntime> {
    if (signal.aborted) {
        return Promise.reject(
            signal.reason instanceof Error
                ? signal.reason
                : new Error('Native Agent session open was aborted'),
        );
    }
    const opening = Promise.resolve().then(open);
    return new Promise<AgentSessionRuntime>((resolve, reject) => {
        let settled = false;
        const removeAbortListener = () => signal.removeEventListener('abort', onAbort);
        const onAbort = () => {
            if (settled) return;
            settled = true;
            removeAbortListener();
            reject(
                signal.reason instanceof Error
                    ? signal.reason
                    : new Error('Native Agent session open was aborted'),
            );
            void opening.then(
                async (lateSession) => await lateSession.dispose('runtime_recovery'),
                () => undefined,
            ).catch(() => undefined);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        opening.then(
            (session) => {
                if (settled) return;
                settled = true;
                removeAbortListener();
                resolve(session);
            },
            (error: unknown) => {
                if (settled) return;
                settled = true;
                removeAbortListener();
                reject(error);
            },
        );
        if (signal.aborted) onAbort();
    });
}
