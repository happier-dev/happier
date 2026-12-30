import { describe, expect, it, vi } from 'vitest';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import {
    readAgentControllerWorkspaceSupport,
    readCurrentProjectedAgentCapabilities,
    readAgentSessionCompactionAvailability,
    readAgentSessionUsageLimitRecoveryOperations,
    supportsAgentLifecycleCapability,
    supportsCurrentProjectedAgentConversationRollback,
    supportsCurrentProjectedAgentSessionOpen,
    supportsCurrentProjectedAgentSurface,
} from './currentAgentCapabilities';

const projection = {
    generation: 42,
    agentsById: {
        codex: {
            id: 'codex',
            identity: { pluginId: 'codex', localId: 'codex' },
            capabilities: {
                surfaces: ['terminal'],
                sessions: {
                    open: ['create', 'resume', 'fork'],
                    delivery: ['newTurn', 'steer'],
                    cancel: true,
                    conversationRollback: true,
                    usageLimitRecovery: {
                        active: ['checkNow', 'consumeResetCredit'],
                        inactive: ['checkNow', 'consumeResetCredit'],
                    },
                },
            },
        },
        claude: {
            id: 'claude',
            identity: { pluginId: 'claude', localId: 'claude' },
            capabilities: {
                surfaces: ['terminal'],
                sessions: {
                    open: ['create', 'resume'],
                    delivery: ['newTurn', 'steer', 'followUp'],
                    cancel: true,
                    controllerWorkspace: true,
                },
            },
        },
        opencode: {
            id: 'opencode',
            identity: { pluginId: 'opencode', localId: 'opencode' },
            capabilities: {
                sessions: {
                    open: ['create', 'resume', 'fork'],
                    delivery: ['newTurn', 'steer'],
                    cancel: true,
                },
            },
        },
        'acme-lifecycle': {
            id: 'acme-lifecycle',
            identity: { pluginId: 'acme.lifecycle', localId: 'acme-lifecycle' },
            capabilities: {
                surfaces: ['terminal'],
                sessions: {
                    open: ['create', 'resume', 'fork'],
                    delivery: ['newTurn', 'steer', 'followUp'],
                    cancel: true,
                    conversationRollback: true,
                    usageLimitRecovery: {
                        active: ['checkNow'],
                        inactive: ['checkNow', 'consumeResetCredit'],
                    },
                },
            },
        },
    },
} as const;

describe('readCurrentProjectedAgentCapabilities', () => {
    it('projects compact availability from the declaration and opened runtime through the shared owner', () => {
        const currentAgentCapabilities = {
            agentId: 'external/agent', identity: { pluginId: 'external', localId: 'agent' }, generation: 1,
            capabilities: { sessions: { open: ['create'] as ['create'], delivery: ['newTurn'] as ['newTurn'],
                cancel: true, compaction: { events: true as const, manual: true as const } } },
        };
        const query = { agentId: 'external/agent', currentAgentCapabilities };
        expect(readAgentSessionCompactionAvailability(query)).toEqual({ status: 'supported' });
        expect(supportsAgentLifecycleCapability({ ...query, capability: 'session.compact' })).toBe(true);
        const opened = { ...query, metadata: { agentRuntimeCapabilitiesV1: { sessionCapabilities: {} } } };
        expect(readAgentSessionCompactionAvailability(opened)).toMatchObject({ status: 'unsupported' });
        expect(supportsAgentLifecycleCapability({ ...opened, capability: 'session.compact' })).toBe(false);
        expect(readAgentSessionCompactionAvailability({ agentId: 'external/agent' })).toEqual({ status: 'unknown' });
    });
    it('exposes one exact normalized declaration and its Protocol-owned predicates', () => {
        const current = readCurrentProjectedAgentCapabilities({
            projection: projection as any,
            agentId: 'acme-lifecycle',
        });

        expect(current).toMatchObject({
            agentId: 'acme-lifecycle',
            identity: { pluginId: 'acme.lifecycle', localId: 'acme-lifecycle' },
            generation: 42,
        });
        expect(supportsCurrentProjectedAgentSessionOpen(current, 'resume')).toBe(true);
        expect(supportsCurrentProjectedAgentConversationRollback(current)).toBe(true);
        expect(supportsCurrentProjectedAgentSurface(current, 'terminal')).toBe(true);
    });

    it('fails closed for an unknown, mismatched, or presentation-only entry', () => {
        expect(readCurrentProjectedAgentCapabilities({
            projection: projection as any,
            agentId: 'unknown-agent',
        })).toBeNull();
        expect(readCurrentProjectedAgentCapabilities({
            projection: {
                ...projection,
                agentsById: {
                    'acme-lifecycle': {
                        ...projection.agentsById['acme-lifecycle'],
                        id: 'presentation-fallback',
                    },
                },
            } as any,
            agentId: 'acme-lifecycle',
        })).toBeNull();
        expect(readCurrentProjectedAgentCapabilities({
            projection: {
                ...projection,
                agentsById: {
                    'acme-lifecycle': {
                        id: 'acme-lifecycle',
                        identity: projection.agentsById['acme-lifecycle'].identity,
                    },
                },
            } as any,
            agentId: 'acme-lifecycle',
        })).toBeNull();
    });
});

