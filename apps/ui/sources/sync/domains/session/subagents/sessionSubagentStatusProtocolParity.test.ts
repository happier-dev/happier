import { toLocalAgentActivityEntry } from '@happier-dev/session-core/transcript';
import { describe, expect, it } from 'vitest';

import type { SessionSubagent } from './types';

const subagent: SessionSubagent = {
    id: 'child',
    kind: 'subagent_sidechain',
    status: 'running',
    display: { title: 'Child agent' },
    transcript: { sidechainId: 'child-tool' },
    recipient: null,
    capabilities: {
        canOpen: true,
        canSend: false,
        canStop: false,
        canLaunchChild: false,
        canDelete: false,
        canOpenAdvancedRun: false,
    },
    timestamps: {},
};

describe('subagent activity projection', () => {
    it('keeps stopped, timed out, and unknown work distinct', () => {
        expect(toLocalAgentActivityEntry({ subagent: { ...subagent, status: 'terminated' } }).status).toBe('cancelled');
        expect(toLocalAgentActivityEntry({ subagent: { ...subagent, status: 'timedOut' } }).status).toBe('timedOut');
        expect(toLocalAgentActivityEntry({ subagent: { ...subagent, status: 'unknown' } }).status).toBe('unknown');
    });

    it('shows a running subagent as waiting while a person needs to act', () => {
        expect(toLocalAgentActivityEntry({ subagent, attentionKinds: ['permission'] })).toMatchObject({
            status: 'waiting',
            attentionKinds: ['permission'],
        });
        expect(toLocalAgentActivityEntry({ subagent }).status).toBe('running');
    });
});
