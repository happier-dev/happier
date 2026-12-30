import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as catalog from '@/agents/catalog/catalog';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import {
    createSessionOwnerMetadataV1,
    projectSessionOwnerCompatibilityViewV1,
    projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import { buildResumeSessionBaseOptionsFromSession } from './resumeSessionBase';
import { buildResumeHappySessionRpcParams } from './resumeSessionPayload';

const CODEX_AGENT_TARGET = {
    kind: 'agent',
    identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
} as const;
const CLAUDE_AGENT_TARGET = {
    kind: 'agent',
    identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
} as const;
const EXTERNAL_AGENT_IDENTITY = {
    pluginId: 'acme.lifecycle',
    localId: 'acme-lifecycle',
} as const;
const EXTERNAL_AGENT_ID = `${EXTERNAL_AGENT_IDENTITY.pluginId}/${EXTERNAL_AGENT_IDENTITY.localId}`;

function externalAgentMetadata(providerSessionId: string) {
    return {
        machineId: 'm1',
        path: '/tmp',
        runtimeDescriptorV1: {
            v: 1,
            agentId: EXTERNAL_AGENT_ID,
            agent: { providerSessionId },
        },
        nativeResumeIdentityV1: { v: 1, vendorResumeId: providerSessionId },
        externalSessionV1: {
            v: 1,
            agentId: EXTERNAL_AGENT_ID,
            machineId: 'm1',
            remoteSessionId: providerSessionId,
            source: { kind: 'pluginTranscript' },
            linkedAtMs: 1,
            qualifiedIdentity: {
                v: 1,
                agent: EXTERNAL_AGENT_IDENTITY,
                source: { kind: 'pluginTranscript', contractVersion: 1 },
            },
        },
    } as const;
}

let storageState: any = {
    sessions: {},
    machines: {},
    getProjectForSession: () => null,
};

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        storage: { getState: () => storageState },
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    storageState = {
        sessions: {},
        machines: {},
        getProjectForSession: () => null,
    };
});

function setCanonicalSessionTarget(machineId: string, path: string): void {
    storageState = {
        sessions: {
            s1: {
                active: false,
                updatedAt: 10,
                metadata: { machineId, path, homeDir: '/Users/test', host: 'host.local' },
            },
        },
        machines: {
            [machineId]: {
                id: machineId,
                active: true,
                activeAt: 20,
                metadata: { host: 'host.local' },
            },
        },
        getProjectForSession: (sessionId: string) =>
            sessionId === 's1'
                ? {
                    key: {
                        machineId,
                        rootPath: path,
                    },
                }
                : null,
    };
}

beforeEach(() => {
    setCanonicalSessionTarget('m1', '/tmp');
});

/**
 * Configured ACP resume is gated by the current destination catalog's
 * declaration that the backend supports `session/load`.
 */
function resumeOptionsWithLoadCapableBackends(
    backendIds: readonly string[],
): ResumeCapabilityOptions {
    return {
        accountSettings: {},
        acpCatalogSnapshot: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({
            v: 1,
            definitions: backendIds.map((id) => ({
                id,
                name: id,
                title: `Custom ${id}`,
                launch: { kind: 'command' as const, command: 'custom-acp', args: [] },
                env: {},
                capabilities: { supportsLoadSession: true },
                createdAt: 1,
                updatedAt: 2,
            })),
        }) },
    };
}

