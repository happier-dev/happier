import { describe, expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { deriveWorkflowDestinationsV1, resolveWorkflowDestinationsV1 } from './workflowDestinationsV1.js';
import { listWorkflowBlockOrdinalsV1 } from './workflowStepLabel.js';
import type { WorkflowStep, WorkflowDefinitionV1 } from './workflowV1.js';

describe('workflow destination presentation', () => {
  it('projects typed Action Session inputs and frozen targets without falling back from malformed input', () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [
      { name: 'reviewSession', valueType: 'json', required: true, inputType: { hostType: 'session' }, defaultFrom: 'origin_session' },
      { name: 'unrelatedSession', valueType: 'json', required: false, inputType: { hostType: 'session' } },
    ], blocks: [{ kind: 'action', id: 'comments', actionId: 'reviews.comments.list',
      input: { sessionId: { kind: 'input', name: 'reviewSession', path: ['sessionId'] } } }] });
    expect(deriveWorkflowDestinationsV1({ definition, originSessionId: 'origin' }).targetSessionIds).toEqual(['origin']);
    expect(deriveWorkflowDestinationsV1({ definition, originSessionId: 'origin',
      inputs: { reviewSession: { serverId: 'home', sessionId: 'review-target' } } }).targetSessionIds).toEqual(['review-target']);
    expect(deriveWorkflowDestinationsV1({ definition, originSessionId: 'origin', inputs: { reviewSession: null } }).targetSessionIds).toEqual([]);
    expect(deriveWorkflowDestinationsV1({ definition }).targetSessionIds).toEqual([]);
    expect(deriveWorkflowDestinationsV1({ definition, materializedLeaves: [{ sourceKey: '$root', blockId: 'comments',
      kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' },
      sessionAuthorityBindings: [{ inputName: 'reviewSession', targets: [{ address: { serverId: 'home', sessionId: 'frozen' }, machineId: 'machine' }] },
        { inputName: 'unrelatedSession', targets: [{ address: { serverId: 'home', sessionId: 'unrelated' }, machineId: 'machine' }] }],
    }] }).targetSessionIds).toEqual(['frozen']);
  });
  it('projects an Action’s explicitly named Session across authored and accepted destinations', () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'action', id: 'report', actionId: 'session.message.send',
        input: { sessionId: { kind: 'literal', value: 'write-target' } } },
    ] });
    expect(deriveWorkflowDestinationsV1({ definition }).targetSessionIds).toEqual(['write-target']);
    expect(deriveWorkflowDestinationsV1({ definition, materializedLeaves: [{
      sourceKey: '$root', blockId: 'report', actionId: 'session.message.send',
      kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' },
      sessionAuthorityBindings: [{ targets: [{ address: { serverId: 'home', sessionId: 'write-target' }, machineId: 'machine' }] }],
    }] }).targetSessionIds).toEqual(['write-target']);
  });

  it('projects a Session destination bound from the origin through nested Workflow inputs', () => {
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: {},
      inputs: [{ name: 'source', valueType: 'json', required: true,
        inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }],
      blocks: [{ kind: 'workflow', id: 'call', workflowRef: 'builtin:child', input: {
        target: { kind: 'input', name: 'source', path: [] },
      } }],
    });
    const child = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: {},
      inputs: [{ name: 'target', valueType: 'json', required: true, inputType: { hostType: 'session' } }],
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Work in target', references: [], attachments: [] },
        input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'input', name: 'target' } } }],
    });
    const context = { definition, children: { 'builtin:child': child } };
    expect(deriveWorkflowDestinationsV1(context)).toMatchObject({ usesOriginSession: true, targetSessionIds: [] });
    expect(deriveWorkflowDestinationsV1({ ...context, originSessionId: 'origin' }))
      .toMatchObject({ usesOriginSession: true, targetSessionIds: ['origin'] });
    expect(deriveWorkflowDestinationsV1({ ...context, originSessionId: 'origin',
      inputs: { source: { serverId: 'home', sessionId: 'explicit' } } }))
      .toMatchObject({ usesOriginSession: false, targetSessionIds: ['explicit'] });
    expect(deriveWorkflowDestinationsV1({ ...context, originSessionId: 'origin', inputs: { source: null } }))
      .toMatchObject({ usesOriginSession: false, targetSessionIds: [] });
  });

  it('projects the admitted explicit Review roster without treating other Action bindings as Review destinations', () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'action', id: 'review', actionId: 'review.start', input: {} },
      { kind: 'action', id: 'comments', actionId: 'reviews.comments.list', input: {} },
    ] });
    expect(deriveWorkflowDestinationsV1({ definition, materializedLeaves: definition.blocks.map(block => ({
      sourceKey: '$root', blockId: block.id, kind: 'action' as const, actionId: block.kind === 'action' ? block.actionId : undefined,
      selection: {}, authoredWorkspace: { kind: 'inherit' as const }, executionTarget: { kind: 'detached_run' as const },
      sessionAuthorityBindings: [{ targets: [{ address: { serverId: 'home', sessionId: block.id }, machineId: 'machine' }] }],
    })) }).targetSessionIds).toEqual(['review']);
  });

  it('carries canonical visible ordinals across containers without changing the Session relation', () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { conversation: { kind: 'existing_session', sessionId: 'destination', machineId: 'machine-one' } },
      blocks: [{ kind: 'step', id: 'first', name: 'Check', document: { text: 'Check', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop', branches: [{ id: 'branch', blocks: [
          { kind: 'step', id: 'second', name: 'Report', document: { text: 'Report', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ] }] }] });
    expect(deriveWorkflowDestinationsV1({ definition })).toMatchObject({ targetSessionIds: ['destination'],
      leaves: [{ blockId: 'first', ordinal: 1, name: 'Check' }, { blockId: 'second', ordinal: 2, name: 'Report' }] });
  });
  it('uses the canonical prompt fallback for an unnamed destination step', () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'step', id: 'step-id', document: { text: 'Write the report', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ] });
    expect(deriveWorkflowDestinationsV1({ definition }).leaves[0]).toMatchObject({ ordinal: 1, name: 'Write the report' });
  });
  it('uses the same numbering for authored and accepted parallel, conditional, loop and nested leaves', () => {
    const leaf = (id: string): WorkflowStep => ({ kind: 'step', id, name: id,
      document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
    const defaults = { conversation: { kind: 'existing_session' as const, sessionId: 'destination', machineId: 'machine-one' } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults, blocks: [leaf('first'),
      { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop', branches: [
        { id: 'left', blocks: [leaf('second')] }, { id: 'right', blocks: [leaf('third')] }] },
      { kind: 'if', id: 'choice', when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [leaf('fourth')], otherwise: [leaf('fifth')] },
      { kind: 'loop', id: 'loop', body: [leaf('sixth')], repetition: { kind: 'evaluate', maxIterations: 2, history: 'none',
        evaluator: { ...leaf('seventh'), result: { kind: 'decision', decisions: ['continue', 'done'] } } } },
      { kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {} }, leaf('ninth')] };
    const child: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults, blocks: [
      { kind: 'parallel', id: 'child-parallel', failurePolicy: 'fail_stop', branches: [
        { id: 'child-left', blocks: [leaf('child-first')] }, { id: 'child-right', blocks: [leaf('child-second')] }] }] };
    const children = { 'builtin:child': child };
    const authored = deriveWorkflowDestinationsV1({ definition, children });
    expect(authored.leaves.map(entry => entry.ordinal)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2]);
    for (const entry of authored.leaves) {
      const owner = listWorkflowBlockOrdinalsV1((entry.sourceKey === '$root' ? definition : child).blocks);
      expect(String(entry.ordinal)).toBe(owner.get(entry.blockId));
    }
    const accepted = deriveWorkflowDestinationsV1({ definition, children, materializedLeaves: authored.leaves.map(entry => ({
      sourceKey: entry.sourceKey, blockId: entry.blockId, selection: defaults,
      kind: entry.blockId === 'child' ? 'workflow' as const : 'step' as const,
      authoredWorkspace: { kind: 'inherit' as const }, executionTarget: { kind: 'session' as const },
    })) });
    expect(accepted).toEqual(authored);
  });

  it('NDP-07f: resolves sibling unresolved child workflow references concurrently', async () => {
    const childIds = ['child-a', 'child-b', 'child-c'];
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: {},
      blocks: childIds.map(id => ({ kind: 'workflow', id: `call-${id}`, workflowRef: `plugin:happier.acme/${id}`, input: {} })),
    });
    const leaf = WorkflowDefinitionV1Schema.parse({
      version: 1,
      defaults: { conversation: { kind: 'existing_session', sessionId: 'sess-1', machineId: 'machine-1' } },
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Do work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    });
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    let scheduledDrain = false;
    const scheduleDrain = () => {
      if (scheduledDrain) return;
      scheduledDrain = true;
      queueMicrotask(() => {
        scheduledDrain = false;
        for (const resolve of resolvers.splice(0)) resolve();
      });
    };
    const read = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>(resolve => {
        resolvers.push(resolve);
        scheduleDrain();
      });
      inFlight -= 1;
      return leaf;
    };
    const result = await resolveWorkflowDestinationsV1({ definition }, read);
    expect(result.unresolvedWorkflowRefs).toEqual([]);
    expect(maxInFlight).toBe(childIds.length);
  });

  it('projects session.message.send from the exact Session input path', () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [
      { name: 'chat', valueType: 'json', required: true, inputType: { hostType: 'session' } },
    ], blocks: [{ kind: 'action', id: 'report', actionId: 'session.message.send', input: {
      sessionId: { kind: 'input', name: 'chat', path: ['selected'] },
    }, }] });
    expect(deriveWorkflowDestinationsV1({ definition, inputs: { chat: {
      selected: { serverId: 'home', sessionId: 'write-target' },
      unrelated: { serverId: 'home', sessionId: 'wrong-target' },
    } } }).targetSessionIds).toEqual(['write-target']);
  });

});
