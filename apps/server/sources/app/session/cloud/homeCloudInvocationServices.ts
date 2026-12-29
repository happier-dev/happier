import { AsyncLocalStorage } from 'node:async_hooks';

import {
    createPluginInvocationLogger,
    createPluginInvocationSecretRedactor,
    type PluginInvocationLogSink,
    type PluginInvocationSecretRedactionScope,
} from '@happier-dev/agent-session-host/pluginLogger';
import { redactProviderObservation, redactSessionMessageContentSecrets } from '@happier-dev/agent-session-host/transcriptContentProtection';
import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import type { ConnectedAccountMaterialization } from '@happier-dev/cli-common/connectedAccounts';
import {
    createConnectedAccountHttpPurposeHost,
    createFetchPluginHttpRuntime,
    createStablePluginHttpHost,
    type PluginHttpInvocationSeed,
} from '@happier-dev/cli-common/plugins/http';
import { projectTargetActionFailure } from '@happier-dev/cli-common/plugins/registration';
import { PluginError, isPluginError } from '@happier-dev/plugin-sdk';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { readPluginActionError, readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/invocation';
import type { LoggerService, PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentSessionInputFilesService } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { ConnectedAccountMaterializationRequest } from '@happier-dev/protocol/connect/connected-account-purposes';

import type { HomeCloudRequester } from './homeCloudRequester';

type InvocationFacts = Pick<PluginInvocationContext, 'requestId' | 'requesterAccount' | 'agentCaller' | 'authority'>;

/** A single admitted Start, Open, input, refresh or Stop. The seed retains its credential capture. */
export type HomeCloudInvocation = Readonly<{
    requester: HomeCloudRequester;
    signal: AbortSignal;
    materialize(purpose: string, request: ConnectedAccountMaterializationRequest,
        options: Readonly<{
            signal: AbortSignal;
            expectedAccount?: NonNullable<Parameters<PluginServices['connectedAccounts']['materialize']>[2]>['expectedAccount'];
            registerSecret(value: string): void;
        }>): Promise<ConnectedAccountMaterialization>;
}>;

type InvocationSeed = PluginHttpInvocationSeed & Readonly<{
    invocation: HomeCloudInvocation;
    redactionScope: PluginInvocationSecretRedactionScope;
    redactor: ReturnType<typeof createPluginInvocationSecretRedactor>;
}>;
type InvocationBinding = Readonly<{ networkRevocationSignal: AbortSignal }>;

/** Bind the shared plugin HTTP transport to the effect that Home already admitted. */
export type HomeCloudStopObservation = Readonly<{
    onHttpDispatch(): void;
    onProviderStopAccepted(): void;
}>;

export function createHomeCloudInvocationServices(params: Readonly<{
    plugin: Readonly<{ id: string; version: string }>;
    contribution: Readonly<{ id: string; qualifiedId: string }>;
    occurrenceId: string;
    signal: AbortSignal;
    logSink: PluginInvocationLogSink;
    httpAdapter?: ReturnType<typeof createFetchPluginHttpRuntime>;
}>): Readonly<{
    services: PluginServices;
    inputFiles: AgentSessionInputFilesService;
    protectProviderContent(content: unknown, omitUnfinishedTail?: boolean): unknown;
    protectProviderObservation(observation: unknown): unknown;
    readInvocation(): InvocationFacts | undefined;
    readAdmittedRequester(): HomeCloudRequester | undefined;
    bindTurnUsage(read: () => Promise<void>): (() => Promise<void>) | undefined;
    notifyProviderStopAccepted(): void;
    run<T>(invocation: HomeCloudInvocation, effect: () => T | Promise<T>, stop?: HomeCloudStopObservation,
        readVerifiedImage?: AgentSessionInputFilesService['readVerifiedImage']): Promise<T>;
}> {
    const execution = new AsyncLocalStorage<Readonly<{
        http: HttpService;
        materialize: PluginServices['connectedAccounts']['materialize'];
        logger: LoggerService;
        mask(text: string, omitUnfinishedTail?: boolean): string;
        facts: InvocationFacts;
        requester: HomeCloudRequester;
        invocation: HomeCloudInvocation;
        signal: AbortSignal;
        stop?: HomeCloudStopObservation;
        readVerifiedImage?: AgentSessionInputFilesService['readVerifiedImage'];
    }>>();
    const purposeHost = createConnectedAccountHttpPurposeHost<InvocationSeed, InvocationBinding>({
        bind: ({ seed }) => ({
            materialize: (purpose, request, options) => seed.invocation.materialize(purpose, request, {
                ...options, registerSecret: value => seed.redactor.registerRaw(seed.redactionScope, value),
            }),
        }),
    });
    const fetch = globalThis.fetch;
    const host = createStablePluginHttpHost<InvocationSeed, InvocationBinding>({
        adapter: params.httpAdapter ?? createFetchPluginHttpRuntime((url, init) => {
            const response = fetch(url, init);
            const stop = execution.getStore()?.stop;
            if (stop) {
                // A response already available at dispatch belongs to the cancellation result.
                void Promise.race([response, undefined]).then(available => {
                    if (available === undefined) stop.onHttpDispatch();
                }, () => {});
            }
            return response;
        }),
        purposeHost,
        containsRegisteredSecret: ({ seed, value }) => seed.redactor.containsRegisteredValue(seed.redactionScope, value),
    });
    const currentHttp = (): HttpService => {
        const http = execution.getStore()?.http;
        if (!http) throw new PluginError({ code: 'session_publisher_authority_lost' });
        return http;
    };
    const http: HttpService = {
        request: (...args) => currentHttp().request(...args),
        requestStream: (...args) => currentHttp().requestStream(...args),
        prepareRead: (...args) => currentHttp().prepareRead(...args),
        openWebSocket: (...args) => currentHttp().openWebSocket(...args),
    };
    const logger: LoggerService = {
        debug: (...args) => execution.getStore()?.logger.debug(...args),
        info: (...args) => execution.getStore()?.logger.info(...args),
        warn: (...args) => execution.getStore()?.logger.warn(...args),
        error: (...args) => execution.getStore()?.logger.error(...args),
        diagnostic: (...args) => execution.getStore()?.logger.diagnostic(...args),
    };
    const unavailable = createUnavailablePluginServices();
    const connectedAccounts: PluginServices['connectedAccounts'] = {
        ...unavailable.connectedAccounts,
        materialize(purpose, request, options) {
            const active = execution.getStore();
            if (!active || active.signal.aborted) {
                throw new PluginError({ code: 'session_publisher_authority_lost', effectAttempted: false });
            }
            return active.materialize(purpose, request, options);
        },
    };
    return {
        services: createUnavailablePluginServices({ bindings: { http, logger, connectedAccounts } }),
        inputFiles: {
            async readVerifiedImage(input, options) {
                const active = execution.getStore();
                if (!active?.readVerifiedImage || active.signal.aborted) return null;
                return active.readVerifiedImage(input, {
                    signal: options?.signal ? AbortSignal.any([active.signal, options.signal]) : active.signal,
                });
            },
        },
        readInvocation() {
            const active = execution.getStore();
            return active && !active.signal.aborted ? active.facts : undefined;
        },
        readAdmittedRequester() {
            const active = execution.getStore();
            return active && !active.signal.aborted ? active.requester : undefined;
        },
        bindTurnUsage(read) {
            const active = execution.getStore();
            if (!active || active.signal.aborted) return;
            const { invocation } = active;
            // The terminal report can come from another invocation after the input effect ends.
            return () => this.run(invocation, read);
        },
        protectProviderContent(content, omitUnfinishedTail) {
            const active = execution.getStore();
            if (!active || active.signal.aborted) {
                throw new PluginError({ code: 'session_publisher_authority_lost', effectAttempted: false });
            }
            return redactSessionMessageContentSecrets(content, text => active.mask(text, omitUnfinishedTail));
        },
        protectProviderObservation(observation) {
            const active = execution.getStore();
            if (!active || active.signal.aborted) {
                throw new PluginError({ code: 'session_publisher_authority_lost', effectAttempted: false });
            }
            return redactProviderObservation(observation, active.mask);
        },
        notifyProviderStopAccepted() {
            execution.getStore()?.stop?.onProviderStopAccepted();
        },
        async run(invocation, effect, stop, readVerifiedImage) {
            const { requester } = invocation;
            const completion = new AbortController();
            const signal = AbortSignal.any([params.signal, invocation.signal, completion.signal]);
            signal.throwIfAborted();
            const redactionScope = {
                pluginId: params.plugin.id, occurrenceId: params.occurrenceId, correlationId: requester.requestId,
            };
            // A caller can reuse a correlation across concurrent effects. Each effect owns its own mask.
            const redactor = createPluginInvocationSecretRedactor();
            redactor.beginInvocation(redactionScope, signal);
            const seed = {
                plugin: params.plugin,
                contribution: params.contribution,
                occurrenceId: params.occurrenceId,
                correlationId: requester.requestId,
                surface: 'agent' as const,
                signal,
                retirementSignal: params.signal,
                isOccurrenceCurrent: () => !signal.aborted,
                invocation,
                redactionScope,
                redactor,
            };
            try {
                return await execution.run({
                    requester,
                    invocation,
                    stop,
                    readVerifiedImage,
                    http: host.bind(seed, { networkRevocationSignal: params.signal }),
                    materialize(purpose, request, options) {
                        if (options?.nativeService || request.kind !== 'httpHeaders') {
                            throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
                        }
                        return invocation.materialize(purpose, request, {
                            signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
                            expectedAccount: options?.expectedAccount,
                            registerSecret: value => redactor.registerRaw(redactionScope, value),
                        });
                    },
                    mask: (value, omitUnfinishedTail) => redactor.redactResult(redactionScope, value, omitUnfinishedTail),
                    facts: {
                        requestId: requester.requestId,
                        requesterAccount: { accountId: requester.accountId },
                        agentCaller: requester.sessionActionOrigin !== undefined,
                        authority: requester.authentication.authority,
                    },
                    signal,
                    logger: createPluginInvocationLogger({
                        seed, sink: params.logSink, requesterAccountId: requester.accountId, secretRedactor: redactor,
                    }),
                }, effect);
            } catch (error) {
                if (!isPluginError(error)) throw error;
                const failure = readPluginActionError(error);
                if (!failure) throw error;
                const safe = projectTargetActionFailure({ status: 'failed', ...failure },
                    value => redactBugReportSensitiveText(redactor.redactResult(redactionScope, value)));
                if (safe.status !== 'failed') throw error;
                throw new PluginError({ ...readPluginActionFailureAuthorPayload(safe.data),
                    code: safe.code, message: safe.message, retryable: safe.retryable });
            } finally {
                completion.abort();
            }
        },
    };
}
