import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginInvocationContext, TargetedContributionsService } from '@happier-dev/plugin-sdk';
import { CHANNEL_STATE_COLLECTION } from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { sessionPullRequestBindingFixture } from './testkit/sessionPullRequestBindingFixture.js';
import {
    createConversationBindingForInvocation,
    manageSessionPullRequestBindingForInvocation,
} from './management.js';

const providerPluginId = 'example.channels.provider';
const executionOrigin = Object.freeze({
    serverIdentityId: 'srv_w72',
    materializationRef: Object.freeze({
        pluginId: providerPluginId,
        machineId: 'machine-1',
        materializationId: 'mat-1',
    }),
});

function admittedOp(role: string) {
    return Object.freeze({
        identity: Object.freeze({
            target: Object.freeze({ pluginId: 'happier.channels' }),
            point: Object.freeze({
                pointId: 'providers',
                protocol: Object.freeze({ id: 'happier.channels/providers', version: 1 }),
            }),
            contributor: Object.freeze({
                pluginId: providerPluginId,
                contributionId: 'example-provider',
                occurrenceId: 'provider-occurrence-a',
            }),
            role,
        }),
    });
}

describe('W72 channels management concurrency cost contracts', () => {
    it('resolves distinct principal queries concurrently in createConversationBindingForInvocation', async () => {
        const state = new MemoryCollection<Record<string, JsonValue>>();
        const conn = createCurrentConversationConnectionFixture({
            connectionId: 'conn-w72',
            configurationRevision: 1,
            authority: {
                providerPluginId,
                providerContributionSelection: { contributionId: 'example-provider' },
                providerSetupInput: {},
                credentialRef: null,
                transportOrigin: executionOrigin,
                providerConnectionKey: 'example:conn-w72',
                providerConfig: {},
                routingIdentityKey: 'a'.repeat(43),
                integrationPrincipal: { id: 'bot-1', label: 'Bot' },
                authorityEpoch: 1,
            },
            transport: { kind: 'socket' },
            overlapSafety: 'safe',
            replayContinuity: 'none',
            outboundTextLimit: { maximum: 4_000, unit: 'unicodeCodePoints' },
        });
        const connRow = await state.put(conn, { expectedRevision: 'absent' });

        let inFlightPrincipal = 0;
        let maxInFlightPrincipal = 0;

        const endpointOp = admittedOp('endpointResolve');
        const principalOp = admittedOp('principalResolve');

        const targetedContributions: TargetedContributionsService = {
            observeForSelf() {
                return {
                    dispose() {},
                    async readCurrent() {
                        return {
                            occurrenceId: 'channels-occurrence-a',
                            sourceCustody: {
                                kind: 'bundled_first_party',
                                packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-version-a' },
                            },
                            contributions: [{
                                contributor: {
                                    pluginId: providerPluginId,
                                    contributionId: 'example-provider',
                                    occurrenceId: 'provider-occurrence-a',
                                    sourceCustody: {
                                        kind: 'managed',
                                        immutableGenerationId: 'provider-generation-a',
                                        installSource: 'npm',
                                    },
                                },
                                protocol: { id: 'happier.channels/providers', version: 1 },
                                operations: {
                                    endpointResolve: endpointOp,
                                    principalResolve: principalOp,
                                },
                            }],
                        } as never;
                    },
                };
            },
        } as TargetedContributionsService;

        const context = {
            signal: new AbortController().signal,
            invokedAtMs: Date.now(),
            services: {
                storage: {
                    account: {
                        collection: (definition: { id: string }) => {
                            if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error(`unexpected ${definition.id}`);
                            return state;
                        },
                    },
                },
                targetedContributions,
                actions: {
                    execute: vi.fn(async () => ({
                        ok: true,
                        projection: 'externalShareableV1',
                        sessionId: 'sess-1',
                        scannedThroughSeq: 12,
                        nextCursor: 'cursor-12',
                        hasMore: false,
                        items: [],
                    })),
                    executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(async (op: unknown, input: Record<string, unknown>) => {
                        if (op === endpointOp) {
                            return {
                                executionOrigin,
                                result: {
                                    kind: 'resolved',
                                    candidates: [{ kind: 'direct', audience: 'direct', id: 'chat-1', label: 'Chat 1' }],
                                },
                            };
                        }
                        if (op === principalOp) {
                            inFlightPrincipal += 1;
                            maxInFlightPrincipal = Math.max(maxInFlightPrincipal, inFlightPrincipal);
                            await new Promise((resolve) => setTimeout(resolve, 15));
                            inFlightPrincipal -= 1;
                            const query = String(input.query ?? '');
                            return {
                                executionOrigin,
                                result: {
                                    kind: 'resolved',
                                    candidates: [{ id: `person-${query}`, kind: 'human', label: `Person ${query}` }],
                                },
                            };
                        }
                        throw new Error('Unexpected provider action');
                    }),
                },
            },
        } as unknown as PluginInvocationContext;

        const queries = ['q1', 'q2', 'q3', 'q4', 'q5'];
        const res = await createConversationBindingForInvocation({
            connectionId: 'conn-w72',
            expectedConnectionRevision: connRow.revision,
            endpointSelection: {
                query: 'chat-1',
                selected: { kind: 'direct', audience: 'direct', id: 'chat-1' },
            },
            principalSelection: {
                query: 'q1',
                selected: queries.map((q) => ({ id: `person-${q}`, kind: 'human', query: q })),
            },
            target: {
                kind: 'session',
                sessionId: 'sess-1',
                policy: { deliveryMode: 'repliesOnly', permissionCeiling: 'read-only', approvals: { kind: 'off' }, newSession: { kind: 'off' } },
            },
        }, context);

        expect(res.kind).toBe('created');
        if (res.kind === 'created') {
            expect(res.binding.allowedPrincipalIds).toEqual(queries.map((q) => `person-${q}`));
        }
        expect(maxInFlightPrincipal).toBeGreaterThanOrEqual(4);
    });

    it('executes multi-connection bulk PR binding delete batches concurrently across distinct connections', async () => {
        const rawState = new MemoryCollection<Record<string, JsonValue>>();
        const connIds = ['conn-1', 'conn-2', 'conn-3', 'conn-4', 'conn-5'];
        const operands: Array<{ bindingId: string; expectedRevision: number }> = [];

        for (let i = 0; i < connIds.length; i += 1) {
            const connId = connIds[i]!;
            const conn = createCurrentConversationConnectionFixture({
                connectionId: connId,
                authority: {
                    providerPluginId,
                    providerContributionSelection: { contributionId: 'example-provider' },
                    providerSetupInput: {},
                    credentialRef: null,
                    transportOrigin: { ...executionOrigin, materializationRef: { ...executionOrigin.materializationRef, machineId: `m-${i}` } },
                    providerConnectionKey: `github:repo-${i}`,
                    providerConfig: {},
                    routingIdentityKey: String(i + 1).repeat(43),
                    integrationPrincipal: { id: 'github-bot', label: 'GitHub' },
                    authorityEpoch: 1,
                },
            });
            await rawState.put(conn, { expectedRevision: 'absent' });
            const fixture = sessionPullRequestBindingFixture(`pr-bind-${i}`, 'sess-multi', 100 + i, 'open');
            const row = await rawState.put(
                withChannelStateSessionIdentity(
                    { ...fixture, 'connection-id': connId, payload: { ...fixture.payload, connectionId: connId, enabled: true } },
                    fixture.payload.target,
                ),
                { expectedRevision: 'absent' },
            );
            operands.push({ bindingId: `pr-bind-${i}`, expectedRevision: row.revision });
        }

        let inFlightBatch = 0;
        let maxInFlightBatch = 0;
        const wrappedState = new Proxy(rawState, {
            get(target, prop, receiver) {
                if (prop === 'batch') {
                    return async (...args: Parameters<typeof rawState.batch>) => {
                        inFlightBatch += 1;
                        maxInFlightBatch = Math.max(maxInFlightBatch, inFlightBatch);
                        await new Promise((resolve) => setTimeout(resolve, 15));
                        try {
                            return await target.batch(...args);
                        } finally {
                            inFlightBatch -= 1;
                        }
                    };
                }
                const val = Reflect.get(target, prop, receiver);
                return typeof val === 'function' ? val.bind(target) : val;
            },
        });

        const context = {
            signal: new AbortController().signal,
            invokedAtMs: Date.now(),
            services: {
                storage: {
                    account: {
                        collection: () => wrappedState,
                    },
                },
                actions: {
                    execute: vi.fn(async () => ({
                        ok: true,
                        projection: 'externalShareableV1',
                        sessionId: 'sess-multi',
                        scannedThroughSeq: 12,
                        nextCursor: 'cursor-12',
                        hasMore: false,
                        items: [],
                    })),
                },
            },
        } as unknown as PluginInvocationContext;

        const res = await manageSessionPullRequestBindingForInvocation({
            kind: 'unlink',
            sessionId: 'sess-multi',
            bindings: operands,
        }, context);

        expect(res).toEqual({ kind: 'removed' });
        expect(maxInFlightBatch).toBeGreaterThanOrEqual(4);
    });
});
