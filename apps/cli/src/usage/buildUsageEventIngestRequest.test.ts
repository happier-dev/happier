import { describe, expect, it } from 'vitest';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol';

import { buildUsageEventIngestRequest } from './buildUsageEventIngestRequest';

describe('buildUsageEventIngestRequest', () => {
    it('retains a known native subject with unknown measurements and preserves measured zero separately', () => {
        const subject = { kind: 'native' as const, machineId: 'machine-1',
            agent: { pluginId: 'happier.agent.pi', localId: 'pi' },
            sourceRootKey: 'root-1', nativeSessionKey: 'child-native-1' };
        const observation = { provider: 'pi', source: 'native-statistics', scope: 'session_cumulative' as const,
            key: null, modelId: null, tokens: null, cost: null, contextUsedTokens: null, contextWindowTokens: null };
        const unknown = buildUsageEventIngestRequest({ subject, externalKey: 'identity-1', observedAt: 10, observation });
        expect(unknown).toMatchObject({ subject, tokens: { input: null, output: null, reasoning: null,
            cacheRead: null, cacheWrite: null, total: null }, cost: { reportedUsd: null, estimatedUsd: null } });
        expect(UsageEventIngestRequestSchema.parse(unknown)).toMatchObject({ tokens: { total: null }, cost: { reportedUsd: null } });
        const measuredZero = buildUsageEventIngestRequest({ sessionId: 'session-1', observedAt: 10,
            observation: { ...observation, tokens: { total: 0 } } });
        expect(measuredZero?.tokens).toEqual({ input: null, output: null, reasoning: null,
            cacheRead: null, cacheWrite: null, total: 0 });
    });

    it('keeps raw child counters without inventing a counted total or cost', () => {
        const request = buildUsageEventIngestRequest({ sessionId: 'session-1', observedAt: 10,
            metadata: { usageAccounting: { path: 'runtime', status: 'partial', asOfMs: 10, nativeSessionId: 'child-native' } },
            observation: { provider: 'pi', source: 'native-statistics', scope: 'session_cumulative',
                key: null, modelId: null, tokens: { input: 8, cacheRead: 4, output: 2, cacheWrite: null, reasoning: null, total: null }, cost: null,
                contextUsedTokens: null, contextWindowTokens: null } });
        expect(request?.tokens).toEqual({ input: 8, output: 2, cacheRead: 4, cacheWrite: null, reasoning: null, total: null });
        expect(request?.cost).toMatchObject({ reportedUsd: null, estimatedUsd: null });
        expect(request?.metadata).toMatchObject({ usageAccounting: { nativeSessionId: 'child-native' } });
    });

    it('retains measurement-less runtime native identity but rejects empty session junk', () => {
        const params = { sessionId: 'session-1', observedAt: 10,
            observation: { provider: 'pi', source: 'native-statistics', scope: 'session_cumulative' as const,
                key: null, modelId: 'model-1', tokens: null, cost: null, contextUsedTokens: null, contextWindowTokens: null } };
        expect(buildUsageEventIngestRequest(params)).toBeNull();
        expect(buildUsageEventIngestRequest({ ...params, metadata: { usageAccounting: {
            path: 'runtime', status: 'unknown', asOfMs: 10, nativeSessionId: 'child-native',
        } } })).toMatchObject({ tokens: { total: null }, metadata: { usageAccounting: { nativeSessionId: 'child-native' } } });
    });
    it.each([
        undefined,
        { lastUseAtMs: 0 },
        { lastUseAtMs: 100, ttlMs: 300_000 },
    ])('preserves optional prompt-cache facts without changing accounting identity or totals: %j', (promptCache) => {
        const params = {
            sessionId: 'session-1', observedAt: 500, externalKey: 'inference-1', turnId: 'turn-1',
            attribution: { v: 1 as const, turnId: 'turn-1', source: { kind: 'native' as const, connectedAccount: null } },
            observation: {
                provider: 'runtime-agent', source: 'runtime', scope: 'turn_delta' as const,
                key: 'observation-1', modelId: 'model-1', tokens: { total: 12 }, cost: null,
                contextUsedTokens: null, contextWindowTokens: null,
            },
        };
        const baseline = buildUsageEventIngestRequest(params);
        const request = buildUsageEventIngestRequest({
            ...params,
            observation: { ...params.observation, ...(promptCache ? { promptCache } : {}) },
        });

        expect(request).toEqual({ ...baseline, ...(promptCache ? { promptCache } : {}) });
        expect(UsageEventIngestRequestSchema.parse(request)).toMatchObject({
            externalKey: 'inference-1', attribution: params.attribution, tokens: { total: 12 },
            ...(promptCache ? { promptCache } : {}),
        });
        if (!promptCache) expect(request).not.toHaveProperty('promptCache');
    });

    it('does not create an accounting record from prompt-cache timing alone', () => {
        expect(buildUsageEventIngestRequest({
            sessionId: 'session-1', observedAt: 500,
            observation: {
                provider: 'runtime-agent', source: 'runtime', scope: 'turn_delta', key: null, modelId: null,
                tokens: null, cost: null, contextUsedTokens: null, contextWindowTokens: null,
                promptCache: { lastUseAtMs: 100, ttlMs: 300_000 },
            },
        })).toBeNull();
    });

    it('maps a native subject without inventing a Happier Session or disclosing metadata', () => {
        const subject = {
            kind: 'native' as const, machineId: 'machine-1',
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'opaque-root', nativeSessionKey: 'opaque-native-session',
        };
        const request = buildUsageEventIngestRequest({
            subject, observedAt: 10, externalKey: 'opaque-inference',
            metadata: { path: '/private/project', prompt: 'private text' },
            observation: {
                provider: 'codex', source: 'codex-native', scope: 'turn_delta', tokens: { total: 12 },
                key: null, modelId: null, cost: null, contextUsedTokens: null, contextWindowTokens: null,
            },
        });
        expect(request).toMatchObject({ subject, machineId: 'machine-1', agentId: 'codex', externalKey: 'opaque-inference' });
        expect(request).not.toHaveProperty('sessionId');
        expect(request?.metadata).toBeUndefined();
    });

    it.each([
        { provider: 'fixture', admitted: true },
        { provider: 'example.native-accounting/fixture', admitted: true },
        { provider: 'another.native-accounting/fixture', admitted: false },
        { provider: 'source-label', admitted: false },
    ])('enforces native Agent binding for $provider', ({ provider, admitted }) => {
        const request = buildUsageEventIngestRequest({
            subject: { kind: 'native', machineId: 'machine-1',
                agent: { pluginId: 'example.native-accounting', localId: 'fixture' },
                sourceRootKey: 'opaque-root', nativeSessionKey: 'opaque-session' },
            observedAt: 10, externalKey: 'opaque-inference',
            observation: { provider, source: 'source-label', scope: 'turn_delta', tokens: { total: 12 },
                key: null, modelId: null, cost: null, contextUsedTokens: null, contextWindowTokens: null },
        });

        const parsed = UsageEventIngestRequestSchema.safeParse(request);
        if (admitted) {
            expect(parsed).toMatchObject({ success: true, data: {
                agentId: 'example.native-accounting/fixture', tokens: { total: 12 },
            } });
        } else {
            expect(parsed).toMatchObject({ success: false, error: { issues: [{ path: ['agentId'] }] } });
        }
    });

    it('maps canonical usage observations into protocol usage events', () => {
        const request = buildUsageEventIngestRequest({
            sessionId: 'session-1',
            observedAt: 1_710_000_000_000,
            observation: {
                provider: 'codex',
                source: 'codex-token-count',
                scope: 'session_cumulative',
                key: 'codex-session',
                modelId: 'gpt-5-codex',
                tokens: {
                    total: 120,
                    input: 50,
                    output: 40,
                    thought: 10,
                    cache_read: 15,
                    cache_creation: 5,
                },
                cost: {
                    total: 1.25,
                    invoiceUsd: 1.1,
                    breakdown: { cacheSavingsUsd: 0.125 },
                    billingContext: 'unknown',
                    costSource: 'pricing_estimate',
                },
                contextUsedTokens: 120,
                contextWindowTokens: 258_000,
            },
        });

        expect(request).toEqual({
            sessionId: 'session-1',
            observedAt: 1_710_000_000_000,
            agentId: 'codex',
            backendMode: null,
            modelId: 'gpt-5-codex',
            projectKey: null,
            workspaceId: null,
            machineId: null,
            source: 'codex-token-count',
            scope: 'session_cumulative',
            externalKey: null,
            turnId: null,
            isCumulative: true,
            tokens: {
                input: 50,
                output: 40,
                reasoning: 10,
                cacheRead: 15,
                cacheWrite: 5,
                total: 120,
            },
            cost: {
                reportedUsd: null,
                estimatedUsd: 1.25,
                invoiceUsd: 1.1,
                billingContext: 'unknown',
                costSource: 'pricing_estimate',
                currency: 'USD',
                breakdown: { cacheSavingsUsd: 0.125 },
            },
            context: {
                usedTokens: 120,
                windowTokens: 258_000,
            },
            metadata: {
                observationKey: 'codex-session',
            },
        });
    });

    it('returns null when the observation has no tokens, cost, or context', () => {
        expect(
            buildUsageEventIngestRequest({
                sessionId: 'session-1',
                observedAt: 1,
                observation: {
                    provider: 'claude',
                    source: 'claude-sdk-result',
                    scope: 'session_final',
                    key: null,
                    modelId: null,
                    tokens: null,
                    cost: null,
                    contextUsedTokens: null,
                    contextWindowTokens: null,
                },
            }),
        ).toBeNull();
    });

    it('treats legacy total-only cost as estimated when explicitly marked', () => {
        const request = buildUsageEventIngestRequest({
            sessionId: 'session-1',
            observedAt: 5,
            observation: {
                provider: 'opencode',
                source: 'opencode-message-updated',
                scope: 'turn_delta',
                key: null,
                modelId: null,
                tokens: { total: 10 },
                cost: {
                    total: 0.4,
                    estimatedUsd: 0.4,
                    billingContext: 'subscription_included',
                    costSource: 'pricing_estimate',
                },
                contextUsedTokens: null,
                contextWindowTokens: null,
            },
        });

        expect(request?.cost).toEqual({
            reportedUsd: null,
            estimatedUsd: 0.4,
            billingContext: 'subscription_included',
            costSource: 'pricing_estimate',
            currency: 'USD',
            breakdown: {},
        });
    });

    it.each([
        ['codex:thread-1:turn-1', 'codex'],
        ['claude:session-1:result:result-1', 'claude'],
    ])('preserves stable provider retry identity %s', (externalKey, provider) => {
        const request = buildUsageEventIngestRequest({
            sessionId: 'session-1',
            observedAt: 5,
            externalKey,
            observation: {
                provider,
                source: `${provider}-usage`,
                scope: 'session_cumulative',
                key: null,
                modelId: null,
                tokens: { total: 10 },
                cost: null,
                contextUsedTokens: null,
                contextWindowTokens: null,
            },
        });

        expect(request?.externalKey).toBe(externalKey);
    });
});