describe('buildResumeSessionBaseOptionsFromSession', () => {
    const connectedServices = {
        v: 1,
        bindingsByServiceId: {
            'openai-codex': { source: 'connected', selection: 'profile', profileId: 'codex-work' },
        },
    } as const;

    it('builds a resume request for a retained 0.2.29 Goose Session only when its Registry Agent is available', () => {
        const backendId = 'registry-f6f3c5c8f04a-goose';
        const metadata = {
            path: '/tmp',
            host: 'host.local',
            flavor: 'goose',
            acpTransportV1: { v: 1, provider: 'goose' },
            gooseSessionId: '20261229_7',
        };
        const converted = createSessionOwnerMetadataV1({ metadata }, 'stored');
        if (!converted.ok) throw new Error('Goose Session could not be opened');
        const ownerMetadataView = projectSessionOwnerCompatibilityViewV1({
            sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
            ownerMetadata: converted.ownerMetadata,
        });
        const sessions = [
            createSessionFixture({ metadata }),
            createSessionFixture({ metadata: null, metadataLayoutVersion: 1, ownerMetadataView: MetadataSchema.parse(ownerMetadataView) }),
        ];
        for (const session of sessions) {
            expect(buildResumeSessionBaseOptionsFromSession({
                sessionId: 's1',
                session,
                resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['other-backend']),
            })).toBeNull();

            expect(buildResumeSessionBaseOptionsFromSession({
                sessionId: 's1',
                session,
                resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends([backendId]),
            })).toEqual({
                sessionId: 's1',
                machineId: 'm1',
                directory: '/tmp',
                sessionEncryptionMode: 'plain',
                backendTarget: { kind: 'configuredAcpBackend', backendId },
            });
        }
    });

    it('carries the displayed Session mode through the resume wire schema', () => {
        const session = createSessionFixture({ encryptionMode: 'e2ee',
            metadata: { path: '/tmp', host: 'host.local', machineId: 'm1', flavor: 'claude', claudeSessionId: 'previous' } });
        const base = buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1', session, resumeCapabilityOptions: { accountSettings: {} },
        });
        expect(base).not.toBeNull();
        if (!base) return;
        expect(buildResumeHappySessionRpcParams({ sessionId: base.sessionId, machineId: 'm1', directory: '/tmp',
            agentTarget: base.agentTarget, backendTarget: base.backendTarget, sessionEncryptionMode: base.sessionEncryptionMode })).toMatchObject({
            type: 'resume-session', sessionId: 's1', sessionEncryptionMode: 'e2ee',
        });
    });

    it('returns null when session metadata is missing', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: null } as any,
            resumeCapabilityOptions: { accountSettings: {} },
        })).toBeNull();
    });

    it('returns null when the current Agent declaration does not allow resume', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: externalAgentMetadata('external-session-1') } as any,
            resumeCapabilityOptions: {
                currentAgentCapabilities: {
                    agentId: EXTERNAL_AGENT_ID,
                    identity: EXTERNAL_AGENT_IDENTITY,
                    generation: 42,
                    capabilities: {
                        sessions: {
                            open: ['create'],
                            delivery: ['newTurn'],
                            cancel: true,
                        },
                    },
                },
            },
        })).toBeNull();
    });

    it('builds fresh-spawn continuation options WITHOUT a vendor resume id for a pre-start death (QA A-F5)', () => {
        // A session that died before the provider recorded a vendor resume id has no provider
        // context to restore: it must remain continuable by a fresh spawn, not a dead-end.
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: { machineId: 'm1', path: '/tmp', flavor: 'claude' } } as any,
            resumeCapabilityOptions: { accountSettings: {} },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            agentTarget: CLAUDE_AGENT_TARGET,
        });
    });

    it('does not build fresh-spawn options for a replay fork after the replay seed was consumed without a vendor resume id', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'claude',
                    forkV1: {
                        v: 1,
                        parentSessionId: 'parent-session',
                        parentCutoffSeqInclusive: 7,
                        createdAtMs: 1000,
                        strategy: 'replay',
                        providerHint: { providerId: 'claude' },
                    },
                    replaySeedV1: {
                        v: 1,
                        seedText: '',
                        sourceSessionId: 'parent-session',
                        sourceCutoffSeqInclusive: 7,
                        createdAtMs: 1000,
                        appliedToLocalId: 'local-1',
                        appliedAtMs: 2000,
                    },
                },
            } as any,
            resumeCapabilityOptions: { accountSettings: {} },
        })).toBeNull();
    });

    it('returns base options when vendor resume is allowed and present', () => {
        setCanonicalSessionTarget('m1', '/tmp');
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: { machineId: 'm1', path: '/tmp', flavor: 'openai', codexSessionId: 'x1', connectedServices, connectedServicesUpdatedAt: 2468 } } as any,
            resumeCapabilityOptions: { accountSettings: { codexBackendMode: 'acp' } },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            agentTarget: CODEX_AGENT_TARGET,
            resume: 'x1',
            connectedServices,
            connectedServicesUpdatedAt: 2468,
        });
    });

    it('includes persisted connected services and freshness when resuming a configured ACP backend', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'acp:custom-claude',
                    acpConfiguredBackendV1: { backendId: 'custom-claude' },
                    connectedServices,
                    connectedServicesUpdatedAt: 1357,
                },
            } as any,
            resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['custom-claude']),
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            backendTarget: { kind: 'configuredAcpBackend', backendId: 'custom-claude' },
            connectedServices,
            connectedServicesUpdatedAt: 1357,
        });
    });

    it('does not use raw metadata as a live resume target when canonical reachability is unavailable', () => {
        storageState = {
            sessions: {},
            machines: {},
            getProjectForSession: () => null,
        };
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: { machineId: 'm-stale', path: '/tmp/stale', flavor: 'openai', codexSessionId: 'x1' } } as any,
            resumeCapabilityOptions: { accountSettings: { codexBackendMode: 'acp' } },
        })).toBeNull();
    });

    it('prefers a resolved resume target override over stale session metadata', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: { machineId: 'm-stale', path: '/tmp/stale', flavor: 'openai', codexSessionId: 'x1' } } as any,
            resumeCapabilityOptions: { accountSettings: { codexBackendMode: 'acp' } },
            resumeTargetOverride: {
                machineId: 'm-target',
                directory: '/tmp/target ',
            },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm-target',
            directory: '/tmp/target ',
            agentTarget: CODEX_AGENT_TARGET,
            resume: 'x1',
        });
    });

    it('uses the canonical reachable target when no explicit override is provided', () => {
        storageState = {
            sessions: {
                s1: {
                    active: false,
                    updatedAt: 10,
                    metadata: {
                        machineId: 'm-stale',
                        path: '/tmp/stale',
                        homeDir: '/Users/test',
                        host: 'stale.local',
                    },
                },
            },
            machines: {
                'm-stale': {
                    id: 'm-stale',
                    active: false,
                    activeAt: 5,
                    metadata: { host: 'stale.local' },
                    replacedByMachineId: 'm-target',
                    replacedAt: 15,
                },
                'm-target': {
                    id: 'm-target',
                    active: true,
                    activeAt: 20,
                    metadata: { host: 'target.local' },
                },
            },
            getProjectForSession: (sessionId: string) =>
                sessionId === 's1'
                    ? {
                        key: {
                            machineId: 'm-target',
                            rootPath: '/tmp/target',
                        },
                    }
                    : null,
        };

        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: { machineId: 'm-stale', path: '/tmp/stale', flavor: 'openai', codexSessionId: 'x1' } } as any,
            resumeCapabilityOptions: { accountSettings: { codexBackendMode: 'acp' } },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm-target',
            directory: '/tmp/target',
            agentTarget: CODEX_AGENT_TARGET,
            resume: 'x1',
        });
    });

    it('prefers the persisted Codex runtime descriptor over account settings when resuming', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'openai',
                    codexSessionId: 'x1',
                    runtimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        agent: {
                            backendMode: 'appServer',
                            providerSessionId: 'x1',
                        },
                    },
                },
            } as any,
            resumeCapabilityOptions: { accountSettings: { codexBackendMode: 'mcp' } },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            agentTarget: CODEX_AGENT_TARGET,
            resume: 'x1',
            runtimeDescriptorV1: {
                v: 1,
                agentId: 'codex',
                agent: {
                    backendMode: 'appServer',
                    providerSessionId: 'x1',
                },
            },
        });
    });

    it('carries canonical runtimeDescriptorV1 through resume base options and ignores the legacy alias when both are present', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'openai',
                    codexSessionId: 'x1',
                    runtimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        provider: {
                            backendMode: 'appServer',
                            providerSessionId: 'x1',
                        },
                    },
                    agentRuntimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        provider: {
                            backendMode: 'acp',
                            providerSessionId: 'legacy-x1',
                        },
                    },
                },
            } as any,
            resumeCapabilityOptions: { accountSettings: { codexBackendMode: 'mcp' } },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            agentTarget: CODEX_AGENT_TARGET,
            resume: 'x1',
            runtimeDescriptorV1: {
                v: 1,
                agentId: 'codex',
                agent: {
                    backendMode: 'appServer',
                    providerSessionId: 'x1',
                },
            },
        });
    });

    it('builds an external Agent resume from its current declaration and generic runtime descriptor', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    ...externalAgentMetadata('acme-session-1'),
                },
            } as any,
            resumeCapabilityOptions: {
                currentAgentCapabilities: {
                    agentId: EXTERNAL_AGENT_ID,
                    identity: EXTERNAL_AGENT_IDENTITY,
                    generation: 42,
                    capabilities: {
                        sessions: {
                            open: ['create', 'resume', 'fork'],
                            delivery: ['newTurn'],
                            cancel: true,
                        },
                    },
                },
            },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            agentTarget: { kind: 'agent', identity: EXTERNAL_AGENT_IDENTITY },
            resume: 'acme-session-1',
            runtimeDescriptorV1: {
                v: 1,
                agentId: EXTERNAL_AGENT_ID,
                agent: { providerSessionId: 'acme-session-1' },
            },
        });
    });

    it('passes through permission mode overrides', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: { metadata: { machineId: 'm1', path: '/tmp', flavor: 'claude', claudeSessionId: 'c1', claudeTranscriptPath: '/tmp/c1.jsonl' } } as any,
            resumeCapabilityOptions: { accountSettings: {} },
            permissionOverride: { permissionMode: 'plan', permissionModeUpdatedAt: 123 },
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            agentTarget: CLAUDE_AGENT_TARGET,
            resume: 'c1',
            permissionMode: 'plan',
            permissionModeUpdatedAt: 123,
        });
    });

    it('resolves configured ACP sessions to configured backend targets', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'acp:custom-kiro',
                    acpConfiguredBackendV1: {
                        v: 1,
                        updatedAt: 123,
                        backendId: 'custom-backend',
                        title: 'Custom Kiro',
                    },
                },
            } as any,
            resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['custom-backend', 'custom-kiro']),
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            backendTarget: { kind: 'configuredAcpBackend', backendId: 'custom-backend' },
        });
    });

    it('infers configured ACP backend id from the flavor when metadata backend id is missing', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'acp:custom-kiro',
                },
            } as any,
            resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['custom-kiro']),
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            backendTarget: { kind: 'configuredAcpBackend', backendId: 'custom-kiro' },
        });
    });

    it('infers configured ACP backend id from the flavor when metadata backend id is blank', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'acp:custom-kiro',
                    acpConfiguredBackendV1: {
                        v: 1,
                        updatedAt: 123,
                        backendId: '   ',
                        title: 'Custom Kiro',
                    },
                },
            } as any,
            resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['custom-kiro']),
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            backendTarget: { kind: 'configuredAcpBackend', backendId: 'custom-kiro' },
        });
    });

    it('resumes configured ACP sessions even when built-in agent resolution is unavailable', () => {
        const actualResolveAgentIdFromFlavor = catalog.resolveAgentIdFromFlavor;
        vi.spyOn(catalog, 'resolveAgentIdFromFlavor').mockImplementation(flavor =>
            flavor === 'acp:custom-kiro' ? null : actualResolveAgentIdFromFlavor(flavor),
        );

        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'acp:custom-kiro',
                    acpConfiguredBackendV1: {
                        v: 1,
                        updatedAt: 123,
                        backendId: 'custom-backend',
                        title: 'Custom Kiro',
                    },
                },
            } as any,
            resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['custom-backend', 'custom-kiro']),
        })).toEqual({
            sessionId: 's1',
            machineId: 'm1',
            directory: '/tmp',
            backendTarget: { kind: 'configuredAcpBackend', backendId: 'custom-backend' },
        });
    });

    it('fails closed for ACP flavors when the preset id cannot be derived', () => {
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: {
                metadata: {
                    machineId: 'm1',
                    path: '/tmp',
                    flavor: 'acp:',
                },
            } as any,
            resumeCapabilityOptions: { accountSettings: {} },
        })).toBeNull();
    });

    it('fails closed when the configured ACP backend does not declare load-session support', () => {
        const configuredSession = {
            metadata: {
                machineId: 'm1',
                path: '/tmp',
                flavor: 'acp:custom-kiro',
                acpConfiguredBackendV1: {
                    v: 1,
                    updatedAt: 123,
                    backendId: 'custom-backend',
                    title: 'Custom Kiro',
                },
            },
        } as any;

        // Undeclared backend: the Account catalog knows nothing about it.
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: configuredSession,
            resumeCapabilityOptions: resumeOptionsWithLoadCapableBackends(['custom-kiro']),
        })).toBeNull();

        // Declared, but explicitly without `session/load` support.
        expect(buildResumeSessionBaseOptionsFromSession({
            sessionId: 's1',
            session: configuredSession,
            resumeCapabilityOptions: {
                accountSettings: {},
                acpCatalogSnapshot: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({
                        v: 1,
                        definitions: [{
                            id: 'custom-backend',
                            name: 'custom-backend',
                            title: 'Custom Kiro',
                            launch: { kind: 'command' as const, command: 'custom-acp', args: [] },
                            env: {},
                            capabilities: { supportsLoadSession: false },
                            createdAt: 1,
                            updatedAt: 2,
                        }],
                }) },
            },
        })).toBeNull();
    });
});
