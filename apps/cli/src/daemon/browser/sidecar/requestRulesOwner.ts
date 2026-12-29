import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { parseActionExecuteFailure, projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecuteFailure, BrowserRequestRulesV1, BrowserUnansweredRequestV1 } from '@happier-dev/protocol';
import { createPreparedBrowserRequests, materializeBrowserRequestRules, type PreparedBrowserRequests } from './preparedRequests';

export type BrowserRequestRulesOwner = ReturnType<typeof createBrowserRequestRulesOwner>;

export function createBrowserRequestRulesOwner(input: {
    isOpen: (browserSessionId: string) => boolean;
    stop: (browserSessionId: string) => Promise<void>;
}) {
    const policies = new Map<string, PreparedBrowserRequests>();
    const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    return {
        async set(browserSessionId: string, rules: BrowserRequestRulesV1 | null, options: {
            readRecording: (path: string) => Promise<Uint8Array>;
            retainForRun?: (finish: () => Promise<(BrowserUnansweredRequestV1 & { serviceName: string }) | undefined>) => void;
            signal?: AbortSignal;
        }) {
            if (input.isOpen(browserSessionId)) return fail('browser_request_rules_browser_open');
            if (!rules) {
                policies.delete(browserSessionId);
                return { ok: true as const };
            }
            let materialized: BrowserRequestRulesV1;
            try {
                materialized = await materializeBrowserRequestRules(rules, options.readRecording);
            } catch (error) {
                options.signal?.throwIfAborted();
                return parseActionExecuteFailure(error) ?? (isPluginError(error)
                    ? projectActionExecuteFailure({ ok: false, errorCode: error.code, error: error.message,
                        details: error.data.details, effectAttempted: error.data.effectAttempted, failureCause: error.data.failureCause })
                    : fail('browser_request_rules_recording_unavailable'));
            }
            options.signal?.throwIfAborted();
            if (input.isOpen(browserSessionId)) return fail('browser_request_rules_browser_open');
            const policy = createPreparedBrowserRequests(materialized);
            policies.set(browserSessionId, policy);
            options.retainForRun?.(async () => {
                if (policies.get(browserSessionId) === policy) await input.stop(browserSessionId);
                const missed = policy.read().unanswered[0];
                const service = missed && materialized.services.find(entry => entry.id === missed.serviceId);
                return service && { ...missed, serviceName: service.name };
            });
            return { ok: true as const };
        },
        read(browserSessionId: string) {
            return policies.get(browserSessionId)?.read() ?? { services: [], unanswered: [] };
        },
        sealed(browserSessionId: string) {
            const policy = policies.get(browserSessionId);
            return policy?.hasSealedOrigins ? policy : undefined;
        },
        remove(browserSessionId: string) {
            policies.delete(browserSessionId);
        },
    };
}
