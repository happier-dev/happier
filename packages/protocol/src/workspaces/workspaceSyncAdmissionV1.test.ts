import type { SessionPlacementSelectionV1 } from '../sessions/creation/sessionPlacementSelectionV1.js';
import { describe, expect, it } from 'vitest';

import { projectSessionStartCopyAdmissionInputV1 } from './workspaceSyncAdmissionV1.js';

describe('the signed Workflow Run start source projection', () => {
  const receiver = { serverId: 'home', machineId: 'receiver' };
  const placement = {
    kind: 'machine',
    target: receiver,
    projectFiles: { kind: 'copy_once' },
    projectFilesSource: { target: { serverId: 'home', machineId: 'publisher' }, directory: '/publisher/folder' },
  } as const;
  const target = {
    kind: 'machine', machineId: receiver.machineId,
    project: { machineId: receiver.machineId, directory: '/chosen', sessionPlacement: placement },
  } as const;

  it('projects only the source and keeps it stable for retries of the same start', () => {
    const read = (id: string) => projectSessionStartCopyAdmissionInputV1('workflow.run.start', {}, id, target);
    expect(read('press-1')).toMatchObject({ sourceMachineId: 'publisher', sourceWorkspaceRefId: expect.any(String) });
    expect(read('press-1')).toEqual(read('press-1'));
    expect(read('press-2')).not.toEqual(read('press-1'));
  });

  it('does not project a source with a different receiver, another Home, or no Copy once', () => {
    const read = (sessionPlacement: SessionPlacementSelectionV1) => projectSessionStartCopyAdmissionInputV1(
      'workflow.run.start', {}, 'press', { ...target, project: { ...target.project, sessionPlacement } });
    expect(read({ ...placement, target: { ...receiver, machineId: 'other' } })).toBeUndefined();
    expect(read({ ...placement, projectFilesSource: { ...placement.projectFilesSource,
      target: { serverId: 'other', machineId: 'publisher' } } })).toBeUndefined();
    expect(read({ ...placement, projectFiles: { kind: 'none' } })).toBeUndefined();
  });
});
