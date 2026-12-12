import { describe, expect, it } from 'vitest';

import { buildNewSessionTempDataFromSessionConfiguration } from './sessionConfigurationSeed';

describe('sessionConfigurationSeed', () => {
    it('uses the linked workspace for a legacy empty path only on its machine', () => {
        const session = {
            id: 'legacy-linked',
            encryptionMode: 'plain' as const,
            metadata: {
                path: '',
                homeDir: '/home/user',
                host: 'source.local',
                flavor: 'claude',
                sessionWorkspaceLocationV1: {
                    v: 1 as const,
                    machineId: 'original',
                    agentPath: '/agent/repo',
                    machinePath: '/workspace/repo',
                },
            },
        };

        expect(buildNewSessionTempDataFromSessionConfiguration({ session, machineId: 'original' }).directory)
            .toBe('/workspace/repo');
        expect(buildNewSessionTempDataFromSessionConfiguration({ session, machineId: 'replacement' }).directory)
            .toBe('/home/user');
        expect(buildNewSessionTempDataFromSessionConfiguration({
            session: { ...session, metadata: { ...session.metadata, path: ' /agent/repo ' } },
            machineId: 'original',
        }).directory).toBe('/workspace/repo');
    });

    it('builds a promptless new-session seed from an existing session configuration', () => {
        const tempData = buildNewSessionTempDataFromSessionConfiguration({
            session: {
                id: 'session-1',
                encryptionMode: 'plain',
                metadata: {
                    path: '/workspace/source',
                    homeDir: '/workspace',
                    host: 'source.local',
                    flavor: 'codex',
                    profileId: 'profile-1',
                    transcriptStorage: 'direct',
                    codexBackendMode: 'appServer',
                    sessionModeOverrideV1: {
                        v: 1,
                        updatedAt: 100,
                        modeId: 'plan',
                    },
                    sessionConfigOptionOverridesV1: {
                        v: 1,
                        updatedAt: 101,
                        overrides: {
                            effort: { updatedAt: 101, value: 'high' },
                        },
                    },
                    mcpSelectionV1: {
                        v: 1,
                        managedServersEnabled: false,
                        forceIncludeServerIds: ['portable'],
                        forceExcludeServerIds: ['disabled'],
                    },
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            github: { source: 'connected' },
                        },
                    },
                    terminal: {
                        mode: 'tmux',
                        tmux: { target: 'feature-pane' },
                    },
                },
                permissionMode: 'acceptEdits',
                permissionModeUpdatedAt: 200,
                modelMode: 'gpt-5',
                modelModeUpdatedAt: 201,
            },
            machineId: 'machine-target',
            directoryOverride: '/workspace/target',
        });

        expect(tempData).toEqual(expect.objectContaining({
            prompt: '',
            machineId: 'machine-target',
            directory: '/workspace/target',
            agentType: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            selectedProfileId: 'profile-1',
            transcriptStorage: 'direct',
            permissionMode: 'safe-yolo',
            modelMode: 'gpt-5',
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 101,
                overrides: {
                    effort: { updatedAt: 101, value: 'high' },
                },
            },
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            agentNewSessionOptionStateByAgentId: {
                'agent:codex': {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            github: { source: 'connected' },
                        },
                    },
                },
            },
            replacePersistedDraftSelections: true,
        }));
        expect(tempData.resumeSessionId).toBeUndefined();
        expect(tempData.checkoutCreationDraft).toBeNull();
    });

    it('seeds from the newest valid aliases and honors a newer legacy mode tombstone', () => {
        const tempData = buildNewSessionTempDataFromSessionConfiguration({
            session: {
                id: 'session-1',
                encryptionMode: 'plain',
                metadata: {
                    path: '/workspace/source',
                    host: 'source.local',
                    flavor: 'codex',
                    sessionModeOverrideV1: { v: 1, updatedAt: 10, modeId: 'plan' },
                    acpSessionModeOverrideV1: { v: 1, updatedAt: 20, modeId: null },
                    sessionConfigOptionOverridesV1: {
                        v: 1,
                        updatedAt: Number.NaN,
                        overrides: { effort: { updatedAt: 10, value: 'low' } },
                    },
                    acpConfigOptionOverridesV1: {
                        v: 1,
                        updatedAt: 30,
                        overrides: { effort: { updatedAt: 30, value: 'high' } },
                    },
                },
                permissionMode: 'default',
                permissionModeUpdatedAt: 1,
            },
            machineId: 'machine-target',
        });

        expect(tempData.acpSessionModeId).toBeNull();
        expect(tempData.sessionConfigOptionOverrides).toEqual({
            v: 1,
            updatedAt: 30,
            overrides: { effort: { updatedAt: 30, value: 'high' } },
        });
    });
});
