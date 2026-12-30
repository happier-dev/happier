import { AppState, Platform } from 'react-native';
import type { PluginUiHeldAction } from '@happier-dev/plugin-sdk/ui';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { subscribeWebLifecycleFlush } from '@/hooks/session/useWebLifecycleFlush';
import { isRuntimeActive, subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

export async function holdPluginSurfaceAction(input: Readonly<{
    requestId: string;
    pluginId: string;
    onHeld: (held: PluginUiHeldAction) => void;
    departureSignals: readonly AbortSignal[];
    accountSignal: AbortSignal;
    accountIsCurrent: () => boolean;
}>): Promise<'sent' | 'dropped'> {
    let settle!: (decision: 'sent' | 'dropped') => void;
    const decision = new Promise<'sent' | 'dropped'>(resolve => { settle = resolve; });
    let pending = true;
    const finish = (send: boolean) => {
        if (!pending) return;
        pending = false;
        settle(send && !input.accountSignal.aborted && input.accountIsCurrent() ? 'sent' : 'dropped');
    };
    const send = () => finish(true);
    const drop = () => finish(false);
    const web = Platform.OS === 'web';
    const stop = web
        ? subscribeWebLifecycleFlush(reason => { if (reason !== 'windowBlur') send(); })
        : subscribeAppStateChange(state => { if (state === 'background') send(); });
    input.accountSignal.addEventListener('abort', drop, { once: true });
    for (const signal of input.departureSignals) signal.addEventListener('abort', send, { once: true });
    const result = decision.finally(() => {
        stop();
        input.accountSignal.removeEventListener('abort', drop);
        for (const signal of input.departureSignals) signal.removeEventListener('abort', send);
    });
    try {
        input.onHeld({
            send, drop, decision,
            async presentActionFailure(failure) {
                const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
                return presentActionExecutionFailure(failure, undefined, { pluginId: input.pluginId });
            },
            notify(message) {
                if (input.accountIsCurrent()) publishPresentationNotice({
                    key: `plugin-held-action:${input.requestId}`, message, severity: 'error',
                });
            },
        });
    } catch (error) {
        drop();
        throw error;
    }
    if (input.accountSignal.aborted || !input.accountIsCurrent()) drop();
    else if ((web ? !isRuntimeActive() : AppState.currentState === 'background')
        || input.departureSignals.some(signal => signal.aborted)) send();
    return result;
}
