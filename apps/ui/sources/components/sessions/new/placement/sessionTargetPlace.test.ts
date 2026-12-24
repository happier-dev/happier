import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, values?: Record<string, unknown>) => `${key} ${JSON.stringify(values ?? {})}` });
});

import { describeAgentPlaceRefusal, resolveSessionTargetPlace } from './sessionTargetPlace';

const workspace = { placement: 'in_place' as const, agent: 'workspace' as const, workspaceName: 'shop-dev', rootPath: '/home/coder/shop' };
const sandbox = { status: 'proposed' as const, choice: { kind: 'sandbox' as const } };

describe('where a new Session runs its Agent', () => {
    it.each([
        ['a server folder', { remoteWorkspace: workspace, isolation: null }, { kind: 'workspace', name: 'shop-dev' }],
        ['a server folder whose name is not known yet', { remoteWorkspace: { ...workspace, workspaceName: null }, isolation: null }, { kind: 'workspace', name: 'shop' }],
        ['this computer with its tools in the server folder', { remoteWorkspace: { ...workspace, agent: 'controller' as const }, isolation: null }, null],
        ['a copy on this computer', { remoteWorkspace: { ...workspace, placement: 'copy' as const }, isolation: null }, null],
        ['a sandbox', { remoteWorkspace: null, isolation: sandbox }, { kind: 'sandbox' }],
        ['this computer', { remoteWorkspace: null, isolation: { status: 'proposed' as const, choice: { kind: 'directly' as const } } }, null],
        ['a new computer or the cloud', { startsElsewhere: true, remoteWorkspace: workspace, isolation: sandbox }, null],
    ])('names %s', (_name, input, place) => {
        expect(resolveSessionTargetPlace({ startsElsewhere: false, ...input })).toEqual(place);
    });

    it('refuses only an Agent whose computer said that it cannot run there', () => {
        const place = { kind: 'workspace' as const, name: 'shop-dev' };
        expect(describeAgentPlaceRefusal({ title: 'OpenCode', runsInSessionTarget: false }, place))
            .toBe('machineAgents.cannotRunInPlace {"agent":"OpenCode","place":"shop-dev"}');
        expect(describeAgentPlaceRefusal({ title: 'OpenCode', runsInSessionTarget: false }, { kind: 'sandbox' }))
            .toBe('machineAgents.cannotRunInSandbox {"agent":"OpenCode"}');
        expect(describeAgentPlaceRefusal({ title: 'OpenCode', runsInSessionTarget: false }, null)).toBeNull();
        expect(describeAgentPlaceRefusal({ title: 'Codex', runsInSessionTarget: true }, place)).toBeNull();
        // A computer on an older version says nothing; the start decides, as before.
        expect(describeAgentPlaceRefusal({ title: 'OpenCode' }, place)).toBeNull();
        expect(describeAgentPlaceRefusal(null, place)).toBeNull();
    });
});
