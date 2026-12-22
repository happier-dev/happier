import { expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { resolveRoleDefinitionV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { RoleInstructionsOverrideV1Schema } from '../../prompts/roles/rolesV1.js';
import { SessionInitialTriggerV1Schema } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { projectSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';
import { SessionSpawnNewActionInputV2Schema } from './sessionSpawnNewInputV2.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target, key: buildBackendTargetKeyV2(target) };
const workflow = { kind: 'workflow', ref: 'builtin:review-and-converge' } as const;
const afterTurn = SessionInitialTriggerV1Schema.parse({ target: workflow,
  trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'firstMatch' } },
  onComplete: { kind: 'originating_session' },
});
const atBirth = SessionInitialTriggerV1Schema.parse({ target: workflow,
  trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } },
  onComplete: { kind: 'originating_session' },
});

function startFacts() {
  const override = RoleInstructionsOverrideV1Schema.parse({ roleId: 'assistant', automations: [afterTurn, atBirth] });
  const role = resolveRoleDefinitionV1({ roleId: 'assistant', settingsOverrides: { assistant: override } });
  if (!role.ok) throw new Error(role.refusal.code);
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-prep', name: 'Release prep',
    automations: [afterTurn], createdAt: 1, updatedAt: 1 });
  return { documents: { role: role.selection, preset }, managed: {}, routingFor: () => routing };
}

it('prepares one shared Role and Preset automation and retains a distinct trigger for the same workflow', () => {
  const input = SessionSpawnNewActionInputV2Schema.parse({ agentTarget: target });
  const birth = projectSessionSpawnStartV1(input, startFacts());
  expect(birth).toMatchObject({ ok: true, input: { initialTriggers: [afterTurn, atBirth] } });
});

it('prepares a Discussion participant without arming the Role or Preset automations', () => {
  const input = SessionSpawnNewActionInputV2Schema.parse({ agentTarget: target,
    discussionParticipant: { discussionId: 'discussion-a', participantSlotId: 'participant-a' } });
  const birth = projectSessionSpawnStartV1(input, startFacts());
  expect(birth.ok && birth.input.initialTriggers).toBeUndefined();
});
