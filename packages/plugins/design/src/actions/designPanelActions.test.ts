import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows,
    resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { getActionSpec, type ActionId } from '@happier-dev/protocol/actions';
import { PluginActionConfirmationV2Schema, type PluginActionConfirmationV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { expect, it } from 'vitest';

import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designActions } from './designActions.js';
import { designMixActions } from './designMixActions.js';
import { designPanelStartAction } from './designPanelActions.js';
import { designProposalActions } from './designProposalActions.js';

const engine = (modelId: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc-router', modelId } } });
const confirmation = designPanelStartAction.confirmation as PluginActionConfirmationV2;
const previous = { runId: '5d9ec1f4-6a57-4a6e-9a43-2f3b2f6d1d10', round: 1 };

it.each([
    ['a first panel', { engines: [engine('flash'), engine('pro')] }],
    ['Try again', { previous, engines: [engine('pro')], judgeEngine: null }],
    ['Explore again with several engines and no Judge', { previous, engines: [engine('flash'), engine('pro')], judgeEngine: null }],
    ['None of these, on the last round’s engines', { previous }],
] as const)('asks before %s with wording that covers every way to draw a round, naming each engine', (_start, input) => {
    const projection = projectTargetActionApprovalInput(input, [])!;
    const asked = resolveTargetActionConfirmationPresentation(confirmation, projection)!;
    expect(asked).toBe(confirmation);
    // One wording serves one engine and many, so it never promises a single engine or a single design.
    expect(`${asked.title} ${asked.body}`).not.toMatch(/this design|same engine/i);
    const engines = projectTargetActionApprovalOperandRows(projection, asked.inputFields ?? []).find(row => row.title === 'Engines');
    expect(engines?.entries?.map(entry => entry.value)).toEqual('engines' in input
        ? input.engines.map(({ modelSelection }) => modelSelection.ref.modelId) : undefined);
});

it('draws something new from a title and a size, on a frame it saves first', async () => {
    const calls: Array<readonly [string, unknown]> = [];
    let boardItems: string[] | undefined;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const start = async (engines?: unknown[], designs?: number) => designPanelStartAction.run({ sessionId: 'session', brief: 'Three directions for a bakery app', ...(engines ? { engines } : {}), ...(designs ? { designs } : {}),
        target: { title: 'Bakery app', width: 390, height: 844 } }, {
        plugin: { id: 'happier.design', version: '1' }, accountScope: { serverId: 'home', accountId: 'person' },
        sessionTargetsV1: { targets: [{ serverId: 'home', sessionId: 'session' }] }, signal: new AbortController().signal,
        services: { actions: { execute: async (id: string, input: unknown, options?: { sessionAddress?: unknown }) => {
            calls.push([id, input]);
            // As the host does: only an Action that declares its Session (or a Run's origin) takes an address.
            if (options?.sessionAddress && id !== 'workflow.run.start' && !getActionSpec(id as ActionId).sessionTarget) throw new Error('session_address_unsupported');
            if (id === 'session.board.get') return { layout: boardItems ? { document: { tabs: [{ id: 'overview', items: [{ itemId: 'other' }] },
                { id: 'happier.design', items: boardItems.map(itemId => ({ itemId })) }] } } : null };
            if (id === 'session.status.get') return { ok: true, session: { id: 'session' }, ...engine('flash') };
            return id === 'artifact.create' ? { artifactId: 'new-work', revision } : { started: true };
        } } },
    } as unknown as Parameters<typeof designPanelStartAction.run>[1]);
    await start([engine('flash')]);
    expect(calls.map(([id]) => id)).toEqual(['artifact.create', 'session.board.get', 'workflow.run.start']);
    // The first panel makes the Board's Design view; every later one goes above the panels already there.
    expect(calls[2]![1]).toMatchObject({ inputs: { publication: { placement: { tabId: 'happier.design', tabTitle: 'Design', width: 'full' } } } });
    expect(calls[2]![1]).not.toHaveProperty('inputs.publication.placement.anchor');
    calls.length = 0;
    // A model id is not an engine: say where engines come from, and leave no unused design behind.
    await expect(start(['google/gemini'])).rejects.toMatchObject({ code: 'design_invalid_edit', message: expect.stringContaining('execution.backends.enabled') });
    expect(calls).toEqual([]);
    boardItems = ['round-2', 'round-1'];
    await start([engine('flash')]);
    expect(calls[2]![1]).toMatchObject({ inputs: { publication: { placement: { anchor: { side: 'before', itemId: 'round-2' } } } } });
    const created = calls[0]![1] as { header: { title: string }; body: string };
    expect(created.header.title).toBe('Bakery app');
    const work = JSON.parse(created.body) as { viewports: unknown[]; frames: Record<string, { frameRevision: number }> };
    expect(work.viewports).toEqual([expect.objectContaining({ width: 390, height: 844 })]);
    const [[frameId, frame]] = Object.entries(work.frames) as [[string, (typeof work.frames)[string]]];
    expect(calls[2]![1]).toMatchObject({ runId: expect.stringMatching(/^[0-9a-f-]{36}$/u), inputs: { target: {
        ref: { serverId: 'home', artifactId: 'new-work' }, revision, frames: [{ frameId, frameRevision: frame.frameRevision }] } } });
    // Asked for in a Session without naming engines, that Session’s own Agent and model draw them.
    calls.length = 0;
    await start(undefined, 2);
    expect(calls.map(([id]) => id)).toEqual(['session.status.get', 'artifact.create', 'session.board.get', 'workflow.run.start']);
    expect(calls[3]![1]).toMatchObject({ inputs: { engines: [engine('flash'), engine('flash')] } });
    const projection = projectTargetActionApprovalInput({ brief: 'Bakery', target: { title: 'Bakery app', width: 390, height: 844 } }, [])!;
    expect(projectTargetActionApprovalOperandRows(projection, confirmation.inputFields ?? []))
        .toContainEqual(expect.objectContaining({ title: 'Design', value: 'Bakery app' }));
});

it('asks before Keep improving as an improvement of one design, with its rounds, the improver and the Judge', () => {
    const improve = { ref: { serverId: 'home', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 2 }, frameId: 'phone', rounds: 3 };
    const projection = projectTargetActionApprovalInput({ previous, improve, engines: [engine('flash')], judgeEngine: engine('pro') }, [])!;
    const asked = resolveTargetActionConfirmationPresentation(confirmation, projection)!;
    expect(asked).toBe(confirmation.variant);
    const rows = projectTargetActionApprovalOperandRows(projection, asked.inputFields ?? []);
    const named = (path: string) => rows.find(row => row.path === `input.${path}`);
    expect(named('improve.ref')?.reference).toMatchObject({ kind: 'artifact', id: 'work' });
    expect(named('improve.revision.bodyVersion')?.value).toBe('2');
    expect(named('improve.rounds')?.value).toBe('3');
    expect(named('engines')?.entries?.map(entry => entry.value)).toEqual(['flash']);
    expect(named('judgeEngine')?.reference).toMatchObject({ id: 'pro' });
});

it('names the destination for remote Design writes to a checkout or Home', () => {
    const home = { kind: 'artifact', serverId: 'home', artifactId: 'work' };
    const checkout = { kind: 'repo', machineId: 'desk', workspaceId: 'web', path: '.happier/designs/pricing/work.json' };
    const remote = (id: keyof typeof designActions, input: Record<string, unknown>) => {
        const action = designActions[id];
        const projection = projectTargetActionApprovalInput(input, [])!;
        const asked = resolveTargetActionConfirmationPresentation(PluginActionConfirmationV2Schema.parse(action.confirmation), projection)!;
        const body = typeof asked.body === 'string' ? asked.body : asked.body?.fallback;
        const rows = projectTargetActionApprovalOperandRows(projection, asked.inputFields ?? []);
        return { body, rows };
    };

    for (const [id, input] of [
        [DESIGN_ACTION_IDS.copyToRepo, { ref: home, target: checkout }],
        [DESIGN_ACTION_IDS.edit, { ref: checkout }],
    ] as const) {
        expect(remote(id, input)).toMatchObject({
            body: undefined,
            rows: expect.arrayContaining([expect.objectContaining({ value: checkout.path })]),
        });
    }
    for (const [id, input] of [
        [DESIGN_ACTION_IDS.copyToAccount, { ref: checkout }],
        [DESIGN_ACTION_IDS.edit, { ref: home }],
    ] as const) {
        expect(remote(id, input).body).toMatch(/your Home/u);
    }
});

it('names the saved design an approval acts on, never a name the caller sends', () => {
    const ref = { serverId: 'home', artifactId: 'work' };
    const shown = (action: { confirmation?: unknown }, input: Record<string, unknown>) => {
        const projection = projectTargetActionApprovalInput(input, [])!;
        const asked = resolveTargetActionConfirmationPresentation(action.confirmation as PluginActionConfirmationV2, projection)!;
        return projectTargetActionApprovalOperandRows(projection, asked.inputFields ?? []);
    };
    const design = expect.objectContaining({ title: 'Design', reference: { kind: 'artifact', id: 'work' } });
    const proposal = shown(designProposalActions[DESIGN_ACTION_IDS.proposalsCreate], { designName: 'Checkout page', rationale: 'Calmer',
        target: { v: 1, ref, baseRevision: { headerVersion: 1, bodyVersion: 2 } } });
    expect(proposal).toContainEqual(design);
    expect(JSON.stringify(proposal)).not.toContain('Checkout page');
    const implement = { destination: { ref, revision: { headerVersion: 1, bodyVersion: 7 }, frameId: 'phone', frameRevision: 1 },
        variants: [], displayedVersion: 'Round 3' };
    for (const input of [implement, { ...implement, draftFrame: { frameId: 'phone' } }]) {
        const rows = shown(designMixActions[DESIGN_ACTION_IDS.mixHandoff], input);
        expect(rows).toContainEqual(design);
        expect(rows).toContainEqual(expect.objectContaining({ title: 'Version', value: '7' }));
        expect(JSON.stringify(rows)).not.toContain('Round 3');
    }
});
