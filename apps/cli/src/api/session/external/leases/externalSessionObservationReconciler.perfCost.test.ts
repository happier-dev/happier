import { describe, expect, it, vi } from 'vitest';

import {
    createExternalSessionObservationReconciler,
    type ExternalSessionObservationLinkIdentity,
    type ExternalSessionObservationResourceIdentity,
} from './createExternalSessionObservationReconciler';
import { createExternalSessionObservationProjection } from './createExternalSessionObservationProjection';

describe('External Session live-tailing observation reconciler cost contracts', () => {
    it('reconciles observation_evidence only for the 1 changed link (not all 50 sibling links) on a known-file write', async () => {
        const SESSION_COUNT = 50;
        const resource: ExternalSessionObservationResourceIdentity = {
            pluginId: 'happier.claude',
            agentLocalId: 'claude',
            occurrenceId: 'occ-1',
            resourceKey: 'claude:home',
        };
        const fileCallbacks = new Map<string, (file: string) => void>();
        const evidenceLinkCounts: number[] = [];
        const descriptorLinkCounts: number[] = [];

        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => ({ dispose: () => {} }),
            watchFile: (file, onChange) => {
                fileCallbacks.set(file, onChange);
                return () => { fileCallbacks.delete(file); };
            },
            watchTopologyDirectory: () => () => {},
            reconcileResource: async (input) => {
                if (input.purpose === 'resource_descriptors') {
                    descriptorLinkCounts.push(input.links.length);
                    return {
                        purpose: 'resource_descriptors',
                        outcomes: input.links.map((link) => ({
                            kind: 'described' as const,
                            descriptor: {
                                resourceKey: resource.resourceKey,
                                linkKey: link.linkKey,
                                changeObservation: 'watch_file_changes' as const,
                                watchFileChanges: {
                                    files: [`/tmp/claude/${link.linkKey}.jsonl`],
                                    topologyDirectories: ['/tmp/claude'],
                                },
                            },
                        })),
                    };
                }
                evidenceLinkCounts.push(input.links.length);
                return {
                    purpose: 'observation_evidence',
                    outcomes: input.links.map((link) => ({
                        linkKey: link.linkKey,
                        facts: [],
                    })),
                };
            },
        });

        try {
            // Attach 50 watched sessions on the same shared resource (e.g. visible/passive sessions).
            for (let index = 0; index < SESSION_COUNT; index += 1) {
                const linkKey = `native-${index}`;
                const link: ExternalSessionObservationLinkIdentity = {
                    sessionId: `session-${index}`,
                    linkGeneration: 'gen-1',
                    linkKey,
                    linkedSource: {
                        source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                        remoteSessionId: linkKey,
                        linkData: {},
                    },
                    changeObservation: 'watch_file_changes',
                    watchFileChanges: {
                        files: [`/tmp/claude/${linkKey}.jsonl`],
                        topologyDirectories: ['/tmp/claude'],
                    },
                };
                await reconciler.reconcileLink({
                    resource,
                    link,
                    demand: {
                        passiveEvent: true,
                        persistedPolicy: false,
                        fallbackDemand: true,
                        transcriptDemand: index === 0,
                    },
                    onFacts: () => {},
                });
            }

            // Simulate 5 streaming writes to session-0's known JSONL file.
            const triggerSession0 = fileCallbacks.get('/tmp/claude/native-0.jsonl');
            expect(triggerSession0).toBeDefined();
            for (let write = 0; write < 5; write += 1) {
                triggerSession0!('/tmp/claude/native-0.jsonl');
                await vi.waitFor(() => expect(evidenceLinkCounts.length).toBeGreaterThanOrEqual(write + 1));
            }

            expect(descriptorLinkCounts).toEqual([1, 1, 1, 1, 1]);
            // Cost contract: each known-file write reconciles evidence ONLY for the 1 affected link,
            // NOT all 50 links (50x reduction: 5 link evaluations instead of 250!).
            expect(evidenceLinkCounts).toEqual([1, 1, 1, 1, 1]);
        } finally {
            await reconciler.dispose();
        }
    });

    it('coalesces watcher reconciliation to 1 pass when 50 links are redescribed together', async () => {
        const SESSION_COUNT = 50;
        const resource: ExternalSessionObservationResourceIdentity = {
            pluginId: 'happier.claude',
            agentLocalId: 'claude',
            occurrenceId: 'occ-1',
            resourceKey: 'claude:home',
        };
        let topologyAttachCount = 0;
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => ({ dispose: () => {} }),
            watchFile: () => () => {},
            watchTopologyDirectory: () => {
                topologyAttachCount += 1;
                return () => {};
            },
            reconcileResource: async (input) => {
                if (input.purpose === 'resource_descriptors') {
                    return {
                        purpose: 'resource_descriptors',
                        outcomes: input.links.map((link) => ({
                            kind: 'described' as const,
                            descriptor: {
                                resourceKey: resource.resourceKey,
                                linkKey: link.linkKey,
                                changeObservation: 'watch_file_changes' as const,
                                watchFileChanges: {
                                    files: [`/tmp/claude/${link.linkKey}.jsonl`],
                                    topologyDirectories: [`/tmp/claude/dir-${link.linkKey}`],
                                },
                            },
                        })),
                    };
                }
                return { purpose: 'observation_evidence', outcomes: [] };
            },
        });

        try {
            // Attach 50 grouping-only links concurrently (initial redescription joins one batch).
            await Promise.all(Array.from({ length: SESSION_COUNT }, (_, index) => {
                const linkKey = `native-${index}`;
                return reconciler.reconcileLink({
                    resource,
                    link: {
                        sessionId: `session-${index}`,
                        linkGeneration: 'gen-1',
                        linkKey,
                        linkedSource: {
                            source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                            remoteSessionId: linkKey,
                            linkData: {},
                        },
                    },
                    demand: {
                        passiveEvent: true,
                        persistedPolicy: false,
                        fallbackDemand: false,
                    },
                    onFacts: () => {},
                    awaitObserverAdmission: true,
                });
            }));

            // Cost contract: coalescing redescription attaches each of the 50 unique directories ONCE
            // (50 attaches total) instead of tearing down and re-attaching 1+2+3+...+50 = 1,275 times!
            expect(topologyAttachCount).toBe(SESSION_COUNT);
        } finally {
            await reconciler.dispose();
        }
    });

    it('coalesces expiry timer scheduling in reconcileFallbackDemandBatch instead of rescheduling N times', async () => {
        const SESSION_COUNT = 50;
        let setTimerCalls = 0;
        let clearTimerCalls = 0;
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => ({ dispose: () => {} }),
            reconcileResource: async (input) => ({
                purpose: 'observation_evidence',
                outcomes: input.links.map((link) => ({
                    linkKey: link.linkKey,
                    facts: [{
                        kind: 'turn_phase' as const,
                        evidenceClass: 'agent_native' as const,
                        value: 'working' as const,
                        observedAtMs: 1_000,
                        expiresAtMs: 60_000,
                    }],
                })),
            }),
        });
        const projection = createExternalSessionObservationProjection({
            reconciler,
            publishField: async () => {},
            now: () => 1_000,
            setTimer: ((cb: () => void, ms?: number) => {
                setTimerCalls += 1;
                return setTimeout(cb, ms);
            }) as typeof setTimeout,
            clearTimer: ((timer: ReturnType<typeof setTimeout>) => {
                clearTimerCalls += 1;
                clearTimeout(timer);
            }) as typeof clearTimeout,
        });

        try {
            await projection.reconcileFallbackDemandBatch(
                Array.from({ length: SESSION_COUNT }, (_, index) => ({
                    sessionId: `session-${index}`,
                    linkGeneration: 'gen-1',
                    demanded: true,
                    resolved: {
                        resource: {
                            pluginId: 'happier.claude',
                            agentLocalId: 'claude',
                            occurrenceId: 'occ-1',
                            resourceKey: 'claude:home',
                        },
                        link: {
                            sessionId: `session-${index}`,
                            linkGeneration: 'gen-1',
                            linkKey: `native-${index}`,
                            linkedSource: {
                                source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                                remoteSessionId: `native-${index}`,
                                linkData: {},
                            },
                            changeObservation: 'reconcile_only',
                        },
                        target: {
                            qualifiedLinkIdentity: {
                                v: 1,
                                agent: { pluginId: 'happier.claude', localId: 'claude' },
                                source: { kind: 'claudeConfig', contractVersion: 1 },
                            },
                            linkGeneration: 'gen-1',
                        },
                    },
                })),
            );

            // Cost contract: all 50 links share the same earliest expiry deadline (60_000) ->
            // schedule the timer ONCE, NOT 50x clearTimeout + 50x setTimeout!
            expect(setTimerCalls).toBe(1);
            expect(clearTimerCalls).toBe(0);
        } finally {
            await projection.dispose();
        }
    });
});
