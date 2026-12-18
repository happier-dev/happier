import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentExternalSessionAccountingObservation } from '@happier-dev/plugin-sdk/sessions/external';
import { readOrCreateDeviceLocalSecretStorage, type DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { deriveNativeUsageAccountingIdentity, deriveNativeUsageOverlapIdentity } from './nativeUsageAccountingIdentity';
import { createNativeUsageCaptureStore } from './nativeUsageCaptureState';
import { createNativeUsageCollector } from './nativeUsageCollector';

describe('nativeUsageCollector crypto derivation cost contract', () => {
    it('derives session, overlap-session, and observation identities once per unique key instead of 10x+ redundant HMAC calls', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-crypto-cost-'));
        const realStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const derivations = new Map<string, number>();
        const storage: DeviceLocalSecretStorage = {
            ...realStorage,
            deriveOpaqueIdentity(input) {
                const [kind] = JSON.parse(input.value) as [string, ...unknown[]];
                derivations.set(kind, (derivations.get(kind) ?? 0) + 1);
                return realStorage.deriveOpaqueIdentity(input);
            },
        };
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const agent = { pluginId: 'fixture.agent', localId: 'agent' };
        const sourceKey = directory;
        const descriptor = { agent, source: { kind: 'fixture' }, sourceKey, root: directory, supported: true };
        const custody = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });

        const sessionCount = 5;
        const obsPerSession = 40;
        const totalObs = sessionCount * obsPerSession;
        const observations: AgentExternalSessionAccountingObservation[] = Array.from({ length: totalObs }, (_, index) => {
            const sessionIndex = index % sessionCount;
            return {
                nativeSessionId: `native-session-${sessionIndex}`,
                inferenceId: `inf-${index}`,
                observedAt: 1_700_000_000_000 + index,
                observation: {
                    provider: 'fixture',
                    source: 'native',
                    scope: 'turn_delta',
                    key: `inf-${index}`,
                    modelId: 'model',
                    tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
                    cost: null,
                    contextUsedTokens: null,
                    contextWindowTokens: null,
                },
            };
        });

        let delivered = false;
        const publishedBatches: Array<Parameters<Parameters<typeof createNativeUsageCollector>[0]['publishNativeBatch']>[0]> = [];
        const collector = createNativeUsageCollector({
            authority,
            storage,
            store: custody,
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [descriptor],
            resolveRoot: async () => descriptor,
            readAccounting: async () => {
                if (delivered) return { ok: true, value: { outcome: 'unchanged' } };
                delivered = true;
                return {
                    ok: true,
                    value: {
                        outcome: 'advanced',
                        observations,
                        nextCursor: 'cursor-1',
                        coverage: { complete: true },
                    },
                };
            },
            subscribeSource: async () => ({ dispose() {} }),
            nativeSessionLinks: {
                waitForBackfill: async () => true,
                resolve: async (_source, threads) => ({
                    claims: new Map([...threads].map(([key, { nativeSessionId }]) => [key, {
                        sessionId: `linked-${nativeSessionId}`, externalIdentityTag: `direct:v1:${'a'.repeat(64)}`,
                    }])),
                    failed: false,
                }),
            },
            publishNativeBatch: async (batch) => {
                publishedBatches.push(batch.map(row => ({ ...row })));
                return { acknowledgedCount: batch.length };
            },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });

        try {
            const [source] = await collector.discover();
            derivations.clear();

            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();

            const publishedRows = publishedBatches.flat();
            expect(publishedRows).toHaveLength(totalObs);

            // Verify bit-for-bit parity of derived keys against canonical standalone helpers
            for (let index = 0; index < totalObs; index += 37) {
                const obs = observations[index]!;
                const row = publishedRows[index]!;
                const expectedIdentity = deriveNativeUsageAccountingIdentity({
                    authority,
                    storage: realStorage,
                    agent,
                    sourceKey,
                    nativeSessionId: obs.nativeSessionId,
                    inferenceId: obs.inferenceId,
                });
                const expectedOverlap = deriveNativeUsageOverlapIdentity({
                    authority,
                    storage: realStorage,
                    agent,
                    nativeSessionId: obs.nativeSessionId,
                    inferenceId: obs.inferenceId,
                });
                expect(row.subject.sourceRootKey).toBe(expectedIdentity.sourceRootKey);
                expect(row.subject.nativeSessionKey).toBe(expectedIdentity.nativeSessionKey);
                expect(row.externalKey).toBe(expectedIdentity.externalKey);
                expect(row.nativeSessionLink).toEqual({
                    sessionId: `linked-${obs.nativeSessionId}`,
                    externalIdentityTag: `direct:v1:${'a'.repeat(64)}`,
                });
                expect(row.accounting).toMatchObject({
                    ...expectedOverlap,
                    inferenceKey: expectedIdentity.externalKey,
                });
            }

            expect(derivations.get('inference')).toBe(totalObs);
            expect(derivations.get('overlap-response')).toBe(totalObs);
            expect(derivations.get('overlap-session')).toBe(sessionCount);
            // Index membership and wire subjects each derive one key per distinct Session on this page.
            expect(derivations.get('session')).toBeLessThanOrEqual(sessionCount * 2);
            // Each distinct link is indexed on capture, looked up for this page, and saved before send.
            expect(derivations.get('capture_link')).toBeLessThanOrEqual(sessionCount * 3);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