describe('readAgentControllerWorkspaceSupport', () => {
    it('answers from the ready projection: declared, not declared, or not yet known', () => {
        expect(readAgentControllerWorkspaceSupport({ projection: projection as any, agentId: 'claude' })).toBe('available');
        expect(readAgentControllerWorkspaceSupport({ projection: projection as any, agentId: 'codex' })).toBe('unavailable');
        // A ready projection without the Agent declares nothing for it.
        expect(readAgentControllerWorkspaceSupport({ projection: projection as any, agentId: 'missing' })).toBe('unavailable');
        // Callers pass no projection until it is ready: the choice stays as requested.
        expect(readAgentControllerWorkspaceSupport({ projection: null, agentId: 'claude' })).toBe('unknown');
    });

    it('is unavailable on a Machine that runs Sessions in a sandbox', () => {
        const read = (sessions: 'sandbox' | 'directly') => readAgentControllerWorkspaceSupport({
            projection: projection as any, agentId: 'claude', machineMetadata: { isolationPolicyV1: {
                configuredSandboxes: { box: { provisioner: { pluginId: 'example.sandbox', localId: 'box' }, presetId: 'preset' } },
                workKinds: { sessions: sessions === 'sandbox'
                    ? { kind: 'sandbox', configuredSandboxId: 'box', lifecycle: 'fresh' } : { kind: 'directly' },
                botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } },
            } },
        });
        expect(read('sandbox')).toBe('unavailable');
        expect(read('directly')).toBe('available');
    });
});

