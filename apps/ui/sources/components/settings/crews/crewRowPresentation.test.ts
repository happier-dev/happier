import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { CrewRowV1 } from '@happier-dev/protocol/sessions';

import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { t } from '@/text';

import { crewRowChangeFacts, readCrewRowSetupEngine, readCrewRowStartAutomations, readCrewRowStartEngine } from './crewRowPresentation';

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

it('says what differs between two Custom agents, and not when a choice was made', () => {
    const claude = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' });
    const configured = (style: string, effort: string, updatedAtMs: number) => ({ mode: { value: null, updatedAtMs }, model: { value: null, updatedAtMs },
        permissionIntent: { value: null, updatedAtMs }, options: { style: { value: style, updatedAtMs }, reasoning_effort: { value: effort, updatedAtMs } } });
    const custom = (modelId: string, setup: object): CrewRowV1 => ({ rowId: 'qa', as: 'session', label: 'QA', job: '', setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({
        preferredAgentTargetKey: claude, preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: claude, modelId } }, ...setup }) } });
    const facts = (row: CrewRowV1, previous: CrewRowV1) => crewRowChangeFacts({ kind: 'changed', rowId: 'qa', row, previous }, ({ label }) => label ?? '',
        { previous: { name: 'Release', members: [previous] }, next: { name: 'Release', members: [row] } },
        engine => ({ label: `${engine?.modelId} ${engine?.effort}`, choiceLabel: null, icon: null, unavailable: false, pending: false }));
    const before = custom('fable', { configuration: configured('plain', 'low', 1), defaultPermissionModeByTargetKey: { [claude]: 'yolo' } });
    expect(facts(custom('opus', { configuration: configured('plain', 'high', 2), defaultPermissionModeByTargetKey: { [claude]: 'plan' } }), before)).toEqual([
        t('crews.changeWas', { now: 'opus high', was: 'fable low' }),
        t('crews.changeWas', { now: getPermissionModeLabel('plan'), was: getPermissionModeLabel('yolo') }),
    ]);
    expect(facts(custom('fable', { configuration: configured('dry', 'low', 2), placement: 'automatic', defaultPermissionModeByTargetKey: { [claude]: 'yolo' } }), before))
        .toEqual([t('agentInput.actionMenu.settings'), t('profiles.launchPlacement.title')]);
    // Nothing a person can see differs: the row still says its setup is another one.
    expect(facts(custom('fable', { configuration: configured('plain', 'low', 2), defaultPermissionModeByTargetKey: { [claude]: 'yolo' } }), before)).toEqual([t('crews.customSetup')]);
});
