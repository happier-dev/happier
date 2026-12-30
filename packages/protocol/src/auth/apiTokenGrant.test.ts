import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 } from './apiTokenActionIdsV1.js';
import { ACTION_INVOKE_ACTION_ID_V1, isApprovalRequestObservationActionIdV1, SESSION_WORK_CAPACITY_SET_ACTION_ID_V1 } from '../actions/actionIds.js';
import { evaluateApiTokenActionDiscoveryV1, getActionSpec, listActionSpecs, projectSessionSpawnNewApiRequest, resolveActionExecutionPlacementForInput } from '../actions/actionSpecs.js';
import { DECISION_ACTION_IDS } from '../actions/actionIds.js';
import { MACHINE_SERVICE_CONTROL_ACTION_ID } from '../local/services/actionIdsV1.js';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '../machines/managed/repairActionIdsV1.js';
import { MACHINE_REBOOT_ACTION_IDS } from '../machines/rebootActionIdsV1.js';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '../workflows/workflowEffectActionIdsV1.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../bots/templates/botTemplateActionIdsV1.js';
import { AccountProviderConnectionSessionModelRefV2Schema } from '../providers/selection/schemas.js';
import { projectSessionSpawnNewActionInputV2, SessionSpawnNewInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import {
  API_TOKEN_FULL_GRANT_V1 as full, ApiTokenGrantV1Schema,
  StoredApiTokenGrantV1Schema,
  evaluateApiTokenGrantV1 as evaluate, isApiTokenGrantWithinV1 as within,
  buildApiTokenDeploymentVersionAnswerGrantV1, isApiTokenDeploymentVersionAnswerGrantV1,
  isApiTokenDeploymentGrantV1, isModelRefGrantedV1, isPermissionModeGrantedV1, isOriginAllowedByApiTokenGrantV1,
  resolveApiTokenSessionCapabilityCeilingV1,
  resolveEffectiveApiTokenModelRefV1,
  resolveEffectiveApiTokenPermissionModeV1,
  type ApiTokenGrantV1,
  projectApiTokenSessionSpawnAdmissionV1,
  ApiTokenSessionSpawnAdmissionV1Schema,
  isApiTokenActionEffectWithinTargetV1,
  readApiTokenActionNamedTargetsV1,
} from './apiTokenGrant.js';

const modelA = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'a' };
const modelB = { ...modelA, modelId: 'b' };
const session = { kind: 'session', sessionId: 's1' } as const;
const machine = { kind: 'machine', machineId: 'm1' } as const;
const create = { machineId: 'm1', agentTargetKey: modelA.agentTargetKey, directory: 'managed', placement: { folderId: 'leads', tagIds: ['inbound'] } } as const;
const connectedServices = { v: 2, bindingsByServiceId: {
  'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'work' },
} } as const;
const spawn = {
  executionTarget: { serverId: 'home', machineId: 'm1' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
  directory: { kind: 'managed' }, organizationPlacement: create.placement,
} as const;
const grant = (patch: Partial<ApiTokenGrantV1> = {}): ApiTokenGrantV1 => ApiTokenGrantV1Schema.parse({ ...full, ...patch });

describe('API token grant admission', () => {
  it('builds and recognizes only the single-Environment version answer preset', () => {
    const grant = buildApiTokenDeploymentVersionAnswerGrantV1('env');
    expect(grant).toEqual({ ...full,
      actions: { ids: [DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1], families: [] },
      targets: { environments: ['env'], sessions: [], machines: [] },
    });
    expect(isApiTokenDeploymentVersionAnswerGrantV1(grant)).toBe(true);
    for (const other of [
      full,
      { ...grant, approve: true },
      { ...grant, actions: { ids: [DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1, 'deployments.deploy' as const], families: [] } },
      { ...grant, actions: { ids: [DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1], families: ['deployments' as const] } },
      { ...grant, targets: { environments: ['env', 'other'], sessions: [], machines: [] } },
      { ...grant, targets: { environments: ['env'], sessions: ['session'], machines: [] } },
      { ...grant, targets: { environments: ['env'], sessions: [], machines: ['computer'] } },
      { ...grant, targets: { sessions: [], machines: [] } },
    ]) expect(isApiTokenDeploymentVersionAnswerGrantV1(other)).toBe(false);
  });
  it.each([
    ['follow.get', false],
    ['follow.set', false],
    ['follow.remove', false],
    ['session.delivery.mute.set', false],
    ['session.delivery.mute.remove', false],
    ['follow.list', true],
    ['session.delivery.mute.list', true],
  ] as const)('offers %s only when it can bind the granted Session', (actionId, offered) => {
    const discover = (credential: ApiTokenGrantV1) =>
      evaluateApiTokenActionDiscoveryV1({ grant: credential, actionId, surface: 'mcp' }).ok;

    expect(discover(full)).toBe(true);
    expect(discover(grant({ targets: { sessions: ['s1'], machines: [] } }))).toBe(offered);
  });

  it('keeps a token for one computer there, also when a placement would move the work', () => {
    const project = (sessionPlacement?: unknown) => ({ ...machine, project: { machineId: 'm1', directory: '/repo', ...(sessionPlacement ? { sessionPlacement } : {}) } }) as never;
    const on = (machineId: string) => ({ kind: 'machine', target: { serverId: 'home', machineId } });
    const preset = { kind: 'preset', homeId: 'home', presetId: 'cloud' };
    const bound = grant({ targets: { sessions: [], machines: ['m1'] } });
    const run = (value: ApiTokenGrantV1, placement?: unknown) => evaluate({ grant: value, actionId: 'workflow.run.start', target: project(placement) });
    const start = (value: ApiTokenGrantV1, sessionPlacement?: unknown) => evaluate({ grant: value, actionId: 'session.spawn_new', target: machine, spawnInput: { ...spawn, sessionPlacement } });
    for (const check of [run, start]) {
      expect(check(bound)).toEqual({ ok: true });
      expect(check(bound, on('m1'))).toEqual({ ok: true });
      for (const elsewhere of [on('m2'), preset, { kind: 'managed' }]) {
        expect(check(bound, elsewhere)).toEqual({ ok: false, reason: 'target_not_granted' });
        expect(check(grant(), elsewhere)).toEqual({ ok: true });
      }
    }
    expect(start(grant({ targets: { sessions: [], machines: ['m1'] }, create }), preset)).toEqual({ ok: false, reason: 'target_not_granted' });
  });

  it('refuses a matched target until its Action catalog has loaded', () => {
    const grantEntry = new URL('./apiTokenGrant.ts', import.meta.url).href;
    const catalogEntry = new URL('../actions/actionSpecs.ts', import.meta.url).href;
    const actionIdsEntry = new URL('../actions/actionIds.ts', import.meta.url).href;
    const code = `
      const { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, evaluateApiTokenGrantV1 } =
        await import(${JSON.stringify(grantEntry)});
      const { SESSION_MESSAGE_SEND_ACTION_ID_V1 } = await import(${JSON.stringify(actionIdsEntry)});
      const request = {
        grant: ApiTokenGrantV1Schema.parse({
          ...API_TOKEN_FULL_GRANT_V1,
          targets: { sessions: ['s1'], machines: [] },
        }),
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        target: { kind: 'session', sessionId: 's1' },
      };
      const before = evaluateApiTokenGrantV1(request);
      await import(${JSON.stringify(catalogEntry)});
      const after = evaluateApiTokenGrantV1(request);
      console.log(JSON.stringify({ before, after }));
    `;
    const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
      encoding: 'utf8',
    });
    expect(JSON.parse(output)).toEqual({
      before: { ok: false, reason: 'target_not_granted' },
      after: { ok: true },
    });
  }, 120_000);

  it('stores Read-only as the one live Action ceiling and attenuates children', () => {
    const readOnly = ApiTokenGrantV1Schema.parse({ ...full, approvalProfile: { profileId: 'builtin:read_only' } });
    const limited = (id: string) => grant({ actions: { families: [], ids: [id] } });
    for (const schema of [ApiTokenGrantV1Schema, StoredApiTokenGrantV1Schema]) {
      expect(schema.parse(readOnly)).toEqual(readOnly);
      expect(schema.safeParse({ ...readOnly, approvalProfile: { profileId: 'saved-profile' } }).success).toBe(false);
      expect(schema.safeParse({ ...readOnly, actions: limited('session.list').actions }).success).toBe(false);
    }
    expect(within(readOnly, full)).toBe(true);
    expect(within(readOnly, readOnly)).toBe(true);
    expect(within(limited('session.list'), readOnly)).toBe(true);
    expect(within(full, readOnly)).toBe(false);
    expect(within(limited('scm.file.read'), readOnly)).toBe(false);
    expect(within(limited('example.read/actions/inspect'), readOnly)).toBe(false);
    expect(within(readOnly, limited('session.list'))).toBe(false);
  });

  it('defers a qualified Read-only invocation only at pre-open and uses the current definition at execution', () => {
    const readOnly = ApiTokenGrantV1Schema.parse({ ...full, approvalProfile: { profileId: 'builtin:read_only' } });
    const id = 'example.read/actions/inspect';
    const input = { actionId: 'action.invoke', contributedQualifiedId: id };
    expect(evaluate({ ...input, grant: readOnly, contributedActionAdmission: 'pre_open' }).ok).toBe(true);
    expect(evaluate({ ...input, grant: readOnly }).ok).toBe(false);
    const first = { id, safety: 'safe', sideEffectClass: 'read', returnsContent: 'none' } as const;
    const changed = { ...first, returnsContent: 'files' } as const;
    for (const [definition, allowed] of [[first, true], [changed, false]] as const) {
      const request = { ...input, contributedDefinition: definition };
      expect(evaluate({ ...request, grant: readOnly }).ok).toBe(allowed);
      expect(evaluate({ ...request, grant: grant({ actions: { families: [], ids: [id] } }) }).ok).toBe(true);
    }
  });

  it('projects only an exact preset/controller pair and excludes acquisition custody', () => {
    const acquisition = { selection: { kind: 'preset' as const, homeId: 'home', id: 'preset', revision: 3 },
      controller: { machineId: 'm1', installationId: 'install' }, requestId: 'acquire' };
    const authored = { ...spawn, sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } };
    const projected = projectApiTokenSessionSpawnAdmissionV1(authored, { managedPresetAcquisition: acquisition });
    expect(projected.managedPresetAcquisition).toEqual({ selection: acquisition.selection, controller: acquisition.controller });
    expect(ApiTokenSessionSpawnAdmissionV1Schema.parse(projected)).toEqual(projected);
    expect(() => projectApiTokenSessionSpawnAdmissionV1(spawn, { managedPresetAcquisition: acquisition })).toThrow();
    for (const patch of [{ sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'other' } },
      { executionTarget: { serverId: 'home', machineId: 'other' } },
      { executionTarget: { serverId: 'other', machineId: 'm1' } }]) {
      expect(() => projectApiTokenSessionSpawnAdmissionV1({ ...authored, ...patch }, { managedPresetAcquisition: acquisition })).toThrow();
    }
  });
  it('names a preset nobody manages as one the Home makes itself, in its own form', () => {
    const acquisition = { selection: { kind: 'preset' as const, homeId: 'home', id: 'preset', revision: 3 }, requestId: 'acquire' };
    const authored = { ...spawn, sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } };
    const projected = projectApiTokenSessionSpawnAdmissionV1(authored, { managedPresetAcquisition: acquisition });
    // The calling computer is the execution target; it is not presented as the preset's controller.
    expect(projected.managedPresetAcquisition).toEqual({ selection: acquisition.selection, madeBy: 'home' });
    expect(ApiTokenSessionSpawnAdmissionV1Schema.parse(projected)).toEqual(projected);
    const { managedPresetAcquisition: _acquisition, ...rest } = projected;
    for (const mixed of [{ selection: acquisition.selection },
      { selection: acquisition.selection, madeBy: 'home', controller: { machineId: 'm1', installationId: 'install' } }]) {
      expect(ApiTokenSessionSpawnAdmissionV1Schema.safeParse({ ...rest, managedPresetAcquisition: mixed }).success).toBe(false);
    }
    expect(() => projectApiTokenSessionSpawnAdmissionV1({ ...authored, sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'other' } },
      { managedPresetAcquisition: acquisition })).toThrow();
  });
  it('admits Automatic on every grant that names the deploy and never amplifies the saved consent', () => {
    const automatic = { ...full,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: ['staging'] },
      deployApproval: 'automatic',
    };
    const saved = ApiTokenGrantV1Schema.parse(automatic);
    expect(within(saved, full)).toBe(false);
    expect(within(saved, saved)).toBe(true);
    const { deployApproval: _approval, ...ask } = automatic;
    expect(within(ApiTokenGrantV1Schema.parse(ask), saved)).toBe(true);
    for (const patch of [
      { approve: true }, { actions: { families: [], ids: ['deployments.deploy', 'session.list'] } }, { targets: null },
      { targets: { sessions: ['session-a'], machines: ['machine-a'], environments: ['staging', 'production'] } },
      { actions: { families: ['deployments'], ids: [] } },
    ]) expect(ApiTokenGrantV1Schema.safeParse({ ...automatic, ...patch }).success).toBe(true);
    for (const actions of [null, { families: [], ids: ['session.list'] }]) {
      expect(ApiTokenGrantV1Schema.safeParse({ ...automatic, actions }).success).toBe(false);
    }
    const production = ApiTokenGrantV1Schema.parse({ ...automatic,
      targets: { sessions: [], machines: [], environments: ['production'] },
    });
    expect(within(production, saved)).toBe(false);
  });
  it('admits only exact Environment operands without granting their controller Machine', () => {
    const g = ApiTokenGrantV1Schema.parse({ ...full,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: ['staging'] },
    });
    for (const actionId of ['deployments.deploy', 'action.operations.get']) {
      expect(evaluate({ grant: g, actionId, environmentId: 'staging' })).toEqual({ ok: true });
      expect(evaluate({ grant: g, actionId, environmentId: 'staging', environmentAdmission: 'pre_open', target: machine }))
        .toEqual({ ok: true });
      for (const environmentId of [undefined, null, '', 'production', ' staging', { id: 'staging' }]) {
        expect(evaluate({ grant: g, actionId, environmentId, target: machine, targetMachineId: 'm1' }).ok).toBe(false);
        expect(evaluate({ grant: g, actionId, environmentId, environmentAdmission: 'pre_open', target: machine }).ok).toBe(false);
      }
    }
    expect(evaluate({ grant: g, actionId: 'action.spec.get' })).toEqual({ ok: true });
    expect(evaluate({ grant: g, actionId: 'session.message.send', target: machine }).ok).toBe(false);
    const controllerGrant = grant({ targets: { sessions: [], machines: ['m1'] } });
    expect(evaluate({ grant: controllerGrant, actionId: 'deployments.deploy', environmentId: 'staging', target: machine }).ok).toBe(false);
    expect(evaluate({ grant: full, actionId: 'deployments.deploy', environmentId: 'staging' })).toEqual({ ok: true });
  });
  it('gives a token for one Environment exactly the rollback, restart or backup the person named, there and nowhere else', () => {
    const named = ['deployments.rollback', 'deployments.restart', 'deployments.backups.run'];
    const ci = (ids: string[], machines: string[] = []) => ApiTokenGrantV1Schema.parse({ ...full,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get', ...ids] },
      targets: { sessions: [], machines, environments: ['staging'] },
    });
    for (const actionId of named) {
      expect(evaluate({ grant: ci([actionId]), actionId, environmentId: 'staging', target: machine })).toEqual({ ok: true });
      expect(evaluate({ grant: ci([actionId]), actionId, environmentId: 'staging', environmentAdmission: 'pre_open', target: machine }))
        .toEqual({ ok: true });
      // Holding the computer too does not open another Environment that runs on it.
      for (const g of [ci([actionId]), ci([actionId], ['m1'])]) for (const environmentId of [undefined, 'production', ' staging']) {
        expect(evaluate({ grant: g, actionId, environmentId, target: machine, targetMachineId: 'm1' }), String(environmentId))
          .toEqual({ ok: false, reason: 'environment_not_granted' });
      }
      expect(evaluate({ grant: ci([actionId], ['m1']), actionId, target: machine, targetMachineId: 'm1' }))
        .toEqual({ ok: false, reason: 'environment_not_granted' });
      // Nothing is given that was not named.
      expect(evaluate({ grant: ci(named.filter(id => id !== actionId)), actionId, environmentId: 'staging', target: machine }))
        .toEqual({ ok: false, reason: 'action_not_granted' });
      // A token for a computer keeps the reach the person gave it.
      const computer = grant({ actions: { families: [], ids: [actionId] }, targets: { sessions: [], machines: ['m1'] } });
      expect(evaluate({ grant: computer, actionId, environmentId: 'staging', target: machine })).toEqual({ ok: true });
      expect(evaluate({ grant: computer, actionId, environmentId: 'staging', target: { kind: 'machine', machineId: 'm2' } }).ok).toBe(false);
      const reader = grant({ actions: { families: [], ids: ['action.operations.get'] }, targets: { sessions: [], machines: ['m1'] } });
      expect(evaluate({ grant: reader, actionId: 'action.operations.get', environmentId: 'staging', target: machine })).toEqual({ ok: true });
      expect(evaluate({ grant: reader, actionId: 'action.operations.get', environmentId: 'staging', target: { kind: 'machine', machineId: 'm2' } }).ok).toBe(false);
    }
  });
  it('keeps every token made to deploy one Environment recognizable, with and without more work', () => {
    const token = (ids: string[], more = {}) => ({ ...full, actions: { families: [], ids },
      targets: { sessions: [], machines: [], environments: ['staging'] }, ...more });
    for (const ids of [['deployments.deploy', 'action.operations.get'],
      ['deployments.deploy', 'action.operations.get', 'deployments.rollback', 'deployments.backups.run']]) {
      expect(isApiTokenDeploymentGrantV1(token(ids))).toBe(true);
    }
    for (const other of [token(['deployments.rollback']), token(['deployments.deploy', 'session.list']),
      token(['deployments.deploy'], { targets: { sessions: [], machines: ['m1'], environments: ['staging'] } }),
      token(['deployments.deploy'], { targets: { sessions: [], machines: [], environments: ['staging', 'production'] } })]) {
      expect(isApiTokenDeploymentGrantV1(other)).toBe(false);
    }
  });
  it('rejects unknown Environment operands and opaque admission outside its declared Actions', () => {
    for (const environmentId of [undefined, null, '', ' staging', { id: 'staging' }]) {
      expect(evaluate({ grant: full, actionId: 'deployments.deploy', environmentId }).ok).toBe(false);
    }
    expect(evaluate({ grant: full, actionId: 'session.message.send', target: machine,
      environmentId: 'staging', environmentAdmission: 'pre_open' }).ok).toBe(false);
    expect(evaluate({ grant: full, actionId: 'action.spec.get', environmentId: { id: 'staging' } }).ok).toBe(false);
  });
  it('keeps telemetry setup on ordinary Machine grants without widening Environment-only CI authority', () => {
    const actionId = 'deployments.environments.telemetry.set';
    const root = { actions: { families: [], ids: [actionId] } };
    const machineGrant = grant({ ...root, targets: { sessions: [], machines: ['m1'] } });
    expect(evaluate({ grant: machineGrant, actionId, target: machine,
      environmentId: 'staging' })).toEqual({ ok: true });
    expect(evaluate({ grant: machineGrant, actionId, target: machine,
      environmentId: 'staging', environmentAdmission: 'pre_open' }).ok).toBe(false);
    expect(evaluate({ grant: machineGrant, actionId, target: { kind: 'machine', machineId: 'other' },
      environmentId: 'staging' }).ok).toBe(false);
    const ciGrant = grant({ ...root, targets: { sessions: [], machines: [], environments: ['staging'] } });
    expect(evaluate({ grant: ciGrant, actionId, target: machine, environmentId: 'staging' }).ok).toBe(false);
  });
  it('preserves Environment authority when narrowing a child grant', () => {
    const parent = ApiTokenGrantV1Schema.parse({ ...full,
      targets: { sessions: [], machines: [], environments: ['staging', 'preview'] },
    });
    const child = ApiTokenGrantV1Schema.parse({ ...parent,
      actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
      targets: { sessions: [], machines: [], environments: ['staging'] },
    });
    expect(within(child, parent)).toBe(true);
    expect(within(child, full)).toBe(true);
    expect(within(parent, child)).toBe(false);
    expect(within({ ...child, targets: null }, child)).toBe(false);
    expect(within(child, grant({ targets: { sessions: [], machines: ['staging'] } }))).toBe(false);
    expect(within(grant({ targets: { sessions: ['s1'], machines: [] } }), parent)).toBe(false);
  });
  it('restricts run-now to exact Automation IDs without replacing Machine admission', () => {
    const g = ApiTokenGrantV1Schema.parse({ ...full,
      actions: { families: [], ids: ['workflow.trigger.run_now'] },
      targets: { sessions: [], machines: ['m1'] }, automationIds: ['brief'],
    });
    const request = { grant: g, actionId: 'workflow.trigger.run_now', target: machine };
    expect(evaluate({ ...request, automationId: 'brief' })).toEqual({ ok: true });
    expect(evaluate({ ...request, automationAdmission: 'pre_open' })).toEqual({ ok: true });
    expect(evaluate({ ...request, automationAdmission: 'pre_open', automationId: 'other' }))
      .toEqual({ ok: false, reason: 'automation_not_granted' });
    expect(evaluate({ ...request, automationAdmission: 'pre_open', target: { kind: 'machine', machineId: 'm2' } }))
      .toEqual({ ok: false, reason: 'target_not_granted' });
    for (const automationId of [undefined, null, '', 'other', ' brief', { id: 'brief' }]) {
      expect(evaluate({ ...request, automationId })).toEqual({ ok: false, reason: 'automation_not_granted' });
    }
    expect(evaluate({ ...request, automationId: 'brief', target: { kind: 'machine', machineId: 'm2' } }))
      .toEqual({ ok: false, reason: 'target_not_granted' });
    expect(evaluate({ grant: full, actionId: 'workflow.trigger.run_now', target: machine })).toEqual({ ok: true });
    expect(within(g, full)).toBe(true);
    expect(within({ ...g, automationIds: ['other'] }, g)).toBe(false);
    expect(within({ ...g, automationIds: null }, g)).toBe(false);
    expect(within({ ...g, automationIds: undefined }, g)).toBe(false);
    expect(within(g, g)).toBe(true);
    for (const automationIds of [[], ['brief', 'brief'], [''], { ids: ['brief'] }]) {
      expect(ApiTokenGrantV1Schema.safeParse({ ...full, automationIds }).success).toBe(false);
    }
  });
  it('projects only canonical creation admission facts without prompt or startup custody', () => {
    const authored = { ...spawn, connectedServices, creationKey: 'start', initialInput: { text: 'private prompt' },
      agentSessionStartupInstructionsV1: { v: 1, id: 'managed.start', revision: 1, instructions: 'Private startup instructions' } };
    // Canonical spawn parsing remains the owner of the authored input; no new
    // parser or policy engine is introduced by the public projection.
    expect(projectApiTokenSessionSpawnAdmissionV1(authored))
      .toEqual({ ...spawn, connectedServices });
    const facts = projectApiTokenSessionSpawnAdmissionV1(authored);
    const withSetup = projectApiTokenSessionSpawnAdmissionV1({ ...authored, machineSetupPlanInput: {
      homeId: 'home', machineId: 'm1', sources: [{ kind: 'direct', setup: { scripts: [{ body: 'private setup' }] } }],
    } });
    expect(withSetup).toEqual({ ...facts, machineSetupRequested: true });
    expect(withSetup).not.toHaveProperty('machineSetupPlanInput');
    const creationGrant = grant({ create: { ...create, connectedServices } });
    expect(evaluate({ grant: creationGrant, actionId: 'session.spawn_new', target: machine, spawnInput: facts }))
      .toEqual(evaluate({ grant: creationGrant, actionId: 'session.spawn_new', target: machine,
        spawnInput: { ...spawn, connectedServices } }));
    expect(facts).not.toHaveProperty('initialInput');
    expect(facts).not.toHaveProperty('agentSessionStartupInstructionsV1');
    const { directory: _directory, ...withoutFolder } = authored;
    expect(evaluate({ grant: creationGrant, actionId: 'session.spawn_new', target: machine,
      spawnInput: projectApiTokenSessionSpawnAdmissionV1(withoutFolder) })).toEqual({ ok: false, reason: 'create_not_granted' });
  });
  it('admits projected API creation against the verified pre-open Machine target without weakening execution checks', () => {
    const publicSpawn = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse(spawn));
    const projected = projectSessionSpawnNewApiRequest(publicSpawn);
    expect(projectApiTokenSessionSpawnAdmissionV1(spawn)).toEqual(spawn);
    expect(() => projectApiTokenSessionSpawnAdmissionV1(publicSpawn as never)).toThrow();
    const creationGrant = grant({ create });
    const request = {
      grant: creationGrant, actionId: 'session.spawn_new',
      target: projected.target, spawnInput: projected.input,
    };
    expect(evaluate({ ...request, contributedActionAdmission: 'pre_open', sessionSpawnInputKind: 'public_api' }))
      .toEqual({ ok: true });
    expect(evaluate({
      grant: creationGrant,
      actionId: 'session.spawn_new',
      target: machine,
      spawnInput: spawn,
      contributedActionAdmission: 'pre_open',
      sessionSpawnInputKind: 'canonical_admission',
    })).toEqual({ ok: true });
    expect(evaluate(request)).toEqual({ ok: false, reason: 'create_not_granted' });
    expect(evaluate({ ...request, target: { kind: 'machine', machineId: 'm2' },
      contributedActionAdmission: 'pre_open', sessionSpawnInputKind: 'public_api' }))
      .toEqual({ ok: false, reason: 'create_not_granted' });
    expect(evaluate({ ...request, spawnInput: { ...projected.input,
      organizationPlacement: { sectionId: 'other', tagIds: [] } },
      contributedActionAdmission: 'pre_open', sessionSpawnInputKind: 'public_api' }))
      .toEqual({ ok: false, reason: 'create_not_granted' });
    expect(evaluate({ ...request, spawnInput: { ...spawn,
      executionTarget: { serverId: 'home', machineId: 'm2' } },
      contributedActionAdmission: 'pre_open', sessionSpawnInputKind: 'public_api' }))
      .toEqual({ ok: false, reason: 'create_not_granted' });
    for (const deniedInput of [
      { ...projected.input, executionTarget: null },
      { ...projected.input, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      { ...projected.input, directory: { kind: 'path', path: '/other' } },
    ]) {
      expect(evaluate({ ...request, spawnInput: deniedInput,
        contributedActionAdmission: 'pre_open', sessionSpawnInputKind: 'public_api' }))
        .toEqual({ ok: false, reason: 'create_not_granted' });
    }
  });
  it('requires an input-capable token before attaching a manager during direct or template Session creation', () => {
    const managedSpawn = { ...spawn, manager: { sessionId: 's1' } };
    for (const request of [
      { actionId: 'session.spawn_new', spawnInput: managedSpawn },
      { actionId: BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, spawnInput: { creation: managedSpawn } },
    ]) {
      const scoped = grant({ actions: { families: [], ids: [request.actionId] },
        targets: { sessions: ['s1'], machines: ['m1'] } });
      expect(evaluate({ ...request, grant: scoped, target: machine }))
        .toEqual({ ok: false, reason: 'action_not_granted', deniedActionId: 'session.message.send' });
      expect(evaluate({ ...request, spawnInput: request.actionId === 'session.spawn_new' ? spawn : { creation: spawn },
        grant: scoped, target: machine })).toEqual({ ok: true });
      expect(evaluate({ ...request, grant: grant({ actions: { families: [], ids: [request.actionId, 'session.turn.cancel'] },
        targets: { sessions: ['s1'], machines: ['m1'] } }), target: machine })).toEqual({ ok: true });
      expect(evaluate({ ...request, grant: full, target: machine })).toEqual({ ok: true });
    }
  });
  it('chooses only models for the requested agent and refuses an empty agent-specific grant', () => {
    const other = { ...modelA, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'codex-model' };
    expect(resolveEffectiveApiTokenModelRefV1({ models: [modelA, other] }, undefined, other.agentTargetKey)).toEqual(other);
    expect(resolveEffectiveApiTokenModelRefV1({ models: [modelA, other] }, modelA, other.agentTargetKey)).toEqual(other);
    expect(resolveEffectiveApiTokenModelRefV1({ models: [modelA] }, undefined, other.agentTargetKey)).toBeNull();
    expect(resolveEffectiveApiTokenModelRefV1(full, undefined, other.agentTargetKey)).toBe('automatic');
  });
  it('shares permission defaults, retains permitted choices and falls back in grant order', () => {
    expect(resolveEffectiveApiTokenPermissionModeV1({ permissionModes: null })).toBe('default');
    expect(resolveEffectiveApiTokenPermissionModeV1({ permissionModes: ['plan', 'default'] })).toBe('plan');
    expect(resolveEffectiveApiTokenPermissionModeV1({ permissionModes: ['plan', 'default'] }, 'default')).toBe('default');
    expect(resolveEffectiveApiTokenPermissionModeV1({ permissionModes: ['plan'] }, 'bypassPermissions')).toBe('plan');
    expect(resolveEffectiveApiTokenPermissionModeV1({ permissionModes: ['default'] }, 'safe-yolo')).toBe('default');
    expect(resolveEffectiveApiTokenPermissionModeV1({ permissionModes: [] })).toBeNull();
  });
  it('requires the bound creation machine to belong to restricted targets', () => {
    expect(ApiTokenGrantV1Schema.safeParse({ ...full, create,
      targets: { sessions: ['s1'], machines: ['m2'] } }).success).toBe(false);
    expect(ApiTokenGrantV1Schema.safeParse({ ...full, create,
      targets: { sessions: [], machines: ['m1'] } }).success).toBe(true);
    expect(ApiTokenGrantV1Schema.safeParse({ ...full, create }).success).toBe(true);
  });
  it('does not impose a grant-local capacity on canonical target identities', () => {
    const sessionId = 'session-'.repeat(80);
    const machineId = 'machine-'.repeat(80);
    const admitted = ApiTokenGrantV1Schema.safeParse({ ...full,
      targets: { sessions: [sessionId], machines: [machineId] },
    });
    expect(admitted.success).toBe(true);
    if (!admitted.success) throw new Error('Expected unrestricted-length target identities');
    expect(evaluate({ grant: admitted.data, actionId: 'session.message.send',
      target: { kind: 'session', sessionId } })).toEqual({ ok: true });
    expect(within(admitted.data, full)).toBe(true);
  });
  it('uses action ids, canonical families and explicit contributed ids', () => {
    const g = grant({ actions: { families: ['messaging'], ids: ['example/action'] } });
    expect(evaluate({ grant: g, actionId: 'session.message.send', target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: g, actionId: 'session.goal.set', target: session })).toEqual({ ok: false, reason: 'action_not_granted' });
    expect(evaluate({ grant: full, actionId: 'action.invoke', contributedQualifiedId: 'example/action', target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: g, actionId: 'action.invoke', contributedQualifiedId: 'example/action', target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: g, actionId: 'action.spec.search' })).toEqual({ ok: true });
  });

  it('requires targets and resolves session membership through the granted machine', () => {
    const g = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    expect(evaluate({ grant: g, actionId: 'session.message.send' })).toEqual({ ok: false, reason: 'target_required' });
    expect(evaluate({ grant: g, actionId: 'session.message.send', target: { kind: 'session', sessionId: 's2' } })).toEqual({ ok: false, reason: 'target_not_granted' });
    expect(evaluate({ grant: g, actionId: 'session.message.send', target: { kind: 'session', sessionId: 's2' }, targetMachineId: 'm1' })).toEqual({ ok: true });
  });

  it('lets a limited token list Sessions without naming one, and nothing else', () => {
    const target = (machineId: string) => ({ kind: 'machine', machineId } as const);
    const withComputer = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const sessionsOnly = grant({ targets: { sessions: ['s1'], machines: [] } });
    for (const g of [withComputer, sessionsOnly, grant({ targets: { sessions: [], machines: ['m1'] } })]) {
      expect(evaluate({ grant: g, actionId: 'session.list' })).toEqual({ ok: true });
      for (const actionId of ['follow.preview', 'machines.list', 'projects.list', 'artifact.list', 'workflow.run.list', 'discussion.list']) {
        expect(evaluate({ grant: g, actionId }), actionId).toEqual({ ok: false, reason: 'target_required' });
      }
    }
    // A computer in the grant is the only one that opens its list. Without one, the computer is only the way to the list.
    expect(evaluate({ grant: withComputer, actionId: 'session.list', target: target('m1') })).toEqual({ ok: true });
    expect(evaluate({ grant: withComputer, actionId: 'session.list', target: target('m2') })).toEqual({ ok: false, reason: 'target_not_granted' });
    expect(evaluate({ grant: sessionsOnly, actionId: 'session.list', target: target('m2') })).toEqual({ ok: true });
    expect(evaluate({ grant: sessionsOnly, actionId: 'artifact.list', target: target('m2') })).toEqual({ ok: false, reason: 'target_not_granted' });
    expect(evaluate({ grant: grant({ actions: { families: [], ids: ['machines.list'] }, targets: { sessions: ['s1'], machines: [] } }),
      actionId: 'session.list' })).toEqual({ ok: false, reason: 'action_not_granted' });
    expect(evaluate({ grant: grant({ targets: { sessions: [], machines: [], environments: ['production'] } }), actionId: 'session.list' }))
      .toEqual({ ok: false, reason: 'target_required' });
  });

  it('keeps every read that answers for the whole Account from a limited token on its own computer', () => {
    const limited = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const reads = listActionSpecs().filter(spec => spec.executionPlacement === 'account' && spec.sideEffectClass === 'read' && !spec.serverTransport
      // Approvals have their own switch in the grant.
      && !isApprovalRequestObservationActionIdV1(spec.id));
    expect(reads.filter(spec => !evaluate({ grant: limited, actionId: spec.id, target: machine }).ok).map(spec => spec.id).sort()).toEqual([
      'actions.policy.get', 'artifact.folders.list', 'artifact.list', 'automation.conversation.targets.list', 'automation.event.sources.list',
      'boards.list', 'connectedServices.accounts.list', 'crews.list', 'deployments.suggestions.catalog', 'discussion.candidates.list',
      'follow.preview', 'home.hub.layout.get', 'launch_profiles.search', 'machines.activity.list', 'machines.resources.outcomes.read',
      'machines.vitals.summaries.list', 'mcp.servers.list', 'memory.list', 'notifications.webhooks.list', 'plugins.permissions.grants.list',
      'projects.list', 'projects.sessionDefaults.get', 'projects.trust.list', 'prompts.invocations.list', 'prompts.library.list',
      'registries.items.list', 'registries.sources.list', 'remote_hosts.list', 'reviews.comments.list', 'roles.list', 'secrets.list',
      'skills.list', 'storage.inventory.read', 'tasks.internal.list', 'testInbox.address.create',
      'usage.export', 'usage.query', 'usage.recap.compose',
      'usage.recap.private.compose', 'workflow.activity.list', 'workflow.definition.list', WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1,
      'workflow.run.list', 'workflow.subjects.list',
      'workflow.trigger.list', 'workspace.sync.relationships.list',
    ]);
    for (const spec of reads) expect(evaluate({ grant: grant(), actionId: spec.id, target: machine }), spec.id).toEqual({ ok: true });
    expect(evaluate({ grant: limited, actionId: 'secrets.list', target: session })).toEqual({ ok: false, reason: 'target_not_granted' });
    // Usage answers a token limited to Environments with those Environments only.
    expect(evaluate({ grant: grant({ targets: { sessions: [], machines: ['m1'], environments: ['staging'] } }), actionId: 'usage.query', target: machine })).toEqual({ ok: true });
    // The computer that opens the list of Provider connections answers for itself, never with the Account's.
    expect(isApiTokenActionEffectWithinTargetV1(limited, 'providers.connections.describe', machine, 'machine')).toBe(true);
    expect(isApiTokenActionEffectWithinTargetV1(limited, 'providers.connections.describe', machine, 'account')).toBe(false);
    expect(evaluate({ grant: limited, actionId: 'workflow.run.start', target: machine })).toEqual({ ok: true });
  });

  it('lets a token for a Session read what Home keeps for that Session, not the form for the whole Account', () => {
    const limited = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const reads = listActionSpecs().filter(spec => spec.executionPlacement === 'account' && spec.sideEffectClass === 'read' && spec.serverTransport
      && evaluate({ grant: limited, actionId: spec.id, target: session }).ok && !evaluate({ grant: limited, actionId: spec.id, target: machine }).ok);
    expect(reads.map(spec => spec.id).sort()).toEqual(['follow.list', 'session.delivery.mute.list']);
    const within = (actionId: string, input: unknown) => isApiTokenActionEffectWithinTargetV1(limited, actionId, session, undefined, input);
    expect(within('follow.list', { direction: 'following', receiver: { kind: 'session', sessionId: 's1' } })).toBe(true);
    expect(within('follow.list', { direction: 'followers', source: { kind: 'session', sessionId: 's1' } })).toBe(true);
    expect(within('follow.list', { direction: 'following', receiver: { kind: 'account' } })).toBe(false);
    expect(within('session.delivery.mute.list', { receiver: { kind: 'account' } })).toBe(false);
  });

  it('limits SSH repair to the selected Machine like reboot and service control', () => {
    const elsewhere = { kind: 'machine', machineId: 'm2' } as const;
    for (const actionId of [...MACHINE_REBOOT_ACTION_IDS, MACHINE_SERVICE_CONTROL_ACTION_ID, ...Object.values(MACHINE_REPAIR_ACTION_IDS_V1)]) {
      const limited = grant({ actions: { families: [], ids: [actionId] }, targets: { sessions: [], machines: ['m1'] } });
      expect(evaluate({ grant: limited, actionId, target: machine }), actionId).toEqual({ ok: true });
      expect(evaluate({ grant: limited, actionId, target: elsewhere }), actionId).toEqual({ ok: false, reason: 'target_not_granted' });
      expect(evaluate({ grant: limited, actionId }), actionId).toEqual({ ok: false, reason: 'target_required' });
    }
  });

  it('lets a limited token change only what names a Session or Machine, and a full one everything its person picked', () => {
    const limited = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const changes = listActionSpecs().filter(spec => spec.executionPlacement === 'account' && (spec.serverTransport || spec.sideEffectClass === 'danger' || spec.sideEffectClass === 'external')
      && spec.sideEffectClass !== 'read' && (spec.surfaces.mcp || spec.surfaces.api));
    expect(changes.filter(spec => evaluate({ grant: limited, actionId: spec.id, target: machine }).ok).map(spec => spec.id).sort()).toEqual([
      'deployments.environments.create', 'deployments.environments.update', 'deployments.teardown', 'follow.remove',
      'follow.set', 'machines.access.grant.remove', 'machines.access.grant.set', 'machines.access.leave',
      'machines.alwaysOn.enrollment.set', 'machines.driveReach.set', 'machines.maintenance.set', 'machines.remove',
      MACHINE_REPAIR_ACTION_IDS_V1.disable, MACHINE_REPAIR_ACTION_IDS_V1.reboot, MACHINE_REPAIR_ACTION_IDS_V1.restart,
      'machines.replacement.clear', 'machines.replacement.set', 'session.access.context.set',
      'session.access.grant.remove', 'session.access.grant.set', 'session.attention.set', 'session.coordinator.enable',
      'session.delete', 'session.delivery.mute.remove', 'session.delivery.mute.set', 'session.exchange.control',
      'session.folder.set', 'session.manager.set', 'session.organization.pin.set', 'session.pending.action.set',
      'session.pending.dismiss', 'session.pending.markHandled', 'session.pending.requeue', 'session.pending.resetStart.cancel',
      'session.pending.resetStart.set', 'session.pending.sendAsNew', 'session.pending.withdraw', 'session.public_link.create',
      'session.public_link.remove', 'session.read_state.set', 'session.responsibility.set', 'session.retention.copy.delete',
      'session.retention.leaving.keep', 'session.tags.set', 'workflow.trigger.run_now',
    ]);
    const sessionOnly = grant({ actions: { families: [], ids: [SESSION_WORK_CAPACITY_SET_ACTION_ID_V1] }, targets: { sessions: ['s1'], machines: [] } });
    expect(evaluate({ grant: sessionOnly, actionId: SESSION_WORK_CAPACITY_SET_ACTION_ID_V1, target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: sessionOnly, actionId: SESSION_WORK_CAPACITY_SET_ACTION_ID_V1, target: { kind: 'session', sessionId: 's2' } }))
      .toEqual({ ok: false, reason: 'target_not_granted' });
    // Without chosen Sessions or computers, every Action its person picked by name stays.
    // Answering requests is a switch of its own, a plugin Action is picked by its own name, and the Inbox can't be picked.
    const byName = listActionSpecs().filter(({ id, surfaces }) => (surfaces.mcp || surfaces.api) && !isApprovalRequestObservationActionIdV1(id)
      && !DECISION_ACTION_IDS.some(decision => decision === id) && id !== ACTION_INVOKE_ACTION_ID_V1 && id !== 'inbox.get');
    for (const spec of byName) {
      expect(evaluate({ grant: grant({ actions: { families: [], ids: [spec.id] } }), actionId: spec.id, target: machine,
        ...(spec.id === 'deployments.deploy' ? { environmentId: 'staging' } : {}) }), spec.id).toEqual({ ok: true });
    }
    // A sealed request shows only the kind of input. The computer that opens it knows whether this one names something.
    const move = { entityKind: 'workflow', entityId: 'w1', folderId: 'f1' };
    expect(isApiTokenActionEffectWithinTargetV1(limited, 'session.folder.set', machine, 'account', { sessionIds: ['s1'], folderId: 'f1' })).toBe(true);
    expect(isApiTokenActionEffectWithinTargetV1(limited, 'session.folder.set', machine, 'account', move)).toBe(false);
    // Reads Home answers itself follow the same rule as the others.
    for (const actionId of ['account.profile.get', 'secrets.shared.list', 'session.tags.list', 'teams.list', 'machines.managed.list']) {
      expect(evaluate({ grant: limited, actionId, target: machine }), actionId).toEqual({ ok: false, reason: 'target_not_granted' });
    }
    for (const actionId of ['teams.get', 'session.access.grants.list', 'machines.maintenance.get', MACHINE_REPAIR_ACTION_IDS_V1.get, 'media.unsplash.search']) {
      expect(evaluate({ grant: limited, actionId, target: machine }), actionId).toEqual({ ok: true });
    }
    // Environments keep their own admission.
    expect(evaluate({ grant: grant({ targets: { sessions: [], machines: ['m1'], environments: ['staging'] } }), actionId: 'deployments.environments.list', target: machine })).toEqual({ ok: true });
  });

  it('lets a limited token ask an open app only for what names a Session or Machine', () => {
    const limited = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const specs = listActionSpecs().filter(spec => spec.executionPlacement === 'client' && (spec.surfaces.mcp || spec.surfaces.api));
    const open = specs.filter(spec => evaluate({ grant: limited, actionId: spec.id, target: machine }).ok).map(spec => spec.id).sort();
    expect(open).toEqual([
      'appearance.themes.sharePlugin', 'connectedServices.billing.open', 'localServices.publicPreview.copyUrl',
      'machines.metadata.update', 'pet.import', 'projects.execution.output.open', 'session.access.encryption.prepare',
      'session.access.encryption.reprepare', 'session.access.layout.update', 'session.draft.append',
      'session.messages.pins', 'session.organization.appearance.set', 'session.pending.edit',
      'session.pending.reorder', 'session.pending.retry', 'session.pending.sendNow', 'session.space_membership.set',
      'session.target.primary.set', 'session.target.tracked.set', 'session.terminals.run_script', 'session.work.get',
      'teams.setup.run',
    ]);
    // What the app shows, searches or exports of the whole Account stays with a full token.
    for (const actionId of ['search.conversations', 'ui.current_context.read', 'workspace.tabs.list', 'session.list.view.get'] as const) {
      expect(evaluate({ grant: limited, actionId, target: session }), actionId).toEqual({ ok: false, reason: 'target_not_granted' });
      expect(evaluate({ grant: grant(), actionId, target: session }), actionId).toEqual({ ok: true });
    }
    // Nobody but the person and their own Agents reads the Inbox, whatever the token was given.
    expect(evaluate({ grant: grant(), actionId: 'inbox.get', target: session })).toEqual({ ok: false, reason: 'action_not_granted' });
    // A saved token that names it keeps its other Actions.
    const named = grant({ actions: { families: [], ids: ['session.list', 'inbox.get'] } });
    expect(within(named, named)).toBe(true);
    // The opened input decides whose Sessions and computers the request reaches.
    expect(readApiTokenActionNamedTargetsV1('session.work.get', { sessionId: 's2' })).toEqual([{ kind: 'session', sessionId: 's2' }]);
    expect(readApiTokenActionNamedTargetsV1('search.conversations', { query: { scope: { type: 'global' } } })).toEqual([null]);
  });

  it('gives one answer at Home and on the computer for every Action that can run in more than one place', () => {
    const limited = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const specs = listActionSpecs().filter(spec => (spec.executionPlacements?.length ?? 0) > 1);
    expect(specs.length).toBeGreaterThan(50);
    const halfOpen: string[] = [];
    for (const spec of specs) {
      // Home reads only the kind of input; the computer has opened it and knows the place. Without a rule
      // that reads the input, that is always the Action's own place.
      const places = spec.executionPlacementForInput ? spec.executionPlacements! : [resolveActionExecutionPlacementForInput(spec, {})];
      for (const target of [machine, session]) {
        const computer = places.map(place => isApiTokenActionEffectWithinTargetV1(limited, spec.id, target, place));
        expect(isApiTokenActionEffectWithinTargetV1(limited, spec.id, target), `${spec.id} ${target.kind}`).toBe(computer.includes(true));
        if (target.kind === 'machine' && computer.includes(true) && computer.includes(false)) halfOpen.push(spec.id);
      }
    }
    // Only here the opened input decides: the Account's own form is refused, the computer's form stays.
    expect(halfOpen.sort()).toEqual([
      'deployments.environments.create', 'deployments.environments.update', 'deployments.teardown', 'machines.provisioners.list',
      'providers.connections.create_contribution', 'providers.connections.describe', 'providers.connections.enabled.set',
      'providers.connections.endpoint.set', 'providers.connections.secrets.bind',
    ]);
  });

  it('keeps managed computers and the Store out of a token limited to the computer that runs them', () => {
    const limited = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const ids = listActionSpecs().map(spec => spec.id);
    const changes = [...ids.filter(id => id.startsWith('machines.managed.') && getActionSpec(id).sideEffectClass !== 'read'),
      ...ids.filter(id => id.startsWith('store.') && id !== 'store.listing.engagement.read'), 'community.following.list'] as const;
    expect(changes).toEqual(expect.arrayContaining(['machines.managed.exec', 'machines.managed.rebuild', 'machines.managed.acquire',
      'machines.managed.cancel', 'machines.managed.bootstrap.respond', 'store.use', 'store.listing.mine']));
    for (const actionId of changes) for (const place of [undefined, ...getActionSpec(actionId).executionPlacements ?? [getActionSpec(actionId).executionPlacement]]) {
      expect(isApiTokenActionEffectWithinTargetV1(limited, actionId, machine, place), `${actionId} ${place}`).toBe(false);
    }
    // Reads of a managed computer and Setup of the chosen computer stay as they were.
    for (const actionId of ['machines.managed.get', 'machines.managed.birth.get', 'machines.managed.inspect', 'machines.managed.references.get',
      'machines.setup.plan', 'machines.setup.apply', 'machines.setup.remove', 'machines.setup.updates.apply', 'machines.setup.updates.rollout']) {
      expect(isApiTokenActionEffectWithinTargetV1(limited, actionId, machine), actionId).toBe(true);
    }
    expect(isApiTokenActionEffectWithinTargetV1(limited, 'machines.managed.list', machine)).toBe(false);
  });

  it('names every computer a new Environment would use', () => {
    expect(readApiTokenActionNamedTargetsV1('deployments.environments.create', { controllerMachineId: 'm1', buildMachineId: 'm2',
      firstTargetLink: { machines: [{ machineId: 'm3', installationId: 'i3' }] } }))
      .toEqual(['m1', 'm2', 'm3'].map(machineId => ({ kind: 'machine', machineId })));
  });

  it('names every computer a target link or a teardown changes', () => {
    const named = ['m1', 'm2'].map(machineId => ({ kind: 'machine', machineId }));
    expect.soft(readApiTokenActionNamedTargetsV1('deployments.targets.link', { replacesLinkId: 'runtime',
      machines: [{ machineId: 'm1', installationId: 'i1' }, { machineId: 'm2', installationId: 'i2' }] })).toEqual(named);
    expect.soft(readApiTokenActionNamedTargetsV1('deployments.targets.link', { machines: [], machineId: 'm1' })).toEqual([named[0]]);
    expect.soft(readApiTokenActionNamedTargetsV1('deployments.teardown', { machines: ['m1', 'm2'] })).toEqual(named);
    // Without computers both reach every computer of the link.
    for (const actionId of ['deployments.teardown', 'deployments.domains.add']) {
      expect.soft(readApiTokenActionNamedTargetsV1(actionId, { targetLinkId: 'runtime' }), actionId).toEqual([null]);
    }
  });

  it.each([
    ['deployments.templates.instantiate', { machineId: 'm1', environment: { controllerMachineId: 'm1', buildMachineId: 'm2' } }],
    ['deployments.domains.add', { telemetryMachineId: 'm1', placements: [{ machineId: 'm2' }] }],
    ['deployments.domains.add', { membershipMachines: [{ machineId: 'm1' }], temporaryOrigin: { machineId: 'm2' } }],
    ['deployments.environments.telemetry.set', { collector: { machineId: 'm2' } }],
    ['machines.services.adopt', { machineId: 'm1', destination: { controllerMachineId: 'm1', buildMachineId: 'm2' } }],
    ['deployments.environments.update', { patch: { savedHealthWatcherPin: { machineId: 'm2' } } }],
    ['deployments.backups.configure', { destinationSetup: { machineId: 'm2' } }],
    ['deployments.targets.check', { controllerMachineId: 'm2' }],
    ['machines.access.prepareKeys', { machineId: 'm2' }],
    ['machines.setup.updates.rollout', { machineId: 'm1', batches: [[{ machineId: 'm1' }], [{ machineId: 'm2' }]] }],
    ['projects.service.relocate', { sourceMachineId: 'm1', currentTarget: { machineId: 'm1' }, selectedTarget: { machineId: 'm2' } }],
    ['projects.service.relocate', { sourceMachineId: 'm1', currentTarget: { machineId: 'm2' }, selectedTarget: { machineId: 'm1' } }],
    ['projects.worker.copy.inspect', { machineId: 'm1', targetMachineId: 'm2' }],
    ['workspace.sync.relationship.create', { targetMachineId: 'm2' }],
    ['workspace.sync.relationship.replace', { targetMachineId: 'm2' }],
    ['workspace.sync.conflicts.list', { controllerMachineId: 'm2' }],
    ['workspace.sync.conflict.inspect', { controllerMachineId: 'm2' }],
    ['browser.profile.logins.import', { machineId: 'm1', sourceMachineId: 'm2' }],
    ['review.import', { machine: { machineId: 'm2' } }],
    ['providers.connections.create_contribution', { machineId: 'm1', gatewayPlacement: { machineId: 'm2' } }],
    ['launch_profiles.legacy.convert', { machineId: 'm1', reviewedMapping: { connection: { gatewayPlacement: { machineId: 'm2' } } } }],
  ])('names every computer that %s names', (actionId, input) => {
    expect(readApiTokenActionNamedTargetsV1(actionId, input)).toContainEqual({ kind: 'machine', machineId: 'm2' });
  });

  it('does not let a computer in an Environment patch open that change to the whole Account', () => {
    const limited = grant({ targets: { sessions: [], machines: ['m1'] } });
    for (const patch of [{ buildMachineId: 'm1' }, { ingress: { kind: 'edgeCaddy', edgeMachineId: 'm1' } }, { savedHealthWatcherPin: { machineId: 'm1' } }]) {
      expect(isApiTokenActionEffectWithinTargetV1(limited, 'deployments.environments.update', machine, 'account', { environmentId: 'staging', patch })).toBe(false);
    }
  });

  it('admits opaque contributed requests only at the pre-open stage and still requires exact resolved identity', () => {
    const allowedId = 'acme.workflow/actions/update-team';
    const g = grant({ actions: { families: [], ids: [allowedId] }, targets: { sessions: ['s1'], machines: [] } });
    const opaque = { actionId: 'action.invoke', contributedActionAdmission: 'pre_open' as const, target: session };
    expect(evaluate({ ...opaque, grant: g })).toEqual({ ok: true });
    expect(evaluate({ ...opaque, grant: full })).toEqual({ ok: true });
    for (const ids of [['action.invoke'], ['example/action'], ['acme.workflow/actions/']]) {
      expect(evaluate({ ...opaque, grant: grant({ actions: { families: [], ids } }) }).ok).toBe(false);
    }
    expect(evaluate({ ...opaque, grant: g, target: { kind: 'session', sessionId: 's2' } }).ok).toBe(false);
    expect(evaluate({ grant: g, actionId: 'action.invoke', target: session }).ok).toBe(false);
    expect(evaluate({ ...opaque, grant: g, contributedQualifiedId: 'acme.workflow/actions/delete-team' }).ok).toBe(false);
    expect(evaluate({ grant: g, actionId: 'action.invoke', contributedQualifiedId: allowedId, target: session }).ok).toBe(true);
  });

  it('treats approve as the sole decision switch, while preserving target membership', () => {
    const g = grant({ actions: { families: [], ids: ['session.message.send'] }, approve: true, targets: { sessions: ['s1'], machines: [] } });
    expect(evaluate({ grant: g, actionId: 'approval.request.decide', target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: g, actionId: 'approval.request.list', target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: g, actionId: 'approval.request.get', target: session })).toEqual({ ok: true });
    expect(evaluate({ grant: { ...g, approve: false }, actionId: 'approval.request.decide', target: session }).ok).toBe(false);
    expect(evaluate({ grant: { ...g, approve: false }, actionId: 'approval.request.list', target: session }).ok).toBe(false);
    expect(evaluate({ grant: g, actionId: 'session.permission.respond', target: { kind: 'session', sessionId: 's2' } }).ok).toBe(false);
  });

  it('keeps a target-restricted token’s Account writes to the Actions whose effect Home keys to that target', () => {
    // Session state fields and Session board roots (Session arms); template copy/update (Machine arm) and the
    // Actions whose input can place them on the named Machine.
    const reviewed = {
      session: ['session.approval_profile.set', 'session.bot.face.set', 'session.bot.set', 'session.context.update',
        'session.instructions.set', 'session.memory.set', 'session.status.clear', 'session.status.set_progress',
        'session.status.set_reason', 'session.title.set', 'session.view.toolCalls.set', 'session.voice.preference.set',
        SESSION_WORK_CAPACITY_SET_ACTION_ID_V1, 'widgets.definition.saveFromSession', 'widgets.snapshot.post'],
      machine: ['connectedServices.configuration.replace', 'providers.connections.create_contribution',
        'providers.connections.enabled.set', 'providers.connections.endpoint.set', 'providers.connections.secrets.bind',
        'template.instantiate', 'template.updates.apply', 'workflow.definition.update'],
    };
    const accountWrites = listActionSpecs().filter(spec => spec.executionPlacement === 'account'
      && spec.sideEffectClass === 'write' && !spec.serverTransport && !(DECISION_ACTION_IDS as readonly string[]).includes(spec.id));
    const scoped = grant({ targets: { sessions: ['s1'], machines: ['m1'] } });
    const admitted = (target: typeof session | typeof machine) => accountWrites
      .filter(spec => evaluate({ grant: scoped, actionId: spec.id, target }).ok).map(spec => spec.id).sort();
    expect(admitted(session)).toEqual(reviewed.session);
    expect(admitted(machine)).toEqual(reviewed.machine);
    // An Account-wide effect: the target is granted but the write would reach every Artifact.
    expect(evaluate({ grant: scoped, actionId: 'artifact.update', target: machine })).toEqual({ ok: false, reason: 'target_not_granted' });
    expect(evaluate({ grant: scoped, actionId: 'workflow.run.cancel', target: machine })).toEqual({ ok: false, reason: 'target_not_granted' });
    // Untargeted grants (OAuth included) keep their Account writes; Machine-placed Actions stay target members.
    const oauth = grant({ oauth: { resource: 'https://home.happier.example/mcp', scope: 'mcp:tools' } });
    expect(evaluate({ grant: oauth, actionId: 'artifact.update', target: machine })).toEqual({ ok: true });
    expect(evaluate({ grant: scoped, actionId: 'session.message.send', target: session })).toEqual({ ok: true });
  });

  it('admits exact agent-question answers and answers implied by Send without granting Send in return', () => {
    for (const actions of [
      { families: [], ids: ['session.message.send'] },
      { families: [], ids: ['session.user_action.answer'] },
      { families: ['messaging'], ids: [] },
      null,
    ]) {
      const g = ApiTokenGrantV1Schema.parse({ ...full, actions });
      expect(evaluate({ grant: g, actionId: 'session.user_action.answer', target: session })).toEqual({ ok: true });
    }
    const answerOnly = grant({ actions: { families: [], ids: ['session.user_action.answer'] },
      targets: { sessions: ['s1'], machines: [] } });
    expect(evaluate({ grant: answerOnly, actionId: 'session.message.send', target: session }))
      .toEqual({ ok: false, reason: 'action_not_granted' });
    expect(evaluate({ grant: answerOnly, actionId: 'session.user_action.answer', target: { kind: 'session', sessionId: 's2' } }))
      .toEqual({ ok: false, reason: 'target_not_granted' });
    expect(resolveApiTokenSessionCapabilityCeilingV1(answerOnly).has('submitAgentInput')).toBe(false);
    const approveOnly = grant({ actions: { families: ['session_transcripts'], ids: [] }, approve: true });
    expect(evaluate({ grant: approveOnly, actionId: 'session.user_action.answer', target: session }))
      .toEqual({ ok: false, reason: 'action_not_granted' });
  });

  it('enforces all creation bindings through the same evaluator', () => {
    const g = grant({ create: { ...create, connectedServices, placement: { ...create.placement, tagIds: [...create.placement.tagIds] } }, targets: { sessions: [], machines: ['m1'] } });
    const boundSpawn = { ...spawn, connectedServices };
    expect(evaluate({ grant: g, actionId: 'session.spawn_new', target: machine, spawnInput: boundSpawn })).toEqual({ ok: true });
    for (const changed of [
      { ...boundSpawn, executionTarget: { ...spawn.executionTarget, machineId: 'm2' } },
      { ...boundSpawn, directory: { kind: 'path', path: '/home/x' } },
      { ...boundSpawn, organizationPlacement: { ...create.placement, folderId: 'other' } },
      { ...boundSpawn, organizationPlacement: { ...create.placement, tagIds: ['other'] } },
      { ...boundSpawn, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      { ...boundSpawn, connectedServices: undefined },
      { ...boundSpawn, connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'forged' },
      } } },
    ]) {
      expect(evaluate({ grant: g, actionId: 'session.spawn_new', target: machine, spawnInput: changed })).toEqual({ ok: false, reason: 'create_not_granted' });
    }
    expect(evaluate({ grant: g, actionId: 'session.spawn_new', target: { kind: 'machine', machineId: 'm2' }, spawnInput: spawn }).ok).toBe(false);
  });

  it('rejects automatic/native defaults and ungranted effective modes/models', () => {
    const c = grant({ models: [modelA], permissionModes: ['default'] });
    expect(isModelRefGrantedV1(c, 'automatic')).toBe(false);
    expect(isModelRefGrantedV1(c, modelB)).toBe(false);
    expect(isModelRefGrantedV1(c, modelA)).toBe(true);
    expect(isPermissionModeGrantedV1(c, 'bypassPermissions')).toBe(false);
    expect(isPermissionModeGrantedV1(c, 'default')).toBe(true);
    expect(isModelRefGrantedV1(full, 'automatic')).toBe(true);
  });

  it('never grants Team or Connected Account sources through an identically named native model allowlist', () => {
    const native = { agentTargetKey: modelA.agentTargetKey, providerConnectionId: null, modelId: modelA.modelId };
    const team = { source: 'team_resource' as const, agentTargetKey: native.agentTargetKey, modelId: native.modelId,
      teamId: 'team', resourceId: 'resource', expectedResourceRevision: 1, deliveryMode: 'direct' as const };
    const connectedAccount = { source: 'connected_account' as const, agentTargetKey: native.agentTargetKey, modelId: native.modelId,
      purpose: { consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' }, purpose: 'gateway-inference' },
      endpointTemplateId: 'anthropic-messages' };
    expect(isModelRefGrantedV1(grant({ models: [native] }), connectedAccount)).toBe(false);
    expect(isModelRefGrantedV1(full, connectedAccount)).toBe(true);
    expect(isModelRefGrantedV1(grant({ models: [native] }), team)).toBe(false);
    expect(isModelRefGrantedV1(full, team)).toBe(true);
    expect(isModelRefGrantedV1(grant({ models: [native] }), { source: 'native', agentTargetKey: native.agentTargetKey, modelId: native.modelId })).toBe(true);
  });

  it('grants a model only on its named Account Provider connection', () => {
    const model = { ...modelA, providerConnectionId: 'provider-1' };
    const scopedGrant = grant({ models: [model] });
    const allowed = AccountProviderConnectionSessionModelRefV2Schema.parse({ source: 'account_provider_connection', ...model });
    const other = AccountProviderConnectionSessionModelRefV2Schema.parse({ ...allowed, providerConnectionId: 'provider-2' });
    expect(isModelRefGrantedV1(scopedGrant, allowed)).toBe(true);
    expect(isModelRefGrantedV1(scopedGrant, other)).toBe(false);
  });

  it('fails closed on malformed/duplicate constraints and noncanonical browser origins', () => {
    for (const patch of [{ models: [] }, { models: [modelA, modelA] }, { permissionModes: ['invalid'] }, { origins: ['not an origin'] }, { origins: ['http://example.com'] }, { origins: ['https://example.com/'] }, { targets: { sessions: ['s1', 's1'], machines: [] } }]) {
      expect(ApiTokenGrantV1Schema.safeParse({ ...full, ...patch }).success).toBe(false);
    }
    const g = grant({ origins: ['https://example.com', 'http://localhost:5173', 'http://[::1]:5173'] });
    expect(isOriginAllowedByApiTokenGrantV1(g, 'https://example.com')).toBe(true);
    expect(isOriginAllowedByApiTokenGrantV1(g, 'https://other.example')).toBe(false);
    expect(isOriginAllowedByApiTokenGrantV1(g, 'https://example.com/')).toBe(false);
  });

  it('never treats the native default reset as a finite model identity', () => {
    const nativeDefault = { ...modelA, modelId: 'default' };
    const providerDefault = { ...nativeDefault, providerConnectionId: 'provider-1' };
    expect(isModelRefGrantedV1(grant({ models: [nativeDefault] }), nativeDefault)).toBe(false);
    expect(isModelRefGrantedV1(grant({ models: [providerDefault] }), providerDefault)).toBe(true);
    expect(isModelRefGrantedV1(full, nativeDefault)).toBe(true);
    expect(resolveEffectiveApiTokenModelRefV1({ models: [nativeDefault, modelA] })).toEqual(modelA);
    expect(resolveEffectiveApiTokenModelRefV1({ models: [nativeDefault] })).toBeNull();
    expect(resolveEffectiveApiTokenModelRefV1({ models: [providerDefault] })).toEqual(providerDefault);
    expect(resolveEffectiveApiTokenModelRefV1({ models: [modelA, modelB] }, modelB)).toEqual(modelB);
    expect(resolveEffectiveApiTokenModelRefV1({ models: [modelA] }, modelB)).toEqual(modelA);
    expect(resolveEffectiveApiTokenModelRefV1(full)).toBe('automatic');
  });


  it('uses the canonical permission intent for legacy and effective spellings', () => {
    const c = grant({ permissionModes: ['acceptEdits', 'bypassPermissions'] });
    expect(isPermissionModeGrantedV1(c, 'safe-yolo')).toBe(true);
    expect(isPermissionModeGrantedV1(c, 'yolo')).toBe(true);
    expect(isPermissionModeGrantedV1(c, 'read-only')).toBe(false);
    expect(within(grant({ permissionModes: ['yolo'] }), grant({ permissionModes: ['bypassPermissions'] }))).toBe(true);
  });

  it('projects capability ceilings from admitted actions', () => {
    const g = grant({ actions: { families: [], ids: ['session.message.send'] }, approve: true });
    expect([...resolveApiTokenSessionCapabilityCeilingV1(g)].sort()).toEqual(['approveRuntimePermissions', 'readTranscript', 'submitAgentInput']);
  });
});

