import { describe, expect, it } from 'vitest';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';

import { resolveSessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';
import { groupDiscussionCrewStartPreviews } from './resolveDiscussionCrewStartPreviews';

const target: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const computer = { id: 'm1', name: 'Studio' };

describe('resolved Session start preview', () => {
    it('can preview one Agent on one computer outside any Crew without calling it a payer', () => {
        expect(resolveSessionStartPreview({ target, agentName: 'Claude', computer, authentication: { kind: 'native' } })).toEqual({
            runsOn: { kind: 'known', computerId: 'm1', computerName: 'Studio' },
            account: { kind: 'ownSignIn', agentName: 'Claude', computerName: 'Studio', agentTargetKey: 'agent:happier.agent.claude/claude', computerId: 'm1' },
        });
        expect(resolveSessionStartPreview({ target, agentName: 'Claude', computer: null, authentication: { kind: 'native' } })).toEqual({
            runsOn: { kind: 'noComputerFound' },
            account: null,
        });
    });

    it('groups equal cases independently, with member names only on mixed lines', () => {
        const authentication = { kind: 'teamKey', teamId: 'team', keyId: 'key', teamName: 'Studio Team', keyName: 'Writing' } as const;
        const lead = resolveSessionStartPreview({ target, agentName: 'Claude', computer, authentication });
        const editor = resolveSessionStartPreview({ target, agentName: 'Claude', computer, authentication });
        const writer = resolveSessionStartPreview({ target, agentName: 'Claude', computer: { id: 'm2', name: 'Laptop' }, authentication });
        expect(groupDiscussionCrewStartPreviews([
            { name: 'Lead', preview: lead }, { name: 'Editor', preview: editor }, { name: 'Writer', preview: writer },
        ])).toEqual({
            runsOn: [{ value: lead.runsOn, memberNames: ['Lead', 'Editor'] }, { value: writer.runsOn, memberNames: ['Writer'] }],
            account: [{ value: lead.account, memberNames: [] }],
        });
    });
});
