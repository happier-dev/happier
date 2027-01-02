import { expect, it } from 'vitest';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { buildScriptCheckMessage, buildScriptCheckWrite, readScriptCheck } from './scriptCheck';
import { AT_ONCE, defaultCheckSchedule, readComputerCheck, renderCheckMessage } from './viewCheck';

const source = { workspace: { serverId: 'home', workspaceId: 'checkout', machineId: 'source', rootPath: '/project' },
    name: 'benchmark', expectedReading: { measure: 'checkout time', unit: 'seconds', subject: 'checkout' } };
const value = { side: 'above' as const, limit: 3, title: 'Checkout time', sendTo: [], when: defaultCheckSchedule('day'),
    message: buildScriptCheckMessage(token => `Checkout: ${token} seconds`, 'Time'), care: AT_ONCE };

it('reopens the named checked reading, the source checkout and the selected worker from the ordinary trigger', () => {
    const draft = buildScriptCheckWrite(source, value, 'worker');
    if (!draft.ready) throw new Error(draft.missing);
    const write = WorkflowTriggerAddRequestV1Schema.parse(draft.write);
    expect(write.project?.machineId).toBe('worker');
    const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'check-1', revision: 1, enabled: true, health: 'available', target: write.target, project: write.project,
        triggers: [{ ...write.trigger, id: 'trigger-1', revision: 1, enabled: true, createdAt: 0, updatedAt: 0, nextRunAt: null, triggerDefinitionEnvelope: null }] });
    expect(readScriptCheck(set)).toEqual({ source, value, machineId: 'worker', triggerId: 'trigger-1' });
});

it('reopens the notice when the reference label is stored only in its inline token', () => {
    const [reference] = value.message.document.references;
    if (!reference) throw new Error('Expected the checked reading reference');
    const { label: _label, ...referenceWithInlineLabel } = reference;
    const message = { ...value.message, document: { ...value.message.document, references: [referenceWithInlineLabel] } };

    expect(renderCheckMessage(message, 4)).toBe('Checkout: 4 seconds');
});

it('reopens a scheduled script check with missing-reading notices enabled', () => {
    const wanted = { ...value, notifyOnMissingUpdates: true };
    const draft = buildScriptCheckWrite(source, wanted, 'worker');
    if (!draft.ready) throw new Error(draft.missing);
    const write = WorkflowTriggerAddRequestV1Schema.parse(draft.write);
    const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'check-1', revision: 1, enabled: true, health: 'available', target: write.target, project: write.project,
        triggers: [{ ...write.trigger, id: 'trigger-1', revision: 1, enabled: true, createdAt: 0, updatedAt: 0, nextRunAt: null, triggerDefinitionEnvelope: null }] });
    expect(readScriptCheck(set)?.value).toEqual(wanted);
    expect(readComputerCheck(set)).toMatchObject({ machineId: 'worker', triggerId: 'trigger-1', value: wanted });
});

it('needs a selected computer before it can offer to start a Script check', () => {
    expect(buildScriptCheckWrite(source, value, null)).toEqual({ ready: false, missing: 'machine' });
});
