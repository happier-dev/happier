import { describe, expect, it } from 'vitest';
import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { projectComputerObservationInput } from './computer.js';

const target = { kind: 'window', displayId: 'display-1', pid: 42, windowId: 7 } as const;

describe('computer approval review', () => {
  it.each([
    ['computer.input', { machineId: 'machine-1', target, sourceId: 'source-1', captureId: 'capture',
      operation: { kind: 'type', text: 'hello' } }],
    ['computer.recording.stop', { machineId: 'machine-1', target, sourceId: 'source-1', recordingId: 'recording-1' }],
  ] as const)('names the target of an open %s review and keeps the settled receipt narrow', (actionId, actionArgs) => {
    const open = describeApprovalActionFields({ actionId, actionArgs });
    expect(open.unrepresentable).toBeNull();
    expect(open.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'target.windowId', value: '7' }),
      expect.objectContaining({ path: 'sourceId', value: 'source-1' }),
    ]));
    const settled = describeApprovalActionFields({ actionId, actionArgs: projectComputerObservationInput(actionArgs), status: 'executed' });
    expect(settled.rows.filter(row => row.path.startsWith('target'))).toEqual([]);
  });
});
