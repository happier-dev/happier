import type {
    HostTerminalSwitchHandlerService,
    HostTerminalSwitchRequest,
    HostTerminalSwitchResult,
    HostTerminalSwitchTarget,
} from './contract';

type RpcSwitchRegistrar = Readonly<{
    registerHandler(
        method: 'switch',
        handler: (request: unknown) => Promise<HostTerminalSwitchResult>,
    ): void;
}>;

function readSwitchTarget(record: Readonly<Record<string, unknown>>): HostTerminalSwitchTarget {
    const to = typeof record.to === 'string' ? record.to.trim() : '';
    if (to === 'local') {
        return 'local';
    }
    if (to === 'remote') {
        return 'remote';
    }
    return 'unknown';
}

function sanitizeSwitchRequest(request: Readonly<Record<string, unknown>>): HostTerminalSwitchRequest {
    return Object.freeze({
        target: readSwitchTarget(request),
    });
}

export function createTerminalRuntimeSwitchHandlerService(params: Readonly<{
    registerHandler: RpcSwitchRegistrar['registerHandler'];
    /** The terminal can be handed over from here on. */
    onRegistered?: () => void;
}>): HostTerminalSwitchHandlerService {
    let active = false;

    return Object.freeze({
        register(handler) {
            if (active) {
                throw new Error('Terminal runtime switch handler is already registered');
            }
            active = true;
            params.registerHandler('switch', async (request) => {
                if (!active) {
                    return false;
                }
                const record = request && typeof request === 'object' && !Array.isArray(request)
                    ? request as Record<string, unknown>
                    : {};
                const result = await handler(sanitizeSwitchRequest(record));
                // Released Switch clients expect a boolean.
                return typeof result === 'boolean' || record.includeRefusal === true ? result : false;
            });
            params.onRegistered?.();
            return {
                unsubscribe() {
                    active = false;
                },
            };
        },
    });
}
