import { logger } from '@/ui/logger';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { parseActionExecuteFailure, projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecuteFailure, ActionExecutorContext, BrowserRequestRulesV1 } from '@happier-dev/protocol';
import { BrowserRequestRulesV1Schema, compileBrowserRequestOriginDecisionV1, hasBrowserRequestRulesV1, mergeBrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createWorkflowBrowserHarRecording } from './diagnostics/har';
import { harFailure, type ReviewedHarFileInput, type SaveReviewedHar } from '../diagnostics/saveHar';
import { BROWSER_REQUEST_RULES_UNSUPPORTED, BROWSER_REQUEST_UNANSWERED, createPreparedBrowserRequests, materializeBrowserRequestRules, projectBrowserHarAnswers, readBrowserHar, type PreparedBrowserRequests } from './preparedRequests';

export type BrowserRequestRulesOwner = ReturnType<typeof createBrowserRequestRulesOwner>;

export type BrowserRequestRulesLifecycle = Readonly<{
    isOpen: (browserSessionId: string) => boolean;
    stop: (browserSessionId: string) => Promise<void>;
}>;

export function createBrowserRequestRulesOwner(input: BrowserRequestRulesLifecycle) {
    type Recording = {
        serviceId: string;
        har: ReturnType<typeof createWorkflowBrowserHarRecording>;
        browserClosed(count: number): Promise<void>;
    };
    type ActivePolicy = PreparedBrowserRequests & {
        recording?: Recording;
        materialized: BrowserRequestRulesV1;
        inheritedBy?: object;
        replaceAnswers?: (rules: BrowserRequestRulesV1) => boolean;
        matchesRules(expected: BrowserRequestRulesV1): boolean;
    };
    type Run = NonNullable<ActionExecutorContext['browserRequestRulesRun']>;
    const policies = new Map<string, ActivePolicy | ReturnType<PreparedBrowserRequests['read']>>();
    function active(browserSessionId: string): ActivePolicy | undefined {
        const entry = policies.get(browserSessionId);
        return entry && 'read' in entry ? entry : undefined;
    }
    const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    const unsupported = () => fail(BROWSER_REQUEST_RULES_UNSUPPORTED);
    function readSuite(inheritance: NonNullable<Run['suiteRules']>) {
        const suite = active(inheritance.browserSessionId);
        return suite?.matchesRules(inheritance.rules) ? suite : undefined;
    }
    function install(browserSessionId: string, rules: BrowserRequestRulesV1, materialized: BrowserRequestRulesV1, retain?: Run['retain'], inheritedBy?: object, recording?: Recording) {
        const policy = {
            ...createPreparedBrowserRequests(materialized),
            materialized, inheritedBy, recording,
            // Compare the Set's input before expanding recording files.
            matchesRules: (expected: BrowserRequestRulesV1) => sameStrictJsonValue(rules, expected),
        };
        policies.set(browserSessionId, policy);
        const readFailure: Parameters<Run['retain']>[1] = () => {
            const setupFailure = policy.readSetupFailure();
            if (setupFailure) return setupFailure;
            const missed = policy.read().unanswered[0];
            if (!missed) return undefined;
            const service = materialized.services.find(entry => entry.id === missed.serviceId);
            return service && {
                reason: BROWSER_REQUEST_UNANSWERED,
                reasonMessage: `${service.name} · ${missed.method} ${missed.address}`,
            };
        };
        retain?.(async () => {
            if (active(browserSessionId) === policy) {
                try {
                    await input.stop(browserSessionId);
                } finally {
                    if (active(browserSessionId) === policy) policies.set(browserSessionId, policy.read());
                }
            }
            return readFailure();
        }, readFailure, browserSessionId, (childBrowserId, expected, retainChild, owner) => {
            if (active(browserSessionId) !== policy || !policy.matchesRules(expected)) return false;
            if (childBrowserId === browserSessionId) return true;
            const child = active(childBrowserId);
            if (child) return child.inheritedBy === owner && child.matchesRules(expected);
            if (input.isOpen(childBrowserId)) return false;
            install(childBrowserId, rules, materialized, retainChild, owner, recording);
            return true;
        });
    }
    return {
        async set(browserSessionId: string, rules: BrowserRequestRulesV1 | null, options: {
            readRecording: (path: string) => Promise<Uint8Array>;
            retainForRun?: Run['retain'];
            suiteRules?: Run['suiteRules'];
            answerRecording?: Run['answerRecording'];
            saveRecording?: (input: ReviewedHarFileInput, signal?: AbortSignal) => ReturnType<SaveReviewedHar>;
            signal?: AbortSignal;
            liveAnswers?: boolean;
        }) {
            if (options.liveAnswers) {
                if (!rules || options.retainForRun || options.suiteRules || rules.services.length === 0
                    || rules.services.some(service => service.mode !== 'answers' || service.unanswered !== 'pass' || service.recordingFile)) {
                    return unsupported();
                }
                options.signal?.throwIfAborted();
                const current = active(browserSessionId);
                if (current?.replaceAnswers) return { ok: true as const, changed: current.replaceAnswers(rules) };
                if (input.isOpen(browserSessionId)) return fail('browser_request_rules_browser_open');
                if (current) return unsupported();
                let answers = rules;
                let prepared = createPreparedBrowserRequests(rules);
                policies.set(browserSessionId, {
                    materialized: rules,
                    hasRules: true,
                    read: () => prepared.read(),
                    readSetupFailure: () => prepared.readSetupFailure(),
                    recordSetupFailure: reasonMessage => prepared.recordSetupFailure(reasonMessage),
                    answerRequest: request => prepared.answerRequest(request),
                    stopAtNetworkBoundary: request => prepared.stopAtNetworkBoundary(request),
                    recordsAddress: (address, serviceId) => prepared.recordsAddress(address, serviceId),
                    matchesRules: () => false,
                    replaceAnswers(next) {
                        if (sameStrictJsonValue(answers, next)) return false;
                        prepared = createPreparedBrowserRequests(next);
                        answers = next;
                        return true;
                    },
                });
                return { ok: true as const, changed: true };
            }
            if (input.isOpen(browserSessionId)) return fail('browser_request_rules_browser_open');
            const inherited = options.suiteRules;
            const suiteRules = inherited?.rules;
            const selected = rules?.services.find(service => service.record !== undefined);
            const intent = selected?.record;
            const { answerRecording, saveRecording } = options;
            if (intent && (!answerRecording || inherited || ('file' in intent && !saveRecording))) return unsupported();
            const preparedSuite = inherited && hasBrowserRequestRulesV1(inherited.rules) ? inherited : undefined;
            const suite = preparedSuite && readSuite(preparedSuite);
            if (preparedSuite && !suite) return unsupported();
            // Pass-through services have no recordings or live answers to restore.
            const materializedSuite = suite?.materialized ?? suiteRules;
            if (!rules) {
                if (suiteRules && materializedSuite) {
                    install(browserSessionId, suiteRules, materializedSuite, options.retainForRun, undefined, suite?.recording);
                    return { ok: true as const };
                }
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
            if (preparedSuite && suite !== readSuite(preparedSuite)) return unsupported();
            const effective = suiteRules ? mergeBrowserRequestRulesV1(suiteRules, rules) : rules;
            if (suiteRules && !BrowserRequestRulesV1Schema.safeParse(effective).success) return unsupported();
            let recording = suite?.recording;
            if (selected && intent && answerRecording) {
                const har = createWorkflowBrowserHarRecording(selected.id);
                const decide = compileBrowserRequestOriginDecisionV1(rules);
                const retained = await answerRecording.retain({
                    count: har.count,
                    dispose: har.dispose,
                    finish: signal => har.publish(async bytes => {
                        signal?.throwIfAborted();
                        if ('file' in intent) {
                            return saveRecording
                                ? saveRecording({ recordingFile: intent.file, expectedHash: intent.expectedHash, bytes }, signal)
                                : harFailure('browser_request_rules_unsupported');
                        }
                        return { inline: projectBrowserHarAnswers(readBrowserHar(bytes), address => decide(address) === selected, { excludeWithheld: true }) };
                    }),
                });
                options.signal?.throwIfAborted();
                if (retained) recording = { serviceId: selected.id, har, browserClosed: answerRecording.browserClosed };
            }
            install(browserSessionId, effective, materializedSuite ? mergeBrowserRequestRulesV1(materializedSuite, materialized) : materialized,
                options.retainForRun, undefined, recording);
            return { ok: true as const };
        },
        read(browserSessionId: string) {
            const entry = policies.get(browserSessionId);
            return entry && 'read' in entry ? entry.read() : entry ?? { services: [], unanswered: [] };
        },
        forBrowser(browserSessionId: string, expectedRules?: BrowserRequestRulesV1) {
            const policy = active(browserSessionId);
            return policy?.hasRules && (!expectedRules || policy.matchesRules(expectedRules)) ? policy : undefined;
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
export async function settlePreparedBrowserRules(retained: RetainedWorkflowBrowserRules) {
  const finishes = [...retained.values()];
  retained.clear();
  const failures = await Promise.all(finishes.map(async ({ finish, read }) => {
    try { return await finish(); }
    catch {
      logger.warn('[workflows] Prepared Browser cleanup failed.');
      return read();
    }
  }));
  return failures.find(failure => failure !== undefined);
}
