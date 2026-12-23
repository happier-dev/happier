import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { CrewRowV1 } from '@happier-dev/protocol/sessions';

import { readCrewRowSetupEngine, readCrewRowStartEngine } from './crewRowPresentation';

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
