import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows,
    resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { PluginActionConfirmationV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { expect, it } from 'vitest';

import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designMixActions } from './designMixActions.js';
import { designPanelStartAction } from './designPanelActions.js';
import { designPanelResultActions } from './designPanelResultActions.js';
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
        expect(rows).toContainEqual(expect.objectContaining({ title: 'Revision', value: '7' }));
        expect(JSON.stringify(rows)).not.toContain('Round 3');
    }
    expect(shown(designPanelResultActions[DESIGN_ACTION_IDS.panelSaveVariant], { bestRef: ref, title: 'Calmer home' })).toContainEqual(design);
});