describe('monotonic child attenuation', () => {
  it('treats restricted models and organization tags as sets without dropping the creation binding', () => {
    const parent = grant({
      models: [modelA, modelB],
      create: { ...create, placement: { folderId: 'leads', tagIds: ['hot', 'inbound'] } },
    });
    const reorderedModels = grant({
      models: [modelB, modelA],
      create: parent.create,
    });
    const reordered = grant({
      models: [modelB, modelA],
      create: { ...create, placement: { folderId: 'leads', tagIds: ['inbound', 'hot'] } },
    });
    const invalidSessionChild = grant({
      models: [modelB, modelA],
      targets: { sessions: ['s1'], machines: [] },
      approve: false,
      create: null,
    });
    const validSessionChild = grant({
      actions: { families: [], ids: ['session.message.send'] },
      models: [modelB, modelA],
      targets: { sessions: ['s1'], machines: [] },
      approve: false,
      create: null,
    });

    expect(within(reorderedModels, parent)).toBe(true);
    expect(within(reordered, parent)).toBe(true);
    expect(within(invalidSessionChild, parent)).toBe(false);
    expect(within(validSessionChild, parent)).toBe(true);
    expect(evaluate({
      grant: parent,
      actionId: 'session.spawn_new',
      target: machine,
      spawnInput: {
        ...spawn,
        organizationPlacement: { folderId: 'leads', tagIds: ['inbound', 'hot'] },
      },
    })).toEqual({ ok: true });
  });

  it('uses the same conversational admission when attenuating explicit action ids', () => {
    const send = grant({ actions: { families: [], ids: ['session.message.send'] } });
    const answer = grant({ actions: { families: [], ids: ['session.user_action.answer'] } });
    const sendAndAnswer = grant({ actions: { families: [], ids: ['session.message.send', 'session.user_action.answer'] } });
    expect(within(answer, answer)).toBe(true);
    expect(within(answer, send)).toBe(true);
    expect(within(sendAndAnswer, send)).toBe(true);
    for (const actionId of ['session.message.send', 'session.user_action.answer']) {
      expect(evaluate({ grant: sendAndAnswer, actionId, target: session })).toEqual({ ok: true });
      expect(evaluate({ grant: send, actionId, target: session })).toEqual({ ok: true });
    }
    expect(within(send, answer)).toBe(false);
    expect(within(sendAndAnswer, answer)).toBe(false);
    expect(within(grant({ actions: { families: ['messaging'], ids: [] } }), answer)).toBe(false);
  });
  it('does not introduce contributed actions absent from the parent', () => {
    const exact = 'example/action';
    const contributed = grant({ actions: { families: [], ids: [exact] } });
    const wrapped = grant({ actions: { families: [], ids: [ACTION_INVOKE_ACTION_ID_V1, exact] } });
    const other = grant({ actions: { families: [], ids: [ACTION_INVOKE_ACTION_ID_V1, 'other/action'] } });
    expect(within(contributed, full)).toBe(true);
    expect(within(contributed, contributed)).toBe(true);
    expect(within(wrapped, wrapped)).toBe(true);
    expect(within(wrapped, contributed)).toBe(true);
    expect(within(wrapped, other)).toBe(false);
    expect(evaluate({ grant: wrapped, actionId: ACTION_INVOKE_ACTION_ID_V1, contributedQualifiedId: 'other/action' })).toEqual({
      ok: false, reason: 'action_not_granted',
    });
  });
  it('rejects widening nullable sets, approve, origins and create bindings', () => {
    const bound = grant({ create: { ...create, connectedServices, placement: { folderId: 'leads', tagIds: ['inbound'] } }, targets: { sessions: [], machines: ['m1'] } });
    expect(within({ ...bound, create: null }, bound)).toBe(false);
    expect(within({ ...bound, create: null, actions: { families: [], ids: ['session.message.send'] } }, bound)).toBe(true);
    expect(within({ ...bound, create: { ...bound.create!, agentTargetKey: 'other' } }, bound)).toBe(false);
    expect(within({ ...bound, create: { ...bound.create!, connectedServices: undefined } }, bound)).toBe(false);
    expect(within({ ...bound, create: { ...bound.create!, connectedServices: { v: 2, bindingsByServiceId: {} } } }, bound)).toBe(false);
    expect(within(grant({ approve: true }), full)).toBe(false);
    expect(within(grant({ origins: ['https://example.com'] }), full)).toBe(false);
    for (const field of ['actions', 'targets', 'models', 'permissionModes'] as const) {
      const parent = grant({ actions: { families: ['messaging'], ids: [] }, targets: { sessions: ['s1'], machines: ['m1'] }, models: [modelA], permissionModes: ['default'] });
      expect(within({ ...parent, [field]: null }, parent)).toBe(false);
      expect(within(parent, { ...parent, [field]: null })).toBe(true);
    }
  });

  it('never lets a narrower grant gain the encrypted-content consent', () => {
    const binding = { resource: 'https://home.example/mcp', scope: 'mcp:tools' };
    const connected = grant({ oauth: binding });
    const consented = grant({ oauth: { ...binding, encryptedContent: 'via_home' } });
    expect(within(consented, full)).toBe(false);
    expect(within(consented, connected)).toBe(false);
    expect(within(connected, consented)).toBe(true);
    expect(within(consented, consented)).toBe(true);
    expect(ApiTokenGrantV1Schema.safeParse({ ...full, oauth: { ...binding, encryptedContent: true } }).success).toBe(false);

    const readOnly = grant({ oauth: binding, approvalProfile: { profileId: 'builtin:read_only' } });
    for (const consent of [{ encryptedContent: 'via_home' }, { encryptedContentProof: 'example-consent-proof' }] as const) {
      const authorized = { ...readOnly, oauth: { ...binding, ...consent } };
      expect(ApiTokenGrantV1Schema.parse(authorized)).toEqual(authorized);
      const reopened = StoredApiTokenGrantV1Schema.parse(authorized);
      expect(reopened).toEqual(authorized);
      // The proof alone gives nothing; only the recorded choice widens a grant.
      expect(within(reopened, readOnly)).toBe(!('encryptedContent' in consent));
      expect(within(readOnly, reopened)).toBe(true);
      expect(within(reopened, reopened)).toBe(true);
    }
  });

  it('every accepted nullable transition admits only parent outcomes', () => {
    const variants = [full, grant({ actions: { families: ['messaging'], ids: [] } }), grant({ actions: { families: [], ids: ['session.user_action.answer'] } }), grant({ actions: { families: [], ids: ['session.message.send'] } }), grant({ actions: { families: [], ids: ['example/action'] } }), grant({ targets: { sessions: ['s1'], machines: ['m1'] } }), grant({ models: [modelA] }), grant({ permissionModes: ['default'] }), grant({ create: { ...create, placement: { folderId: 'leads', tagIds: ['inbound'] } } })];
    const requests = [
      { actionId: 'action.invoke', contributedQualifiedId: 'example/action', target: session },
      { actionId: 'session.spawn_new', target: machine, spawnInput: spawn },
      { actionId: 'session.spawn_new', target: { kind: 'machine', machineId: 'm2' } as const, spawnInput: { ...spawn, executionTarget: { ...spawn.executionTarget, machineId: 'm2' } } },
      ...['s1', 's2'].flatMap((sessionId) => ['session.message.send', 'session.user_action.answer', 'approval.request.decide'].map((actionId) => ({ actionId, target: { kind: 'session', sessionId } as const }))),
    ];
    for (const parent of variants) for (const child of variants) {
      if (!within(child, parent)) continue;
      for (const r of requests) if (evaluate({ ...r, grant: child }).ok) expect(evaluate({ ...r, grant: parent }).ok).toBe(true);
      for (const ref of [modelA, modelB, 'automatic'] as const) if (isModelRefGrantedV1(child, ref)) expect(isModelRefGrantedV1(parent, ref)).toBe(true);
      for (const mode of ['default', 'bypassPermissions'] as const) if (isPermissionModeGrantedV1(child, mode)) expect(isPermissionModeGrantedV1(parent, mode)).toBe(true);
    }
  });
});
