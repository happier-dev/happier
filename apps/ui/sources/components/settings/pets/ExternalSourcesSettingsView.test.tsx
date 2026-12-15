import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { EXTERNAL_SOURCES_RPC_METHODS } from '@happier-dev/protocol';

const machineRpcMock = vi.hoisted(() => vi.fn());
const machinesState = vi.hoisted(() => ({ current: [{ id: 'machine-1', active: true }] }));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return {
        ...actual,
        useAllMachines: () => machinesState.current,
    };
});
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: 'server-1', serverUrl: 'https://example.test', generation: 1 }),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcMock,
}));

import { ExternalSourcesSettingsView } from './ExternalSourcesSettingsView';

const snapshot = {
    ok: true as const,
    v: 1 as const,
    generatedAtMs: 1_000,
    sources: [{ id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true }],
    sessions: [{
        id: 'codex\u0000native-1',
        sourceId: 'codex',
        sourceName: 'Codex',
        sourceColor: '#68A879',
        sourceAdapter: 'codex',
        sessionId: 'native-1',
        runId: 'run-1',
        sequence: 2,
        kind: 'completed' as const,
        presentation: 'completed' as const,
        updatedAtMs: 2_000,
        title: 'Fix the parser',
        unread: true,
        waiting: false,
    }],
    notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
    configurationIssues: [],
};

describe('ExternalSourcesSettingsView', () => {
    afterEach(() => {
        standardCleanup();
        machineRpcMock.mockReset();
        machinesState.current = [{ id: 'machine-1', active: true }];
    });

    it('shows sources, sessions and backups, and performs mark-read, notification, restore and diagnostics actions', async () => {
        machineRpcMock.mockImplementation(({ method }: { method: string }) => {
            switch (method) {
                case EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT:
                    return Promise.resolve(snapshot);
                case EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS:
                    return Promise.resolve({
                        ok: true,
                        preferences: [{ id: 'preferences-1', createdAt: '2026-01-01T00:00:00.000Z' }],
                        sources: [],
                    });
                case EXTERNAL_SOURCES_RPC_METHODS.MARK_READ:
                case EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS:
                case EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP:
                    return Promise.resolve({ ok: true });
                case EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS:
                    return Promise.resolve({
                        ok: true,
                        report: {
                            schemaVersion: 1,
                            generatedAt: '2026-01-01T00:00:00.000Z',
                            version: '1.2.3',
                            platform: 'darwin',
                            arch: 'arm64',
                            sources: [{ id: 'hashed-source', adapter: 'codex', enabled: true, launch: 'unsupported', errors: [] }],
                            sessions: [],
                            counts: { started: 0 },
                            errors: [],
                        },
                    });
                default:
                    return Promise.reject(new Error(`Unexpected method ${method}`));
            }
        });

        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();

        expect(screen.findByTestId('settings-external-sources-source-codex')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-session-codex-native-1')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-mark-read-codex-native-1')).not.toBeNull();
        expect(screen.findByTestId('settings-external-sources-restore-preferences-0')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-external-sources-mark-read-codex-native-1');
        expect(machineRpcMock).toHaveBeenCalledWith(expect.objectContaining({
            method: EXTERNAL_SOURCES_RPC_METHODS.MARK_READ,
            payload: { sourceId: 'codex', sessionId: 'native-1', runId: 'run-1' },
        }));

        await act(async () => {
            screen.findByTestId('settings-external-sources-notifications-switch')?.props.onValueChange?.(true);
        });
        expect(machineRpcMock).toHaveBeenCalledWith(expect.objectContaining({
            method: EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS,
            payload: { notifications: { enabled: true, attention: true, terminal: true, showTitles: false } },
        }));

        await screen.pressByTestIdAsync('settings-external-sources-restore-preferences-0');
        expect(machineRpcMock).toHaveBeenCalledWith(expect.objectContaining({
            method: EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP,
            payload: { file: 'preferences', id: 'preferences-1' },
        }));

        await screen.pressByTestIdAsync('settings-external-sources-diagnostics-load');
        await flushHookEffects();
        const preview = screen.findByTestId('settings-external-sources-diagnostics-preview');
        expect(preview).not.toBeNull();
        expect(screen.root.findAll((node) => node.props?.children === JSON.stringify({
            schemaVersion: 1,
            generatedAt: '2026-01-01T00:00:00.000Z',
            version: '1.2.3',
            platform: 'darwin',
            arch: 'arm64',
            sources: [{ id: 'hashed-source', adapter: 'codex', enabled: true, launch: 'unsupported', errors: [] }],
            sessions: [],
            counts: { started: 0 },
            errors: [],
        }, null, 2)).length).toBeGreaterThan(0);
    });

    it('shows an explicit unavailable state when no machine target is available', async () => {
        machinesState.current = [];
        const screen = await renderScreen(<ExternalSourcesSettingsView />);
        await flushHookEffects();
        expect(screen.findByTestId('settings-external-sources-unavailable')).not.toBeNull();
        expect(machineRpcMock).not.toHaveBeenCalled();
    });
});
