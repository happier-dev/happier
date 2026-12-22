import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows,
    resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { PluginActionConfirmationV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { expect, it } from 'vitest';

import { designPanelStartAction } from './designPanelActions.js';

const engine = (modelId: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc-router', modelId } } });
const confirmation = designPanelStartAction.confirmation as PluginActionConfirmationV2;
const previous = { runId: '5d9ec1f4-6a57-4a6e-9a43-2f3b2f6d1d10', round: 1 };

it.each([
    ['a first panel', { engines: [engine('flash'), engine('pro')] }, false],
    ['Try again', { previous, engines: [engine('pro')], judgeEngine: null }, true],
    ['Explore again with several engines and no Judge', { previous, engines: [engine('flash'), engine('pro')], judgeEngine: null }, true],
    ['None of these, on the last round’s engines', { previous }, true],
] as const)('asks before %s with wording that covers every way to start another round, naming each engine', (_start, input, anotherRound) => {
    const projection = projectTargetActionApprovalInput(input, [])!;
    const asked = resolveTargetActionConfirmationPresentation(confirmation, projection)!;
    expect(asked).toBe(anotherRound ? confirmation.variant : confirmation);
    // One wording serves one engine and many, so it never promises a single engine or a single design.
    expect(`${asked.title} ${asked.body}`).not.toMatch(/this design|same engine/i);
    const engines = projectTargetActionApprovalOperandRows(projection, asked.inputFields ?? []).find(row => row.title === 'Engines');
    expect(engines?.entries?.map(entry => entry.value)).toEqual('engines' in input
        ? input.engines.map(({ modelSelection }) => modelSelection.ref.modelId) : undefined);
});
