import { describe, expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { projectSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';
import { SessionSpawnNewMachineActionInputV2Schema, type DiscussionParticipantPlaceV1 } from './sessionSpawnNewInputV2.js';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target: agentTarget, key: buildBackendTargetKeyV2(agentTarget) };
const homeComputer = { serverId: 'home', machineId: 'computer-of-the-home-default' };

function startCrewMember(directory: DiscussionParticipantPlaceV1['directory'], homeDefault: boolean) {
  const start = projectSessionSpawnStartV1(SessionSpawnNewMachineActionInputV2Schema.parse({
    crewId: 'crew', crewRowId: 'role-only', agentTarget,
    discussionParticipant: { discussionId: 'discussion', participantSlotId: 'slot' },
    discussionPlacementFallback: { serverId: 'home', machineId: 'inviters-computer', directory },
  }), {
    managed: homeDefault ? { homeDefaults: { placement: { kind: 'machine', target: homeComputer } } } : {},
    routingFor: () => routing,
  });
  if (!start.ok) throw new Error(JSON.stringify(start.refusal));
  return { computer: start.input.executionTarget, directory: start.input.directory };
}

describe('the place a Discussion gives a Crew member that names none', () => {
  const path = { kind: 'path', path: '/inviter/work' } as const;
  const managed = { kind: 'managed' } as const;

  it('is the inviter\'s computer and folder when nothing else decides', () => {
    expect(startCrewMember(path, false)).toEqual({
      computer: { serverId: 'home', machineId: 'inviters-computer' }, directory: path });
  });

  it('keeps a managed folder on the computer the Home chose, but never a path of another computer', () => {
    const computer = homeComputer;
    expect(startCrewMember(managed, true)).toEqual({ computer, directory: managed });
    expect(startCrewMember(path, true)).toEqual({ computer, directory: undefined });
  });
});
