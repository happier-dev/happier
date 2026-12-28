import { describe, expect, it, vi } from 'vitest';
import {
    readTriageEntrySessionStartTargetV1,
    type TriageEntrySessionStartChoicesHostV1,
} from './entryStartChoices.js';

function fixture(options: { preferred?: string } = {}) {
    const executeAction = vi.fn(async (action: string) => {
        if (action === 'sessions.spawn.profiles.list') return { items: [{ id: 'profile', name: 'Work',
            placement: { fixed: { serverId: 'home-b', machineId: 'machine-b' } },
            ...(options.preferred === undefined ? {} : { preferredAgentTargetKey: options.preferred }),
        }] };
        if (action === 'projects.list') return { items: [], truncated: false };
        if (action === 'agents.backends.list') return { defaultTargetKey: 'backend:claude', items: [
            { targetKey: 'backend:claude', label: 'Claude Code', enabled: true,
                identity: { pluginId: 'happier.claude', localId: 'claude' } },
            { targetKey: 'backend:codex', label: 'Codex', enabled: true,
                identity: { pluginId: 'happier.codex', localId: 'codex' } },
        ] };
        throw new Error(`Unexpected host Action ${action}`);
    });
    const readMachineDisplayName = vi.fn(async () => ({ status: 'ready', displayName: 'Work laptop' }));
    // Genuine host transport boundary; the deterministic Triage owners run unchanged.
    const host = { executeAction, readMachineDisplayName } as unknown as TriageEntrySessionStartChoicesHostV1;
    return { host, executeAction, readMachineDisplayName };
}

describe('the Start split Agent label', () => {
    it('shows the default Agent when no profile is selected', async () => {
        const { host } = fixture();
        expect(await readTriageEntrySessionStartTargetV1(host, null))
            .toMatchObject({ status: 'ready', agent: { label: 'Claude Code' } });
    });

    it('shows the named profile Agent without reading placement', async () => {
        const { host, executeAction, readMachineDisplayName } = fixture({ preferred: 'backend:codex' });
        expect(await readTriageEntrySessionStartTargetV1(host, 'profile'))
            .toMatchObject({ status: 'ready', agent: { label: 'Codex' } });
        expect(executeAction.mock.calls.filter(([id]) => id === 'projects.list')).toHaveLength(0);
        expect(readMachineDisplayName).not.toHaveBeenCalled();
    });
});
