import { afterEach, describe, expect, it, vi } from 'vitest';
import * as actionSpecsModule from '@happier-dev/protocol/actions/actionSpecs';

import { storage } from '../state/storage';
import type { PluginContributedActionDescriptor } from '@/components/plugins/actions/pluginContributedActionController';

const originalStorageState = storage.getState();

afterEach(() => {
    vi.restoreAllMocks();
    storage.setState(originalStorageState, true);
});

describe('W3 suggestionCommands keystroke memoization cost contract', () => {
    it('reuses the compiled slash command catalog and Fuse index across consecutive keystrokes with unchanged inputs and invalidates on real changes', async () => {
        const nativeCommands = Array.from({ length: 120 }, (_, i) => ({
            command: `cmd-alpha-${i}`,
            description: `Run workflow alpha command number ${i}`,
        }));
        const contributedActions: PluginContributedActionDescriptor[] = Array.from({ length: 60 }, (_, i) => ({
            qualifiedActionId: `plugin.demo.action_${i}`,
            identity: { pluginId: 'plugin.demo', localId: `action_${i}` },
            title: `Plugin Action ${i}`,
            description: `Execute plugin action ${i}`,
            slash: { tokens: [`/plug-${i}`] },
        })) as unknown as PluginContributedActionDescriptor[];

        storage.setState({
            ...originalStorageState,
            sessions: {
                s1: {
                    id: 's1',
                    metadata: {
                        slashCommandDetails: [
                            { command: 'compact', description: 'Compact conversation' },
                            { command: 'review', description: 'Review diff' },
                        ],
                    },
                },
            },
        } as any, true);

        const { searchCommands } = await import('./suggestionCommands');
        const listSpecsSpy = vi.spyOn(actionSpecsModule, 'listActionSpecs');

        // Simulate typing `/plug-42` keystroke by keystroke (7 keystrokes).
        const queries = ['p', 'pl', 'plu', 'plug', 'plug-', 'plug-4', 'plug-42'];
        let finalResults: Awaited<ReturnType<typeof searchCommands>> = [];
        for (const query of queries) {
            finalResults = await searchCommands('s1', query, {
                contributedActions,
                nativeCommands,
                limit: 10,
            });
        }

        // Behavioral parity: finds `/plug-42`.
        expect(finalResults.some((row) => row.command === 'plug-42')).toBe(true);

        // Cost contract: listActionSpecs should run ONCE for the 7 keystrokes (not 7 times).
        expect(listSpecsSpy.mock.calls.length).toBe(1);

        // Real change control 1: changing session metadata invalidates cache and surfaces new command.
        storage.setState({
            ...storage.getState(),
            sessions: {
                s1: {
                    id: 's1',
                    metadata: {
                        slashCommandDetails: [
                            { command: 'compact', description: 'Compact conversation' },
                            { command: 'brand-new-cmd', description: 'Fresh command' },
                        ],
                    },
                },
            },
        } as any, true);

        const afterMetadataChange = await searchCommands('s1', 'brand-new', {
            contributedActions,
            nativeCommands,
            limit: 10,
        });
        expect(afterMetadataChange.some((row) => row.command === 'brand-new-cmd')).toBe(true);
        expect(listSpecsSpy.mock.calls.length).toBe(2);

        // Real change control 2: changing nativeCommands invalidates cache.
        const nextNativeCommands = [
            ...nativeCommands,
            { command: 'zeta-fresh', description: 'Added native command' },
        ];
        const afterNativeChange = await searchCommands('s1', 'zeta-fresh', {
            contributedActions,
            nativeCommands: nextNativeCommands,
            limit: 10,
        });
        expect(afterNativeChange.some((row) => row.command === 'zeta-fresh')).toBe(true);
        expect(listSpecsSpy.mock.calls.length).toBe(3);
    });
});
