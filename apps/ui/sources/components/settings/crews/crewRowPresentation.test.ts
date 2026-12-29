import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { CrewRowV1 } from '@happier-dev/protocol/sessions';

import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { readCrewRowSetupEngine, readCrewRowStartAutomations, readCrewRowStartEngine } from './crewRowPresentation';

it('keeps the authored Setup engine distinct from the Role and hides an unopened reference', () => {
    const targetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' });
    const row: CrewRowV1 = { rowId: 'qa', as: 'session', roleId: 'qa', job: '' };
    const role = { agentTargetKey: targetKey, modelId: 'role-engine', effort: 'low' };
    const custom: CrewRowV1 = { ...row, setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({ preferredAgentTargetKey: targetKey,
        preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: 'row-engine' } },
    }) } };
    expect(readCrewRowSetupEngine(row, role)).toBe(role);
    expect(readCrewRowSetupEngine(custom, role)).toMatchObject({ agentTargetKey: targetKey, modelId: 'row-engine' });
    expect(readCrewRowSetupEngine({ ...row, setup: { kind: 'preset', presetId: 'unavailable', presetName: 'Private Setup' } }, role))
        .toBeUndefined();
});

it('starts on the Role engine when the Setup names no Agent, and claims nothing for a Setup it cannot read', () => {
    const role = { agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }), modelId: 'role-engine' };
    const start = (setup: CrewRowV1['setup']) => readCrewRowStartEngine({ setup }, role, undefined);
    expect(start({ kind: 'custom', setup: SessionSetupBodyV1Schema.parse({ placement: 'automatic' }) })).toBe(role);
    expect(start({ kind: 'preset', presetId: 'unavailable', presetName: 'Private Setup' })).toBeUndefined();
    expect(start({ kind: 'crew', crewId: 'website', crewName: 'Website' })).toBeUndefined();
});

it('counts the Automations a start brings from its preset and Role, and none while either is not open here', () => {
    const automation = SessionInitialTriggerV1Schema.parse({
        target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
        trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'firstMatch' } },
        onComplete: { kind: 'originating_session' },
    });
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'careful', name: 'Careful', automations: [automation], createdAt: 1, updatedAt: 1 });
    const role = { enabled: true, automations: [automation] };
    const count = (row: Pick<CrewRowV1, 'roleId' | 'setup'>, openRole: typeof role | undefined, presets = [preset]) =>
        readCrewRowStartAutomations(row, openRole, presets)?.length ?? 0;
    const setup = { kind: 'preset' as const, presetId: 'careful', presetName: 'Careful' };
    expect(count({ roleId: 'qa' }, role)).toBe(1);
    expect(count({ setup }, undefined)).toBe(1);
    expect(count({ setup }, undefined, [])).toBe(0);
    expect(count({ roleId: 'qa', setup }, undefined)).toBe(0);
    expect(count({ setup: { kind: 'crew', crewId: 'docs', crewName: 'Docs' } }, undefined)).toBe(0);
});