describe('readAgentSessionUsageLimitRecoveryOperations', () => {
    const serviceId = 'happier.agent.claude/claude-subscription';
    it('exposes the exact recovery kinds for the matching Agent and Session activity', () => {
        const read = (agentId: string) => readCurrentProjectedAgentCapabilities({
            projection: projection as any,
            agentId,
        });
        const native = { agentId: 'codex', currentAgentCapabilities: read('codex') };
        const external = { agentId: 'acme-lifecycle', currentAgentCapabilities: read('acme-lifecycle') };
        expect(readAgentSessionUsageLimitRecoveryOperations({ ...native, sessionActive: true })).toEqual(['checkNow']);
        expect(readAgentSessionUsageLimitRecoveryOperations({ ...external, sessionActive: true })).toEqual(['checkNow']);
        expect(readAgentSessionUsageLimitRecoveryOperations({ ...external, sessionActive: false })).toEqual(['checkNow']);
        expect(readAgentSessionUsageLimitRecoveryOperations({ ...external, agentId: 'codex', sessionActive: true })).toEqual([]);
        expect(readAgentSessionUsageLimitRecoveryOperations({
            agentId: 'claude',
            currentAgentCapabilities: read('claude'),
            sessionActive: true,
            metadata: {
                agentRuntimeCapabilitiesV1: { sessionCapabilities: { usageLimitRecovery: { checkNow: 'supported' } } },
            },
        })).toEqual([]);
        expect(readAgentSessionUsageLimitRecoveryOperations({
            ...native,
            sessionActive: true,
            metadata: {
                agentRuntimeCapabilitiesV1: { sessionCapabilities: { usageLimitRecovery: { checkNow: 'unsupported' } } },
            },
        })).toEqual(['checkNow']);
    });

    it.each([
        ['one connected account waits', {}, ['checkNow']],
        ['the wait has ended', { status: 'cancelled' }, []],
        ['no daemon owns the wait', { runtimeAuthRecoveryAttemptId: undefined }, []],
        ['a connected-account pool waits', { selectedAuth: { kind: 'group', serviceId, groupId: 'team', profileId: 'work' } }, ['checkNow']],
    ])('offers Check now without an Agent declaration only while a daemon wait can be checked: %s', (_name, wait, operations) => {
        const query = {
            agentId: 'claude', sessionActive: false,
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({ projection: projection as any, agentId: 'claude' }),
            metadata: { sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', resumePromptMode: 'standard',
                issueFingerprint: 'usage-limit:claude:turn', armedAtMs: 1, runtimeAuthRecoveryAttemptId: 'attempt', resetAtMs: 5, nextCheckAtMs: 5,
                attemptCount: 0, maxAttempts: 0, lastProbeError: null, selectedAuth: { kind: 'profile', serviceId, profileId: 'work' }, ...wait } },
        };
        const storedAdmission = vi.spyOn(createStoredReadSchema(SessionUsageLimitRecoveryV1Schema)._zod, 'run');
        const strictAdmission = vi.spyOn(SessionUsageLimitRecoveryV1Schema._zod, 'run');
        try {
            expect(readAgentSessionUsageLimitRecoveryOperations(query)).toEqual(operations);
            expect(strictAdmission).toHaveBeenCalledTimes(1);
            expect(storedAdmission).toHaveBeenCalledTimes(0);
        } finally {
            strictAdmission.mockRestore();
            storedAdmission.mockRestore();
        }
    });

    it.each([
        ['one account', { serviceId, profileId: 'work', groupId: null }, 'attempt', ['checkNow']],
        ['a pool', { serviceId, profileId: 'work', groupId: 'team' }, 'attempt', ['checkNow']],
        ['no daemon wait', { serviceId, profileId: 'work', groupId: null }, undefined, []],
    ])('reads the same answer for a guest from the shared wait and the limit they already see: %s', (_name, connectedService, runtimeAuthRecoveryAttemptId, operations) => {
        expect(readAgentSessionUsageLimitRecoveryOperations({
            agentId: 'claude', sessionActive: true, currentAgentCapabilities: null,
            metadata: { usageLimitWaitV1: { status: 'waiting', issueFingerprint: 'usage-limit:claude:turn', armedAtMs: 1,
                resetAtMs: 5, nextCheckAtMs: 5, attemptCount: 0, runtimeAuthRecoveryAttemptId } },
            limitedAccount: connectedService,
        })).toEqual(operations);
    });

    it('offers a declared reset-credit spend only where the opened Session publishes support', () => {
        const query = (agentId: string, sessionActive: boolean, consumeResetCredit?: string) => ({
            agentId,
            sessionActive,
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({ projection: projection as any, agentId }),
            metadata: { agentRuntimeCapabilitiesV1: { sessionCapabilities: {
                usageLimitRecovery: { checkNow: 'supported', ...(consumeResetCredit ? { consumeResetCredit } : {}) },
            } } },
        });
        // Codex and a second Agent declare the operation; each Session's publication decides, in both activities.
        for (const sessionActive of [true, false]) {
            expect(readAgentSessionUsageLimitRecoveryOperations(query('codex', sessionActive, 'supported')))
                .toEqual(['checkNow', 'consumeResetCredit']);
            expect(readAgentSessionUsageLimitRecoveryOperations(query('codex', sessionActive, 'unsupported'))).toEqual(['checkNow']);
            expect(readAgentSessionUsageLimitRecoveryOperations(query('codex', sessionActive))).toEqual(['checkNow']);
        }
        expect(readAgentSessionUsageLimitRecoveryOperations(query('acme-lifecycle', false, 'supported')))
            .toEqual(['checkNow', 'consumeResetCredit']);
        expect(readAgentSessionUsageLimitRecoveryOperations(query('acme-lifecycle', false, 'unsupported'))).toEqual(['checkNow']);
        // A publication cannot add an operation the Agent did not declare for that activity.
        expect(readAgentSessionUsageLimitRecoveryOperations(query('acme-lifecycle', true, 'supported'))).toEqual(['checkNow']);
    });
});

