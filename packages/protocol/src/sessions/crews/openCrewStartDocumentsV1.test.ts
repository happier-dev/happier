import { expect, it } from 'vitest';

import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import type { ResolvedRoleV1 } from '../../prompts/roles/rolesV1.js';
import { CrewArtifactV1Schema } from './crewArtifactV1.js';
import { openCrewStartDocumentsV1 } from './openCrewStartDocumentsV1.js';

it.each(['direct', 'nested'] as const)('opens independent requester documents together for a %s Crew start', async kind => {
  const role = (roleId: string): ResolvedRoleV1 => ({
    roleId, name: roleId, instructions: roleInstructionsFromTextV1('Review the change.'),
    engine: { agentTargetKey: 'agent:happier.agent.codex/codex' }, runsAs: { kind: 'session' },
    workspaceWrites: 'allow', secondOpinion: 'off', enabled: true,
  });
  const crew = CrewArtifactV1Schema.parse({ name: 'Delivery',
    lead: { rowId: 'lead', roleId: 'reviewer', as: 'session', job: 'Lead review',
      setup: { kind: 'preset', presetId: 'review-preset', presetName: 'Review' } },
    members: [{ rowId: 'check-tests', label: 'Tester', as: 'subagent', job: 'Verify tests' }],
    needs: { software: [], connectedAccounts: [], mcpServers: [{
      key: 'checks', name: 'Checks', requirement: 'required', purpose: 'Read checks', skipConsequence: 'Check locally',
      definition: { name: 'checks', transport: 'stdio', stdio: { command: { kind: 'literal', value: 'checks' }, args: [] },
        env: {}, inputs: [] },
    }] },
  });
  const events: string[] = [];
  const read = async <T>(name: string, value: T): Promise<T> => {
    events.push('open ' + name);
    await Promise.resolve();
    events.push('settled ' + name);
    return value;
  };

  const result = await openCrewStartDocumentsV1(kind === 'direct' ? { kind: 'session', crewId: 'delivery' } : {
    kind: 'session', crewRowId: 'assigned', parent: { sessionId: 'parent',
      crew: { source: { kind: 'session_edit', sessionId: 'parent' }, rows: [{
        rowId: 'assigned', roleId: 'assignment-role', as: 'session', job: 'Review delivery',
        setup: { kind: 'crew', crewId: 'delivery', crewName: 'Delivery' },
      }] },
    },
  }, {
    roles: {},
    openCrew: id => read(id, { ok: true, crew, revision: { headerVersion: 2, bodyVersion: 3 } }),
    openRole: id => read(id, { ok: true, role: role(id) }),
    readRecipientChoices: id => read(id + ' choices', { software: [], mcpServers: [{ key: 'checks', serverId: 'recipient-checks' }] }),
    openPreset: id => read(id, { ok: true, preset: LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id, name: 'Review', createdAt: 1, updatedAt: 1, toolCalls: 'hidden',
    }) }),
  });

  expect(result).toMatchObject({
    ok: true, role: { roleId: 'reviewer' }, rowPreset: { id: 'review-preset' },
    row: { capabilitySelection: { mcp: { forceIncludeServerIds: ['recipient-checks'] } } },
    crew: { rows: crew.members }, startedCrewRow: { rowId: kind === 'direct' ? 'lead' : 'assigned' },
  });
  const opened = events.filter(event => event.startsWith('open '));
  expect(opened.sort()).toEqual([
    ...(kind === 'nested' ? ['open assignment-role'] : []),
    'open delivery', 'open delivery choices', 'open review-preset', 'open reviewer',
  ]);
  if (kind === 'nested') expect(events.indexOf('open delivery')).toBeLessThan(events.indexOf('settled assignment-role'));
  for (const name of ['delivery choices', 'review-preset']) {
    expect(events.indexOf('open ' + name), events.join(', ')).toBeLessThan(events.indexOf('settled reviewer'));
  }
});
