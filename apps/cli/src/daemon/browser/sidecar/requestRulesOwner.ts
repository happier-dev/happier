import { logger } from '@/ui/logger';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { parseActionExecuteFailure, projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecuteFailure, ActionExecutorContext, BrowserRequestRulesV1 } from '@happier-dev/protocol';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createPreparedBrowserRequests, materializeBrowserRequestRules, type PreparedBrowserRequests } from './preparedRequests';

export type BrowserRequestRulesOwner = ReturnType<typeof createBrowserRequestRulesOwner>;

export function createBrowserRequestRulesOwner(input: {
    isOpen: (browserSessionId: string) => boolean;
    stop: (browserSessionId: string) => Promise<void>;
}) {
    type ActivePolicy = PreparedBrowserRequests & { matchesRules(expected: BrowserRequestRulesV1): boolean };
    const policies = new Map<string, ActivePolicy | ReturnType<PreparedBrowserRequests['read']>>();
    function active(browserSessionId: string): ActivePolicy | undefined {
        const entry = policies.get(browserSessionId);
        return entry && 'read' in entry ? entry : undefined;
    }
    const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    return {
        async set(browserSessionId: string, rules: BrowserRequestRulesV1 | null, options: {
            readRecording: (path: string) => Promise<Uint8Array>;
            retainForRun?: NonNullable<ActionExecutorContext['browserRequestRulesRun']>['retain'];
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
            const policy = {
                ...createPreparedBrowserRequests(materialized),
                // Compare the Set's input before expanding recording files.
                matchesRules: (expected: BrowserRequestRulesV1) => sameStrictJsonValue(rules, expected),
            };
            policies.set(browserSessionId, policy);
            const readMiss = () => {
                const missed = policy.read().unanswered[0];
                const service = missed && materialized.services.find(entry => entry.id === missed.serviceId);
                return service && { ...missed, serviceName: service.name };
            };
            options.retainForRun?.(async () => {
                if (active(browserSessionId) === policy) {
                    try {
                        await input.stop(browserSessionId);
                    } finally {
                        if (active(browserSessionId) === policy) policies.set(browserSessionId, policy.read());
                    }
                }
                return readMiss();
            }, readMiss, browserSessionId);
            return { ok: true as const };
        },
        read(browserSessionId: string) {
            const entry = policies.get(browserSessionId);
            return entry && 'read' in entry ? entry.read() : entry ?? { services: [], unanswered: [] };
        },
        sealed(browserSessionId: string, expectedRules?: BrowserRequestRulesV1) {
            const policy = active(browserSessionId);
            return policy?.hasSealedOrigins && (!expectedRules || policy.matchesRules(expectedRules)) ? policy : undefined;
        },
        remove(browserSessionId: string) {
            policies.delete(browserSessionId);
        },
    };
}

export type RetainedWorkflowBrowserRules = Map<string, {
  finish: RetainPreparedBrowser[0];
  read: RetainPreparedBrowser[1];
  browserSessionId: RetainPreparedBrowser[2];
}>;
type RetainPreparedBrowser = Parameters<NonNullable<ActionExecutorContext['browserRequestRulesRun']>['retain']>;
export const BROWSER_REQUEST_UNANSWERED = 'browser_request_unanswered';

export function browserMissFailure(miss: Awaited<ReturnType<RetainPreparedBrowser[0]>>) {
  return miss && { reason: BROWSER_REQUEST_UNANSWERED, reasonMessage: miss.serviceName + ' · ' + miss.method + ' ' + miss.address };
}

export async function settlePreparedBrowserRules(retained: RetainedWorkflowBrowserRules) {
  const finishes = [...retained.values()];
  retained.clear();
  const misses = await Promise.all(finishes.map(async ({ finish, read }) => {
    try { return await finish(); }
    catch {
      logger.warn('[workflows] Prepared Browser cleanup failed.');
      return read();
    }
  }));
  return browserMissFailure(misses.find(miss => miss !== undefined));
}
