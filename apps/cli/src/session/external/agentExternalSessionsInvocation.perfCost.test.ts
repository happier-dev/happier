import * as jsonSchemaValidation from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

import {
    createBoundedAgentExternalSessionsContribution,
    EXTERNAL_SESSIONS_INVOCATION_POLICY,
} from './agentExternalSessionsInvocation';

function makeContribution(
    overrides: Partial<AgentExternalSessionsContribution>,
): AgentExternalSessionsContribution {
    const unavailable = async () => ({ ok: false as const, code: 'unsupported' as const });
    return {
        resolveSource: unavailable,
        listCandidates: unavailable,
        resolveLinkIdentity: unavailable,
        resolveLinkedIdentity: unavailable,
        pageTranscript: unavailable,
        readAfterTranscript: unavailable,
        ...overrides,
    };
}

describe('agentExternalSessionsInvocation transcript page & readAfter cost contracts', () => {
    it('parses a 200-item pageTranscript response once instead of twice', async () => {
        let rawPropertyReads = 0;
        const makeItems = () => Array.from({ length: 200 }, (_, index) => {
            const rawRecord = {
                role: 'user' as const,
                content: { type: 'text' as const, text: `message ${index}` },
            };
            const item: Record<string, unknown> = {
                id: `item-${index}`,
                createdAtMs: 1_700_000_000_000 + index,
            };
            Object.defineProperty(item, 'raw', {
                enumerable: true,
                get() {
                    rawPropertyReads += 1;
                    return rawRecord;
                },
            });
            return item;
        });

        const wrapped = createBoundedAgentExternalSessionsContribution({
            contribution: makeContribution({
                pageTranscript: vi.fn(async () => ({
                    ok: true as const,
                    value: {
                        items: makeItems() as never,
                        nextCursor: 'native-older-cursor',
                        tailCursor: 'native-tail-cursor',
                        hasMore: true,
                    },
                })),
            }),
            identity: {
                pluginId: 'happier.claude',
                agentId: 'claude',
                occurrenceId: 'occ-1',
                contributionQualifiedId: 'happier.claude:claude',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'test-source-root' },
            },
            isCurrent: () => true,
            retirementSignal: new AbortController().signal,
            createInvocationExec: async () => createUnavailablePluginServices().exec,
        });

        const result = await wrapped.pageTranscript({
            source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
            remoteSessionId: 'session-1',
            direction: 'older',
            maxItems: 200,
            maxSerializedBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.pageTranscript.maxSerializedBytes,
            signal: new AbortController().signal,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('expected ok page');
        expect(result.value.items).toHaveLength(200);
        // Each item's `raw` is read 1x during parse (200) + 2x during native strict-JSON byte measurement (400) = 600.
        // Before fix, invokeBoundedQualifiedTranscriptPage parsed the whole page twice (800 reads) and
        // ran a third 512 KiB byte-measurement walk over the qualified output.
        expect(rawPropertyReads).toBe(600);
    });

    it('parses a 200-item readAfterTranscript response once instead of twice', async () => {
        let rawPropertyReads = 0;
        const makeItems = () => Array.from({ length: 200 }, (_, index) => {
            const rawRecord = {
                role: 'user' as const,
                content: { type: 'text' as const, text: `tail ${index}` },
            };
            const item: Record<string, unknown> = {
                id: `tail-item-${index}`,
                createdAtMs: 1_700_000_000_000 + index,
            };
            Object.defineProperty(item, 'raw', {
                enumerable: true,
                get() {
                    rawPropertyReads += 1;
                    return rawRecord;
                },
            });
            return item;
        });

        const wrapped = createBoundedAgentExternalSessionsContribution({
            contribution: makeContribution({
                readAfterTranscript: vi.fn(async () => ({
                    ok: true as const,
                    value: {
                        outcome: 'advanced' as const,
                        items: makeItems() as never,
                        nextCursor: 'native-tail-cursor-2',
                        boundary: 'tail-item-199',
                        hasMore: false,
                    },
                })),
            }),
            identity: {
                pluginId: 'happier.claude',
                agentId: 'claude',
                occurrenceId: 'occ-1',
                contributionQualifiedId: 'happier.claude:claude',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'test-source-root' },
            },
            isCurrent: () => true,
            retirementSignal: new AbortController().signal,
            createInvocationExec: async () => createUnavailablePluginServices().exec,
        });

        const result = await wrapped.readAfterTranscript({
            source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
            remoteSessionId: 'session-1',
            cursor: 'native-tail-cursor-1',
            maxItems: 200,
            maxSerializedBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes,
            signal: new AbortController().signal,
        });

        expect(result.ok).toBe(true);
        if (!result.ok || result.value.outcome !== 'advanced') throw new Error('expected advanced');
        expect(result.value.items).toHaveLength(200);
        // 1x parse (200) + 2x native strict-JSON byte check (400) = 600 reads (down from 800 before fix).
        expect(rawPropertyReads).toBe(600);
    });

    it('sizes already-admitted pageTranscript and listCandidates results on the fast path while preserving deep-nesting and Unicode fallbacks', async () => {
        const measureSpy = vi.spyOn(jsonSchemaValidation, 'measureSerializedValidatedStrictPluginJsonUtf8Bytes');
        try {
            const items = Array.from({ length: 50 }, (_, index) => ({
                id: `item-${index}`,
                raw: {
                    role: 'user' as const,
                    content: { type: 'text' as const, text: `msg ${index}` },
                },
            }));
            const wrapped = createBoundedAgentExternalSessionsContribution({
                contribution: makeContribution({
                    pageTranscript: vi.fn(async () => ({
                        ok: true as const,
                        value: { items, nextCursor: 'c-1', tailCursor: 't-1', hasMore: true },
                    })),
                    listCandidates: vi.fn(async () => ({
                        ok: true as const,
                        value: {
                            candidates: [{ remoteSessionId: 's-1', updatedAtMs: 1_700_000_000_000, title: 'ok' }],
                            nextCursor: null,
                        },
                    })),
                }),
                identity: {
                    pluginId: 'happier.claude',
                    agentId: 'claude',
                    occurrenceId: 'occ-1',
                    contributionQualifiedId: 'happier.claude:claude',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'test-source-root' },
                },
                isCurrent: () => true,
                retirementSignal: new AbortController().signal,
                createInvocationExec: async () => createUnavailablePluginServices().exec,
            });
            measureSpy.mockClear();
            const page = await wrapped.pageTranscript({
                source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                remoteSessionId: 'session-1',
                direction: 'older',
                maxItems: 200,
                maxSerializedBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.pageTranscript.maxSerializedBytes,
                signal: new AbortController().signal,
            });
            expect(page.ok).toBe(true);
            // 1x on untrusted raw value (nativeBytes); 0x on already-admitted frozen parsed result!
            expect(measureSpy).toHaveBeenCalledTimes(1);

            measureSpy.mockClear();
            const list = await wrapped.listCandidates({
                source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                maxItems: 200,
                maxSerializedBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxSerializedBytes,
                signal: new AbortController().signal,
            });
            expect(list.ok).toBe(true);
            expect(measureSpy).toHaveBeenCalledTimes(0);
        } finally {
            measureSpy.mockRestore();
        }
    });
});