describe('supportsAgentLifecycleCapability', () => {
    it('reads usage reporting from either provenance and honors the opened runtime declaration', () => {
        for (const agentId of ['codex', 'acme-lifecycle']) {
            const currentAgentCapabilities = {
                agentId,
                identity: { pluginId: 'reporting-agent', localId: agentId },
                generation: 42,
                capabilities: { sessions: {
                    open: ['create'] as ['create'], delivery: ['newTurn'] as ['newTurn'], cancel: true,
                    usageReporting: true as const,
                } },
            };
            const query = { agentId, capability: 'usageReporting' as const, currentAgentCapabilities };
            expect(supportsAgentLifecycleCapability(query)).toBe(true);
            expect(supportsAgentLifecycleCapability({ ...query, metadata: {
                agentRuntimeCapabilitiesV1: { sessionCapabilities: { usageReporting: 'unsupported' } },
            } })).toBe(false);
        }
        expect(supportsAgentLifecycleCapability({ agentId: 'codex', capability: 'usageReporting' })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex', capability: 'usageReporting', metadata: {
                agentRuntimeCapabilitiesV1: { sessionCapabilities: { usageReporting: 'supported' } },
            },
        })).toBe(false);
    });

    const externalAgent = readCurrentProjectedAgentCapabilities({
        projection: projection as any,
        agentId: 'acme-lifecycle',
    });

    it('answers bundled and external Agents from the same exact V2 projection', () => {
        const currentCodex = readCurrentProjectedAgentCapabilities({
            projection: projection as any,
            agentId: 'codex',
        });
        const currentClaude = readCurrentProjectedAgentCapabilities({
            projection: projection as any,
            agentId: 'claude',
        });
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex',
            capability: 'sessionFork.conversation',
            metadata: {},
            currentAgentCapabilities: currentCodex,
        })).toBe(true);
        expect(supportsAgentLifecycleCapability({
            agentId: 'claude',
            capability: 'sessionRollback.conversation',
            metadata: {},
            currentAgentCapabilities: currentClaude,
        })).toBe(false);

        // External: the same question, answered from its exact V2 declaration.
        expect(supportsAgentLifecycleCapability({
            agentId: 'acme-lifecycle',
            capability: 'sessionFork.conversation',
            metadata: {},
            currentAgentCapabilities: externalAgent,
        })).toBe(true);
        expect(supportsAgentLifecycleCapability({
            agentId: 'acme-lifecycle',
            capability: 'sessionRollback.conversation',
            metadata: {},
            currentAgentCapabilities: externalAgent,
        })).toBe(true);
    });

    it('refines either origin with the exact Session runtime capability publication', () => {
        const currentCodex = readCurrentProjectedAgentCapabilities({
            projection: projection as any,
            agentId: 'codex',
        });
        const acpSessionMetadata = {
            runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { opaqueMode: 'private' } },
            agentRuntimeCapabilitiesV1: {
                sessionCapabilities: {
                    sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
                    sessionRollback: { conversation: 'unsupported' },
                },
            },
        };
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex',
            capability: 'sessionFork.conversation',
            metadata: acpSessionMetadata,
            currentAgentCapabilities: currentCodex,
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex',
            capability: 'sessionRollback.conversation',
            metadata: acpSessionMetadata,
            currentAgentCapabilities: currentCodex,
        })).toBe(false);
    });

    it('reads the terminal surface for bundled and external Agents through the same question', () => {
        expect(supportsAgentLifecycleCapability({
            agentId: 'opencode',
            capability: 'surface.terminal',
            metadata: { opencodeBackendMode: 'acp' },
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'opencode',
            }),
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex',
            capability: 'surface.terminal',
            metadata: {
                agentRuntimeCapabilitiesV1: {
                    sessionCapabilities: {},
                    localControl: { supported: false },
                },
            },
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'codex',
            }),
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'acme-lifecycle',
            capability: 'surface.terminal',
            metadata: {},
            currentAgentCapabilities: externalAgent,
        })).toBe(true);
    });

    it('fails closed for an external Agent whose current declaration is absent or belongs to another Agent', () => {
        expect(supportsAgentLifecycleCapability({
            agentId: 'acme-lifecycle',
            capability: 'sessionFork.conversation',
            metadata: {},
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'other-external',
            capability: 'surface.terminal',
            metadata: {},
            currentAgentCapabilities: externalAgent,
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: null,
            capability: 'sessionRollback.conversation',
            metadata: {},
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'acme-lifecycle',
            capability: 'sessionFork.conversation',
            metadata: {
                runtimeDescriptorV1: {
                    v: 1,
                    agentId: 'different-agent',
                    agent: {},
                },
                agentRuntimeCapabilitiesV1: {
                    sessionCapabilities: {
                        sessionFork: { conversation: 'supported' },
                    },
                },
            },
            currentAgentCapabilities: externalAgent,
        })).toBe(false);
    });
});

describe('supportsAgentLifecycleCapability runtime-kind refinement', () => {
    it('reads current Session capability and terminal facts from the live runtime publication', () => {
        const currentAcpMetadata = {
            runtimeDescriptorV1: {
                v: 1,
                agentId: 'opencode',
                agent: { privatelyOwnedMode: 'acp' },
            },
            agentRuntimeCapabilitiesV1: {
                sessionCapabilities: {
                    sessionFork: { fromMessage: 'unsupported' },
                },
                localControl: null,
            },
        };
        expect(supportsAgentLifecycleCapability({
            agentId: 'opencode',
            capability: 'sessionFork.fromMessage',
            metadata: currentAcpMetadata,
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'opencode',
            }),
        })).toBe(false);
        expect(supportsAgentLifecycleCapability({
            agentId: 'opencode',
            capability: 'surface.terminal',
            metadata: currentAcpMetadata,
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'opencode',
            }),
        })).toBe(false);

        // With no concrete Session runtime fact, both origins use their exact
        // projected declaration; generic UI does not interpret Agent settings.
        expect(supportsAgentLifecycleCapability({
            agentId: 'opencode',
            capability: 'surface.terminal',
            metadata: {},
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'opencode',
            }),
        })).toBe(false);
    });

    it('keeps conversation fork and from-message fork distinct for a bundled Agent', () => {
        // A V2 declaration only carries a coarse `open: ['fork']`. Codex forks the
        // conversation but cannot fork from a message, so collapsing both
        // questions onto that one entry would advertise a route Codex refuses.
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex',
            capability: 'sessionFork.conversation',
            metadata: {},
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'codex',
            }),
        })).toBe(true);
        expect(supportsAgentLifecycleCapability({
            agentId: 'codex',
            capability: 'sessionFork.fromMessage',
            metadata: {},
            currentAgentCapabilities: readCurrentProjectedAgentCapabilities({
                projection: projection as any,
                agentId: 'codex',
            }),
        })).toBe(false);
    });
});
