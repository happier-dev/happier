import { SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SUPPORTER_GITHUB_LINK_ACTION_ID_V1 } from './actionIds.js';
import { isAppInvocationOnlyActionId } from './pluginActionSurface.js';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { SessionSpawnNewInputV2Schema as preObservationSpawnInput } from '../sessions/creation/testFixtures/sessionSpawnInputBeforeCommitObservation.js';
import { z } from 'zod/mini';
import { buildComposerExpressionAttachmentV1 } from '../runtime/input/composerAttachmentV1.js';

import * as protocol from '../index.js';
import { RPC_METHODS, SESSION_RPC_METHODS } from '../rpc/index.js';
import {
  ExecutionRunGetResponseSchema,
  ExecutionRunIntentSchema,
  ExecutionRunListResponseSchema,
  ExecutionRunSendResponseSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunStopResponseSchema,
  ExecutionRunTurnStreamCancelResponseSchema,
  ExecutionRunTurnStreamReadResponseSchema,
  ExecutionRunTurnStreamStartResponseSchema,
} from '../execution/runs/index.js';
import { actionSpecToActionDefinitionV1, getActionDefinitionForCatalogSurface, listActionSpecsForCatalogSurface, resolveActionCatalogSurfaceProjection, searchSerializedActionSpecsForSurface, serializeActionSpec } from './actionCatalog.js';
import { decodeVoiceAssistantActions } from '../voice/actions.js';
import { PLUGIN_SESSION_HOOK_MANAGEMENT_ACTION_SPECS_V1 } from './specs/pluginSessionHooks.js';
import { listVoiceToolActionSpecs } from './actionSpecs.js';
import { projectVoiceActionToolParameters, resolveActionExecutionPlacementForInput } from './actionSpecs.js';
import { zodSchemaToJsonSchemaObject } from './actionInputJsonSchema.js';
import { ImageMarksOperationV1Schema, type ImageMarkV1 } from '../sessions/media/imageMarksV1.js';
import { ActionInputHintsSchema, ActionSpecSchema, PUBLIC_ACTION_IDS, PUBLIC_ACTION_INPUT_SCHEMAS, PUBLIC_ACTION_OUTPUT_SCHEMAS, PublicActionIdSchema, SIGNED_ROOT_ACTION_IDS, SignedRootActionIdSchema, SESSION_TRANSCRIPT_GET_MAX_LIMIT, ActionSurfaceSchema, PLUGIN_ACTION_INPUT_SCHEMAS, PLUGIN_ACTION_OUTPUT_SCHEMAS, PLUGIN_INVOCABLE_ACTION_IDS, PluginInvocableActionIdSchema, SessionTranscriptGetExternalShareableInputV1Schema, getActionContextualDefaults, getActionSpec, isActionSpecSurfacedOn, isHumanSecretApiExcludedActionId, isInternalActionId, isPluginProvenanceOnlyActionId, isPluginSurfaceExcludedActionId, isVoicePromptHotPathSpec, isVoiceSdkSafeActionSpec, listActionSpecs, listActionSpecsForSurface, listVoicePromptHotPathSpecs, projectSessionSpawnNewApiRequest, resolveRuntimeActionHostEffectClass } from './actionSpecs.js';
import { HOME_GOVERNANCE_ACTION_IDS_V1 } from '../home/governance/actionsV1.js';
import { TEAM_ACTION_IDS_V1 } from '../teams/actionsV1.js';
import { TEAM_SETUP_RUN_ACTION_ID_V1 } from '../teams/actionIdsV1.js';
import { SHARED_SAVED_SECRET_ACTION_IDS_V1 } from '../account/settings/savedSecretResourceActionsV1.js';
import { isSharedSavedSecretClientReadActionIdV1 } from '../account/settings/savedSecretResourceActionIdsV1.js';
import { MANAGED_IDENTITY_PROVIDER_ACTION_IDS_V1 } from '../identity/providers.js';
import { WORKFLOW_ACTION_IDS_V1 } from '../workflows/actionsV1.js';
import { ROLE_ACTION_IDS_V1 } from '../prompts/roles/roleActionIdsV1.js';
import { MEMORY_DOCUMENT_ACTION_IDS_V1 } from '../prompts/library/memoryActionsV1.js';
import { MANAGED_GITHUB_APP_ACTION_IDS_V1 } from '../identity/githubApps.js';
import { isRuntimeActionExecutorReal, resolveRuntimeActionSurfaces } from './surfaces.js';
import { resolveActionSurfaceAvailability } from './actionSurfaceAvailability.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { resolveMachineRpcGovernance } from '../machines/peer/mediation/rpc/governanceV1.js';
import { evaluateInputPredicate } from '../inputs/inputPredicates.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS, resolveLocalServiceDomainActionRpcBinding } from './specs/localServices.js';
import type { ActionSpec } from './actionSpecs.js';
import {
  ActionIdSchema,
  ACTION_IDS,
  PLUGIN_DEV_LOOP_ACTION_IDS_V1,
  RuntimeActionIdV1Schema,
  isRuntimeActionIdV1,
  type ActionId,
  type RuntimeActionIdV1,
} from './actionIds.js';

it('advertises only the attachment form an in-Session caller can send', () => {
  const id = SESSION_MESSAGE_SEND_ACTION_ID_V1;
  const definition = getActionDefinitionForCatalogSurface({ id, surface: 'agent' });
  if (!definition?.inputSchema) throw new Error('Missing in-Session send tool');
  const accepts = new Ajv({ strict: false }).compile(definition.inputSchema);
  const send = { sessionId: 'target-session', message: 'Look at this' };
  const expression = buildComposerExpressionAttachmentV1({
    kind: 'pack_asset', packId: 'face-pack', assetId: 'wave', version: '1', label: 'Wave',
  }, 'wave-1', 'Custom emoji', 'emoji');
  expect(accepts({ ...send, structuredInput: { v: 1, composerAttachments: [expression] } })).toBe(true);
  expect(accepts({ ...send, attachments: [{
    attachmentLocalId: 'entry',
    value: { key: 'entry:42', value: { entryId: '42' }, presentation: { label: 'Entry 42' } },
  }] })).toBe(false);
});

describe('inline Voice tool schema', () => {
  const point = { x: 120, y: 430 };
  const rect = { ...point, width: 40, height: 50 };
  const mark = { id: 'm1', color: 'blue', size: 'm' } as const;
  const marks: readonly ImageMarkV1[] = [
    { ...mark, kind: 'arrow', from: point, to: { x: 220, y: 300 } },
    { ...mark, kind: 'rectangle', rect },
    { ...mark, kind: 'ellipse', rect },
    { ...mark, kind: 'freehand', points: [point] },
    { ...mark, kind: 'highlighter', points: [point] },
    { ...mark, kind: 'text', at: point, text: 'Start here' },
    { ...mark, kind: 'step', at: point, note: 'Open settings' },
    { id: mark.id, kind: 'blur', rect, size: mark.size },
    { id: mark.id, kind: 'element', rect, label: 'Save', color: mark.color },
  ];
  const drawing = (operation: unknown) => ({ target: { kind: 'capture', captureRef: 'image-1' }, operations: [operation] });
  const sessionRequest = { sessionId: 'session-1', requestId: 'request-1' };

  it.each([
    {
      id: 'media.annotation.apply',
      valid: [
        ...marks.flatMap(mark => ['mark.add', 'mark.update'].map(kind => drawing({ kind, mark }))),
        drawing({ kind: 'mark.remove', id: 'm1' }), drawing({ kind: 'mark.reorder', id: 'm1', index: 0 }),
        drawing({ kind: 'crop.set', rect }), drawing({ kind: 'crop.clear' }), drawing({ kind: 'reset' }),
        { target: { kind: 'capture', captureRef: 'image-1' }, reset: true },
      ],
      invalid: [
        drawing({ kind: 'mark.add', mark: { ...mark, kind: 'ellipse', points: [point] } }),
        drawing({ kind: 'mark.update', mark: { ...mark, kind: 'highlighter', points: [] } }),
        drawing({ kind: 'ellipse', rect }),
        drawing({ kind: 'mark.update', id: mark.id, mark: { kind: 'ellipse', rect, color: mark.color, size: mark.size } }),
        drawing({ kind: 'mark.update', id: mark.id, mark: { ...mark, kind: 'ellipse', rect } }),
        drawing({ kind: 'mark.clear', id: 'm1' }), drawing({ kind: 'mark.remove', mark }),
        drawing({ kind: 'crop.set', rect: { ...rect, width: 0 } }),
        { ...drawing({ kind: 'reset' }), target: { kind: 'picture', captureRef: 'image-1' } },
      ],
      literals: ['capture', 'mark.remove', 'crop.set', ...marks.map(mark => mark.kind)],
      joined: [['mark.add', 'mark.update'], ['rectangle', 'ellipse'], ['freehand', 'highlighter']],
    },
    {
      id: 'session.user_action.answer',
      valid: [
        { ...sessionRequest, answers: [{ question: 'Continue?', values: ['Yes'] }, { question: 'Notes?', freeText: 'Proceed' }] },
        ...['approve', 'reject', 'request_changes'].map(decision => ({ ...sessionRequest, decision, reason: 'Reviewed' })),
        { ...sessionRequest, disposition: 'pass_up' },
      ],
      invalid: [
        { ...sessionRequest, answers: ['Yes'] }, { ...sessionRequest, answers: [{ values: 'Yes' }] },
        { ...sessionRequest, answers: [] }, { ...sessionRequest, decision: 'allow' },
      ],
      legacyOnly: [
        { ...sessionRequest, answers: [{ answer: 'Yes' }] },
        { ...sessionRequest, requestCreatedAt: 1741129531000, answers: [{ values: ['Yes'] }] },
      ],
      literals: ['approve', 'reject', 'request_changes', 'pass_up'],
    },
    {
      id: 'session.permission.respond',
      valid: [
        ...['allow', 'deny', 'abort', 'approved_for_session'].map(decision => ({ ...sessionRequest, decision })),
        { ...sessionRequest, nativeChoice: { requirementId: 'permission-1', choiceId: 'opaque-choice-1' } },
      ],
      invalid: [
        { ...sessionRequest, nativeChoice: {} }, { ...sessionRequest, nativeChoice: { choiceId: 'opaque-choice-1' } },
        { ...sessionRequest, decision: 'request_changes' }, { ...sessionRequest, requestId: '', decision: 'deny' },
      ],
      literals: ['allow', 'deny', 'abort', 'approved_for_session'],
    },
  ] as const)('preserves accepted and rejected arguments and exposes literals for $id', ({ id, valid, invalid, literals, ...example }) => {
    const spec = getActionSpec(id);
    const schema = spec.surfaceBindings?.voice?.inputSchema ?? spec.inputSchema;
    const original = zodSchemaToJsonSchemaObject(schema);
    const projected = projectVoiceActionToolParameters(spec);
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const acceptsOriginal = ajv.compile(original);
    const acceptsProjected = ajv.compile(projected);
    for (const [cases, expected] of [[valid, true], [invalid, false]] as const) {
      for (const input of cases) {
        expect([schema.safeParse(input).success, acceptsOriginal(input), acceptsProjected(input)], JSON.stringify(input))
          .toEqual([expected, expected, expected]);
      }
    }
    if ('legacyOnly' in example) {
      for (const input of example.legacyOnly) {
        expect(schema.safeParse(input).success, JSON.stringify(input)).toBe(true);
        expect(acceptsProjected(input), JSON.stringify(input)).toBe(false);
      }
      const mixed = { ...sessionRequest, answers: [{ question: 'Continue?', values: ['Yes'], answer: 'Yes' }] };
      expect(schema.safeParse(mixed).success).toBe(false);
      expect(acceptsProjected(mixed)).toBe(false);
    }
    const advertised = JSON.stringify(projected);
    for (const literal of literals) expect(advertised).toContain(JSON.stringify(literal));
    if ('joined' in example) {
      for (const group of example.joined) expect(advertised).toContain(`"enum":${JSON.stringify(group)}`);
      // The Voice grouping keeps accepting the same operations as the shared editor.
      for (const input of [...valid, ...invalid]) {
        if (!('operations' in input) || input.target.kind !== 'capture') continue;
        const [operation] = input.operations;
        expect(schema.safeParse(input).success).toBe(ImageMarksOperationV1Schema.safeParse(operation).success);
      }
    }
  });
});

it('advertises a Session name for a named Voice send and allows the bound Session when unnamed', () => {
  const parameters = projectVoiceActionToolParameters(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1));
  expect(parameters.properties).toHaveProperty('sessionTitle');
  expect(parameters.properties).not.toHaveProperty('sessionId');
  const accepts = new Ajv2020({ strict: false, validateFormats: false }).compile(parameters);
  expect(accepts({ sessionTitle: 'Release notes', message: 'The checks passed.' })).toBe(true);
  expect(accepts({ sessionTitle: null, message: 'Run the tests.' })).toBe(true);
  expect(accepts({ message: 'Run the tests.' })).toBe(false);
});

it('advertises the distinction between returning an answer later and waiting in Voice on the reply parameter', () => {
  const parameters = projectVoiceActionToolParameters(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1));
  expect(parameters.properties).toMatchObject({
    reply: {
      enum: ['none', 'wait', 'return'],
      description: expect.stringMatching(/later.+return.+wait/s),
    },
  });
  const accepts = new Ajv2020({ strict: false, validateFormats: false }).compile(parameters);
  for (const reply of ['none', 'wait', 'return']) {
    expect(accepts({ sessionTitle: 'Release notes', message: 'What did the checks find?', reply })).toBe(true);
  }
});

it('memoizes non-inline Voice tool parameter projections per ActionSpec without re-running JSON Schema generation', () => {
  const spec = getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1);
  expect(spec.prompting?.voiceToolSchema).not.toBe('inline');
  const first = projectVoiceActionToolParameters(spec);
  const second = projectVoiceActionToolParameters(spec);
  expect(second).toBe(first);
});

it('routes a cold prepared preview Create through its canonical Machine approval owner', () => {
  const spec = getActionSpec('deployments.environments.create');
  const input = spec.inputSchema.parse({ serverId: 'home', projectSourceId: 'source', requestKey: 'preview-head-a',
    protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers', controllerMachineId: 'controller',
    buildMachineId: 'builder', contentArtifactId: 'exact-head-content', contentHeaderVersion: 1, contentBodyVersion: 1,
    preview: { templateEnvironmentId: 'template', expectedTemplateRevision: 1, runtimeTargetLinkId: 'template-runtime', pullRequestId: '17' },
    firstTargetLink: { contentArtifactId: 'runtime-content', contentHeaderVersion: 1, contentBodyVersion: 1,
      machines: [{ machineId: 'runtime', installationId: 'installation-runtime' }] } });
  expect(resolveActionExecutionPlacementForInput(spec, input, undefined, 'ui')).toBe('machine');
});

it.each([
  { actionId: 'machines.list' as const, input: { limit: 201 } },
  { actionId: 'servers.list' as const, input: { limit: 201 } },
  { actionId: 'paths.list_recent' as const, input: { limit: 201 } },
  { actionId: 'agents.backends.list' as const, input: { limit: 201 } },
  { actionId: 'agents.models.list' as const, input: { agentId: 'claude', limit: 201 } },
])('admits a deliberate 201-row discovery projection through $actionId', ({ actionId, input }) => {
  const schema = getActionSpec(actionId).inputSchema;
  expect(schema.safeParse(input).success).toBe(true);
  expect(schema.safeParse({ ...input, limit: 0 }).success).toBe(false);
  expect(schema.safeParse({ ...input, limit: 1.5 }).success).toBe(false);
});

it('classifies Machine RPC reads from Action effects and exact internal read facts, not route or safe labels', async () => {
  const owner = await import('./actionSpecs.js');
  expect(owner).toHaveProperty('isReadOnlyMachineRpcMethod', expect.any(Function));
  const readOnly = owner.isReadOnlyMachineRpcMethod;
  for (const method of [RPC_METHODS.MACHINES_VITALS_GET, RPC_METHODS.MACHINES_VITALS_HISTORY_GET,
    RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, RPC_METHODS.DAEMON_SESSION_GOAL_GET,
    RPC_METHODS.CAPABILITIES_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT,
    RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    RPC_METHODS.DAEMON_VITALS_WATCH, RPC_METHODS.DAEMON_PROCESSES_WATCH, RPC_METHODS.DAEMON_STORAGE_WATCH,
    RPC_METHODS.DAEMON_GUARD_WATCH]) {
    expect(readOnly(method), method).toBe(true);
  }
  // These existing Actions are user-safe but still have effects.
  for (const actionId of ['session.stop', 'session.spawn_new', 'machines.resources.policy.set'] as const) {
    const spec = getActionSpec(actionId);
    expect(spec.safety).toBe('safe');
    expect(spec.sideEffectClass).toBe('write');
    expect(readOnly(spec.bindings!.rpcMethod!), actionId).toBe(false);
  }
  for (const method of [RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE, RPC_METHODS.CAPABILITIES_INVOKE,
    RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, RPC_METHODS.DAEMON_SESSION_GOAL_SET, RPC_METHODS.DAEMON_SESSION_GOAL_CLEAR,
    RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET, SESSION_RPC_METHODS.SESSION_NOTES_SET,
    'unknown.method', 'unknown.read.get', 'constructor', `machine:${RPC_METHODS.MACHINES_VITALS_GET}`]) {
    expect(readOnly(method), method).toBe(false);
  }
  expect(resolveMachineRpcGovernance(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT).rpcClassification).toBe('internal_only');
  expect(resolveMachineRpcGovernance(RPC_METHODS.DAEMON_SESSION_GOAL_GET).rpcClassification).toBe('advisory_unclassified');
});

it.each([
  ['session.continue_with_replay', 'write'],
  ['session.rollback', 'danger'],
  ['session.checkpoint_code_rollback', 'danger'],
  ['session.handoff.prepare_target', 'write'],
  ['session.handoff.prepare_target.resume', 'write'],
  ['session.handoff.commit', 'write'],
  ['session.handoff.abort', 'write'],
  ['session.title.set', 'write'],
  ['session.permission_mode.set', 'write'],
  ['session.model.set', 'write'],
  ['session.archive', 'write'],
  ['session.unarchive', 'write'],
  ['session.goal.set', 'write'],
  ['session.goal.clear', 'write'],
  ['session.usageLimit.waitResume.enable', 'write'],
  ['session.usageLimit.waitResume.cancel', 'write'],
  ['session.usageLimit.checkNow', 'write'],
  ['session.usageLimit.consumeResetCredit', 'external'],
  ['agents.acp.backends.upsert', 'write'],
  ['agents.acp.backends.delete', 'write'],
  ['scm.diffSummary.commitPlan.recover', 'write'],
] as const)('publishes the effect of %s in Action discovery', (actionId, effect) => {
  expect(serializeActionSpec(getActionSpec(actionId))).toMatchObject({ id: actionId, sideEffectClass: effect });
});

it('publishes receiver mute and autonomous exchange controls to the Voice catalog', () => {
  const voiceActions = listVoiceToolActionSpecs().map(spec => spec.id);
  expect(voiceActions).toEqual(expect.arrayContaining([
    'session.delivery.mute.set',
    'session.delivery.mute.remove',
    'session.delivery.mute.list',
    'session.exchange.control',
  ]));
});

it('exposes status explanations without admitting target selectors or runtime status writes', () => {
  const spec = getActionSpec('session.status.set_reason');
  expect(spec.inputSchema.safeParse({ reason: 'Waiting for the build' }).success).toBe(true);
  expect(spec.inputSchema.safeParse({ reason: null }).success).toBe(true);
  for (const extra of [{ sessionId: 'other' }, { status: 'done' }, { thinking: false }]) {
    expect(spec.inputSchema.safeParse({ reason: 'Done', ...extra }).success).toBe(false);
  }
  for (const surface of ['ui', 'voice', 'agent', 'mcp', 'cli'] as const) {
    expect(isActionSpecSurfacedOn(spec, surface)).toBe(true);
  }
  expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(false);
});

it('PARITY2 publishes hook inventory and registry installation with user-changeable approval defaults', () => {
  for (const id of ['plugins.sessionHooks.status.get', 'prompt_registry.install', 'plugins.permissions.grants.list', 'plugins.permissions.grants.revoke'] as const) {
    for (const surface of ['agent', 'mcp'] as const) {
      expect(listActionSpecsForCatalogSurface({ surface }).map(spec => spec.id), `${id}:${surface}`).toContain(id);
    }
  }
  for (const surface of ['agent', 'mcp'] as const) {
    for (const id of ['prompt_registry.install', 'plugins.permissions.grants.revoke'] as const) {
      const spec = getActionSpec(id);
      expect(resolveActionApprovalRouting({ actionId: id, spec, context: { surface } }).required).toBe(true);
      expect(resolveActionApprovalRouting({ actionId: id, spec, context: { surface },
        settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [id]: [surface] } }),
      }).required).toBe(false);
    }
    for (const id of ['plugins.sessionHooks.status.get', 'plugins.permissions.grants.list'] as const) {
      expect(resolveActionApprovalRouting({ actionId: id, spec: getActionSpec(id), context: { surface } }).required).toBe(false);
    }
    expect(getActionSpec('plugins.permissions.grants.request').surfaces[surface]).toBe(false);
  }
});

const RETIRED_UNBACKED_RUNTIME_ACTION_IDS = [
  'browser.automation.evaluate',
  'browser.automation.elementPicker.start',
  'browser.automation.elementPicker.cancel',
  'devices.simulator.stream.open',
  'devices.simulator.stream.close',
] as const;

it('looks up canonical Action specs without scanning the catalog on each call', () => {
  const specs = listActionSpecs();
  // Observe the real built-in operation, without replacing its implementation.
  const find = vi.spyOn(Array.prototype, 'find');
  try {
    for (const spec of specs) expect(getActionSpec(spec.id)).toBe(spec);
    expect(find.mock.contexts.filter(context => context === specs)).toHaveLength(0);
    expect(() => getActionSpec('missing.spec' as ActionId)).toThrow('Unknown action spec: missing.spec');
  } finally {
    find.mockRestore();
  }
});

it('registers every declared Action before approval defaults read the catalog', () => {
  expect(listActionSpecs().map(spec => spec.id).sort()).toEqual([...ACTION_IDS].sort());
  const spec = getActionSpec('tasks.internal.reorder');
  expect(spec.executionPlacement).toBe('account');
  expect(() => resolveActionApprovalRouting({
    actionId: spec.id, spec, context: { surface: 'agent' },
  })).not.toThrow();
});

describe('Profile entity operation parity', () => {
  it('admits typed row edits and requires consent for deletion and secret selection', () => {
    const edit = listActionSpecs().find((spec) => spec.id === 'launch_profiles.save');
    expect(edit).toBeDefined();
    expect(edit?.inputSchema.safeParse({ id: 'profile-a', expectedRevision: 4,
      profile: { v: 3, id: 'profile-a', name: 'Edited', createdAt: 1, updatedAt: 2 } }).success).toBe(true);
    expect(edit?.inputSchema.safeParse({ operation: 'save', payload: {} }).success).toBe(false);
    expect(listActionSpecs().find((spec) => spec.id === 'launch_profiles.delete')?.safety).toBe('danger');
    expect(listActionSpecs().find((spec) => spec.id === 'launch_profiles.secrets.select')?.safety).toBe('danger');
  });
});

describe('Composer state mutation Actions', () => {
  it('shares the reversible config-option mutation through its Session owner', () => {
    expect(getActionSpec(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1)).toMatchObject({
      sideEffectClass: 'write',
      safety: 'safe',
      executionPlacement: 'session',
      placements: [],
      surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    });
  });
  it('uses one Session capability Action on the UI and automation surfaces', () => {
    expect(getActionSpec('session.capabilities.set')).toMatchObject({
      sideEffectClass: 'write',
      safety: 'danger',
      approval: { result: 'required', flow: 'deferred' },
      placements: [],
      surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    });
  });
  it('defaults connected-account routing changes to approval', () => {
    expect(getActionSpec('session.connected_services_auth.set')).toMatchObject({
      sideEffectClass: 'write',
      safety: 'danger',
      // e7e3e2cdcfb2 routes both picker and Agent choices through the Session owner.
      executionPlacement: 'session',
      placements: [],
      surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    });
  });
});

describe('authenticated Home continuation Action catalog', () => {
  it('publishes a human-decided client operation without bootstrap or secret material inputs', () => {
    const spec = getActionSpec('account.home_continuation.invoke');
    expect(spec).toMatchObject({ requiredAuthority: 'present_user', executionPlacement: 'client',
      approval: { result: 'required' }, surfaces: { ui: true, agent: true, mcp: true, cli: false, api: true } });
    expect(resolveActionSurfaceAvailability({ actionId: spec.id, surface: 'mcp', requireToolBinding: true }))
      .toMatchObject({ available: true });
    const schema = spec.agentInputSchema ?? spec.inputSchema;
    expect(schema.safeParse({ commandId: 'current-ui:home', operation: 'choose', homeServerIdentityId: 'public-home' }).success).toBe(true);
    expect(schema.safeParse({ commandId: 'current-ui:home', operation: 'choose' }).success).toBe(false);
    for (const field of ['key', 'credential', 'qr']) {
      expect(schema.safeParse({ commandId: 'current-ui:home', operation: 'refresh', [field]: 'human-only' }).success, field).toBe(false);
    }
    expect(schema.safeParse({ commandId: 'current-ui:home', operation: 'bootstrap' }).success).toBe(false);
  });
});

describe('Work authoring surface parity', () => {
  it('makes every Role intent and profile publication discoverable on MCP with the existing mutation policy', () => {
    for (const id of [...ROLE_ACTION_IDS_V1, 'launch_profiles.publish'] as const) {
      expect(resolveActionSurfaceAvailability({ actionId: id, surface: 'mcp', requireToolBinding: true }))
        .toMatchObject({ available: true });
    }
    for (const id of ['roles.create', 'roles.update', 'roles.delete', 'roles.override.set', 'roles.override.reset', 'launch_profiles.publish'] as const) {
      expect(getActionSpec(id).safety, id).toBe('danger');
    }
  });

  it('projects the review verdict and existing-run resume operations to the CLI and MCP', () => {
    for (const id of ['reviews.comments.list', 'reviews.comments.transition', 'reviews.comments.setDisposition', 'execution.run.ensure'] as const) {
      expect(resolveActionSurfaceAvailability({ actionId: id, surface: 'cli' }))
        .toMatchObject({ available: true });
      expect(getActionSpec(id).cli?.commands.some(command => command.visibility === 'canonical'), id).toBe(true);
      expect(resolveActionSurfaceAvailability({ actionId: id, surface: 'mcp', requireToolBinding: true }))
        .toMatchObject({ available: true });
    }
    expect(getActionSpec('reviews.comments.setDisposition').cli?.commands)
      .toContainEqual({ path: ['reviews', 'comments', 'set-disposition'], visibility: 'canonical' });
    expect(getActionSpec('execution.run.ensure').surfaces.ui).toBe(true);
    expect(getActionSpec('execution.run.ensure').bindings?.rpcMethod).toBe(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE);
    expect(getActionSpec('execution.run.ensure').inputSchema.safeParse({ sessionId: 'session', runId: 'run', resume: true }).success).toBe(true);
  });
});

describe('reviewed Prompt Library Action contract', () => {
  it('admits the closed reviewed revision while refusing unknown mutation authority', () => {
    const input = { artifactId: 'doc', title: 'Edited', markdown: '', expectedRevision: { headerVersion: 2, bodyVersion: 3 } };
    const spec = getActionSpec('prompt_doc.update');
    expect(spec.inputSchema.parse(input)).toEqual(input);
    expect(spec.inputSchema.safeParse({ ...input, expectedRevision: { ...input.expectedRevision, approval: true } }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ ...input, approved: true }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ artifactId: 'doc', title: 'Edited', markdown: '' }).success).toBe(true);
    expect(getActionSpec('prompt_doc.get').outputSchema.safeParse({ ok: true, artifactId: 'doc', title: 'Prompt', markdown: '',
      revision: input.expectedRevision }).success).toBe(true);
  });

  it('projects the existing eligible prompt operations to Voice without losing dangerous edit policy', () => {
    const voiceIds = listActionSpecsForSurface('voice').map(spec => spec.id);
    for (const id of ['prompt_doc.get', 'prompt_doc.create', 'prompt_doc.favorite.set', 'prompts.library.list', 'prompt_doc.update'] as const) {
      expect(voiceIds).toContain(id);
    }
    expect(getActionSpec('prompt_doc.update').safety).toBe('danger');
  });
});

describe('Action execution placement owner', () => {
  it.each(['daemon.filesystem.copy', 'daemon.filesystem.upload', 'daemon.filesystem.download'] as const)(
    'withholds live transfer endpoint capabilities from %s observations', actionId => {
      const spec = getActionSpec(actionId);
      expect(spec.approvalResultCustody).toBe('live_only');
      expect(spec.projectObservationOutput?.({
        prepared: { endpointCandidates: [{ url: 'https://home.example/transfer/private-capability', authorizationToken: 'private-bearer' }] },
      })).toEqual({ redacted: true });
    },
  );
  it('keeps memory documents Account-owned and live memory observations Machine-owned', () => {
    for (const id of MEMORY_DOCUMENT_ACTION_IDS_V1) {
      expect(getActionSpec(id).executionPlacement).toBe('account');
    }
    for (const id of ['memory.search', 'memory.get_window', 'memory.ensure_up_to_date'] as const) {
      expect(getActionSpec(id).executionPlacement).toBe('machine');
    }
    for (const id of ['session.bot.set', 'session.title.set'] as const) {
      expect(getActionSpec(id).executionPlacement).toBe('account');
    }
  });
});

const RUNTIME_ACTION_IDS = [
  'browser.view.open',
  'browser.view.close',
  'browser.view.focus',
  'browser.target.set',
  'browser.navigate',
  'browser.reload',
  'browser.goBack',
  'browser.goForward',
  'browser.stop',
  'browser.diagnostics.snapshot',
  'browser.diagnostics.clear',
  'browser.diagnostics.pause',
  'browser.diagnostics.resume',
  'browser.diagnostics.eval',
  'browser.diagnostics.getProperties',
  'browser.diagnostics.releaseObjectGroup',
  'browser.diagnostics.elementPicker.start',
  'browser.diagnostics.elementPicker.cancel',
  'browser.context.capturePage',
  'browser.context.captureScreenshot',
  'browser.context.captureSelectedElement',
  'browser.context.captureNetworkSummary',
  'browser.context.captureConsoleSummary',
  'browser.context.annotation.start',
  'browser.context.annotation.cancel',
  'browser.context.annotation.attachDraft',
  'browser.context.attachToComposer',
  'browser.context.attachToAgentTurn',
  'browser.context.clear',
  'browser.automation.status',
  'browser.automation.snapshot',
  'browser.automation.semanticSnapshot',
  'browser.automation.queryElements',
  'browser.automation.waitFor',
  'browser.automation.check',
  'browser.automation.timeline.get',
  'browser.automation.cancelActive',
  'browser.automation.navigate',
  'browser.automation.reload',
  'browser.automation.goBack',
  'browser.automation.goForward',
  'browser.automation.click',
  'browser.automation.tap',
  'browser.automation.type',
  'browser.automation.press',
  'browser.automation.scroll',
  'browser.automation.hover',
  'browser.automation.focus',
  'browser.automation.select',
  'browser.automation.setValue',
  'browser.automation.upload',
  'browser.automation.drag',
  'browser.recording.start',
  'browser.recording.stop',
  'browser.recording.cancel',
  'browser.recording.status',
  'browser.recording.listForView',
  'browser.recording.discard',
  'browser.recording.cleanupExpired',
  'browser.recording.attachToComposer',
  'localServices.inventory.list',
  'localServices.inventory.refresh',
  'localServices.launcher.snapshot',
  'localServices.launcher.start',
  'localServices.launcher.openPreview',
  'localServices.launcher.registerPreview',
  'localServices.launcher.history.clear',
  'localServices.preview.openOrCreate',
  'localServices.preview.status',
  'localServices.preview.revoke',
  'localServices.publicPreview.create',
  'localServices.publicPreview.status',
  'localServices.publicPreview.revoke',
  'localServices.publicPreview.copyUrl',
  'localServices.actions.copyUrl',
  'localServices.actions.openPreview',
  'localServices.actions.forget',
  'localServices.actions.stopManaged',
  'localServices.actions.restartManaged',
  'localServices.actions.terminateDetected',
  'peerMediation.observability.snapshot',
  'peerMediation.observability.subscribe',
  'peerMediation.observability.unsubscribe',
  'devices.simulator.list',
  'devices.simulator.stream.keyframe',
  'devices.simulator.stream.snapshot',
  'devices.simulator.stream.quality.set',
  'devices.simulator.stream.fps.set',
  'devices.simulator.stream.scale.set',
  'devices.simulator.lease.acquire',
  'devices.simulator.lease.renew',
  'devices.simulator.lease.release',
  'devices.simulator.input.tap',
  'devices.simulator.input.swipe',
  'devices.simulator.input.text',
  'devices.simulator.input.key',
  'devices.simulator.input.button',
  'devices.simulator.input.orientation',
  'devices.simulator.input.pinch',
  'devices.simulator.input.rotate',
  'devices.simulator.sideband.request',
] as const;

const TEAM_NON_REFRESHABLE_DANGER_ACTION_ID_SET = new Set<ActionId>([
  TEAM_SETUP_RUN_ACTION_ID_V1,
  // Preparation returns partial outcomes from the answering app's captured encryption owner.
  'teams.members.history.prepare',
  // The key lives only in the open request and is never kept for a later answer.
  'teams.compute.providers.connect',
  'teams.compute.providers.key.replace',
  'teams.credentials.test',
  'teams.credentials.externalKeys.create',
  'teams.credentials.externalKeys.authorize',
  'teams.invitations.create',
  'teams.invitations.reissue',
  'teams.identity.connections.test.start',
  'teams.identity.connections.test.consume',
  'teams.identity.workos.adminPortalLink.create',
]);
const TEAM_DEFERRED_APPROVAL_REPLAY_SAFE_ACTION_ID_SET = new Set(
  TEAM_ACTION_IDS_V1.filter(
    (id) => getActionSpec(id).safety === 'danger'
      && !TEAM_NON_REFRESHABLE_DANGER_ACTION_ID_SET.has(id),
  ),
);
const WORKFLOW_READ_ACTION_ID_SET = new Set([
  'workflow.validate',
  'workflow.subjects.list',
  'workflow.activity.list',
  'workflow.definition.list',
  'workflow.definition.get',
  'workflow.definition.import',
  'workflow.definition.export',
  'workflow.definition.capture',
  'workflow.run.list',
  'workflow.run.summaries',
  'workflow.run.get',
  'workflow.run.wait',
  'workflow.run.invocations.list',
  'workflow.run.invocations.get',
  'workflow.trigger.list',
  'workflow.store.version',
  'workflow.store.updates.check',
] as const);

const HOME_PUBLIC_PROFILE_DEFERRED_ACTION_IDS = [
  'home.public_profiles.restrict',
  'home.public_profiles.restore',
  'home.public_profiles.handle_reclaim',
] as const;

const RESULT_REQUIRED_BLOCKING_ACTION_IDS = [
  'secrets.shared.hostedCredentials.list',
  'reviews.comments.claimPublicationDispatch',
  'plugin.webhook.delivery.movePending',
  ...ROLE_ACTION_IDS_V1,
  'artifact.public_link.create',
  'artifact.public_link.list',
  'artifact.public_link.revoke',
  'artifact.access.grants.list',
  'artifact.access.grants.set',
  'artifact.access.grants.remove',
  'notifications.notify_me',
  'plugin.webhook.endpoint.ensure',
  'launch_profiles.publish',
  'prompt_doc.get',
  'agents.acp.backends.upsert',
  'agents.acp.backends.delete',
  'secrets.shared.list',
  'follow.get',
  'follow.preferences.get',
  'action.spec.search',
  'action.spec.get',
  'action.options.resolve',
  'action.invoke',
  'account.plugins.data.erase',
  'account.sessions.signOutEverywhere',
  'account.encryption.automationTemplates.recover',
  'account.encryption.historicalKey.forget',
  'account.security.get',
  'account.identity.disconnect',
  'plugin.webhook.endpoint.credential.configure',
  'plugin.webhook.endpoint.credential.rotate',
  'account.password.enroll',
  'account.password.change',
  'account.password.remove',
  'account.email.change.request',
  'account.apiTokens.create',
  'account.apiTokens.update',
  'account.apiTokens.revoke',
  'account.apiTokens.revokeAll',
  'machines.pools.list',
  'machines.pools.get',
  'machines.pools.resolve',
  'sessions.runner.activation.get',
  'sessions.subagents.list',
  'sessions.subagents.get',
  'sessions.subagents.watch',
  'execution.run.list',
  'execution.run.get',
  'execution.run.stream.read',
  'execution.run.wait',
  'session.handoff.prepare_target_result.get',
  'session.handoff.status.get',
  'workspace.sync.relationships.list',
  'workspace.sync.conflicts.list',
  'workspace.sync.conflict.inspect',
  'paths.list_recent',
  'projects.list',
  'prompts.invocations.list',
  'prompts.invocation.resolve',
  'prompts.library.list',
  'machines.list',
  'servers.list',
  'review.engines.list',
  'agents.backends.list',
  'agents.models.list',
  'agents.config_options.list',
  'agents.session_modes.list',
  'session.status.get',
  'session.work_state.get',
  'session.goal.get',
  'session.goal.clear',
  'session.usageLimit.checkNow',
  'session.usageLimit.consumeResetCredit',
  'session.terminalComposer.clear',
  'session.pendingInput.interruptAndRun',
  'session.presentation.apply',
  'session.vendor_plugin_catalog.list',
  'session.skill_catalog.list',
  'session.history.get',
  'session.transcript.get',
  'session.events.get',
  'session.wait.idle',
  'session.board.get',
  'discussion.list',
  'discussion.get',
  'discussion.read',
  'discussion.participants.list',
  'discussion.access.grants.list',
  'session.list',
  'session.activity.get',
  'session.messages.recent.get',
  'memory.search',
  'memory.get_window',
  'memory.ensure_up_to_date',
  'daemon.filesystem.readFile',
  'daemon.filesystem.listDirectory',
  'daemon.filesystem.getDirectoryTree',
  'daemon.filesystem.listRoots',
  'daemon.filesystem.browseDirectory',
  'bugreport.collectDiagnostics',
  'bugreport.getLogTail',
  'approval.request.list',
  'approval.request.get',
  'plugins.permissions.grants.list',
  'plugins.list',
  'plugins.change.status',
  'plugins.settings.list',
  'plugins.settings.get',
  'plugins.settings.secret.status',
  'plugin.webhook.endpoint.read',
  'plugin.webhook.endpoint.checkCorrespondence',
  'plugin.webhook.endpoint.ensure',
  'plugins.sessionHooks.status.get',
  'session.log.tail',
  'transcript.page',
  'transcript.readAfter',
  'transcript.follow',
  'transcript.search',
  'ui.current_context.read',
  'ui.current_context.command.invoke',
  'composer.transaction.apply',
  'composer.attachments.pick',
  'repository.upload.pick',
  'sessions.external.candidates.list',
  'sessions.external.operation.status.get',
  'sessions.external.status.get',
  'sessions.external.transcript.page',
  'sessions.external.transcript.readAfter',
  'sessions.spawn.profiles.list',
  'sessions.spawn.connected_services.list',
  'sessions.spawn.mcp_servers.preview',
  'scm.pullRequest.list',
  'scm.pullRequest.get',
  'scm.pullRequest.openCompose',
  'scm.hostingRepository.describePublishTargets',
  'scm.diffSummary.generate',
  ...HOME_GOVERNANCE_ACTION_IDS_V1.filter((id) => !(HOME_PUBLIC_PROFILE_DEFERRED_ACTION_IDS as readonly string[]).includes(id)),
  ...TEAM_ACTION_IDS_V1.filter(
    (id) => !TEAM_DEFERRED_APPROVAL_REPLAY_SAFE_ACTION_ID_SET.has(id) && id !== 'teams.update' && id !== 'teams.usage.sharing.set',
  ),
  ...MANAGED_GITHUB_APP_ACTION_IDS_V1,
  ...MANAGED_IDENTITY_PROVIDER_ACTION_IDS_V1,
  ...WORKFLOW_ACTION_IDS_V1.filter((id) => WORKFLOW_READ_ACTION_ID_SET.has(id)),
  ...RUNTIME_ACTION_IDS,
];

const RESULT_REQUIRED_DEFERRED_ACTION_IDS = [
  ...HOME_PUBLIC_PROFILE_DEFERRED_ACTION_IDS,
  ...TEAM_DEFERRED_APPROVAL_REPLAY_SAFE_ACTION_ID_SET,
  'teams.update',
  'teams.usage.sharing.set',
  'workspace.sync.conflict.resolve',
  'session.rollback',
  'session.checkpoint_code_rollback',
  'workspace.sync.relationship.create',
  ...SHARED_SAVED_SECRET_ACTION_IDS_V1.filter((id) => id !== 'secrets.shared.list' && id !== 'secrets.shared.reveal'
    && id !== 'secrets.shared.hostedCredentials.list' && !isSharedSavedSecretClientReadActionIdV1(id)),
];

const RESULT_NONE_DEFERRED_ACTION_IDS = [
  // Read-only token inventory with a strict summary output (3102423a692).
  'account.apiTokens.list',
  // Session-access reads, now that their declared family is projected into the
  // canonical id list. Their classification is the Session-access owner's.
  'session.access.grants.list',
  'session.public_link.get',
  'session.responsibility.candidates.list',
  'follow.list',
  'follow.preview',
  'session.stop',
  'session.delete',
  'session.folder.set',
  'session.tags.set',
  'session.title.set',
  'session.approval_reviewer.set',
  'session.read_state.set',
  'session.attention.set',
  'session.permission_mode.set',
  'session.model.set',
  'session.archive',
  'session.unarchive',
  'session.goal.set',
  'session.usageLimit.waitResume.enable',
  'session.usageLimit.waitResume.cancel',
  'transcript.unfollow',
  'ui.voice_global.reset',
  'prompt_doc.update',
  'prompt_doc.create',
  'prompt_doc.favorite.set',
  'prompt_bundle.update',
  'approval.request.create',
  'approval.request.decide',
  'plugins.permissions.grants.request',
  'plugins.permissions.grants.grant',
  'plugins.permissions.grants.dismissRequest',
  'plugin.webhook.endpoint.convergeTarget',
  'plugin.webhook.endpoint.revoke',
  'plugin.webhook.endpoint.retarget',
  'plugin.webhook.endpoint.credential.finishRotation',
  'plugins.settings.set',
  'plugins.settings.reset',
  'plugins.settings.secret.bind',
  'plugins.settings.secret.unbind',
  'plugins.settings.secret.delete',
  'automation.event.sources.list',
  'automation.event.admit',
  'automation.event.source.status.report',
  'automation.conversation.targets.list',
  'automation.conversation.target.verify',
  'automation.conversation.admit',
  'session.permission.remote.pending.list',
  'session.permission.remote.respond',
  'session.user_action.remote.answer',
  'session.permission.remote.grants.list',
  'session.permission.remote.grants.revoke',
  'reviews.comments.create',
  'reviews.comments.list',
  'reviews.comments.get',
  'reviews.comments.transition',
  'reviews.comments.edit',
  'reviews.comments.reply',
  'reviews.comments.redact',
  'reviews.comments.setDisposition',
  'reviews.comments.attachEvidence',
  'reviews.comments.bulkTransition',
] as const;

const RESULT_OPTIONAL_DEFERRED_ACTION_IDS = [
  // P42-5 Reveal returns a value-free display outcome; an Agent/MCP request is
  // an ordinary default Ask whose Allow displays only in the approving app.
  'secrets.shared.reveal',
  'ui.pet.choose',
  'prompt_registry.install',
  'plugins.permissions.grants.revoke',
  'session.manager.set',
  // Session-access mutations, mirrored from their owner's rows now that the
  // declared family is projected into the canonical id list.
  'session.access.grant.set',
  'session.access.grant.remove',
  'session.access.context.set',
  'session.responsibility.set',
  'session.public_link.create',
  'session.public_link.remove',
  'machines.pools.create',
  'machines.pools.update',
  'machines.pools.delete',
  ...WORKFLOW_ACTION_IDS_V1.filter((id) => !WORKFLOW_READ_ACTION_ID_SET.has(id)),
  'sessions.runner.activation.create',
  'sessions.runner.activation.cancel',
  'follow.set',
  'follow.remove',
  'follow.preferences.set',
  'review.start',
  'subagents.plan.start',
  'subagents.delegate.start',
  'voice_agent.start',
  'sessions.subagents.upsert',
  'sessions.subagents.updateStatus',
  'sessions.subagents.complete',
  'execution.run.start',
  'execution.run.send',
  'execution.run.ensure',
  'execution.run.ensure_or_start',
  'execution.run.stream.start',
  'execution.run.stream.cancel',
  'execution.run.stop',
  'execution.run.action',
  'execution.run.permission.respond',
  'session.open',
  'session.fork',
  'session.continue_with_replay',
  'session.handoff',
  'session.handoff.prepare_target',
  'session.handoff.prepare_target.resume',
  'session.handoff.commit',
  'session.handoff.abort',
  'session.spawn_new',
  'session.message.send',
  'session.board.item.upsert',
  'session.board.item.remove',
  'session.board.layout.update',
  'discussion.create',
  'discussion.post',
  'discussion.reply',
  'discussion.invite',
  'discussion.participant.remove',
  'discussion.leave',
  'discussion.owner.transfer',
  'discussion.access.grants.set',
  'discussion.access.grants.remove',
  'discussion.rename',
  'discussion.archive',
  'discussion.restore',
  'discussion.read_state.set',
  'session.permission.respond',
  'session.user_action.answer',
  'session.mode.set',
  SESSION_CONFIG_OPTION_SET_ACTION_ID_V1,
  'session.connected_services_auth.set',
  'session.target.primary.set',
  'session.target.tracked.set',
  'ui.voice_agent.teleport',
  'daemon.filesystem.writeFile',
  'bugreport.uploadArtifact',
  'transcript.import',
  'sessions.external.candidate.delete',
  'sessions.external.link.ensure',
  'sessions.external.follow',
  'sessions.external.unfollow',
  'sessions.external.backgroundFollow.set',
  'sessions.external.takeover',
  'sessions.external.materialize.start',
  'sessions.external.takeover.start',
  'sessions.external.operation.cancel',
  'sessions.external.operation.resume',
  'sessions.external.operation.retry',
  'sessions.external.operation.discard',
  'scm.pullRequest.openOrReuse',
  'scm.pullRequest.checkout',
  'scm.pullRequest.prepareWorktree',
  'scm.reviewWorkspace.materializePrepared',
  'scm.pullRequest.runStacked',
  'scm.repository.clone',
  'scm.repository.init',
  'scm.repository.removeIndexLock',
  'scm.hostingRepository.publish',
  'plugins.scaffold',
  'plugins.install',
  'plugins.uninstall',
  'plugins.dev.submit',
  'plugins.dev.install',
  'plugins.dev.typecheck',
  'plugins.dev.build',
  'plugins.dev.test',
  'plugins.doctor',
  'plugins.pack',
  'plugins.reload',
  'plugins.sessionHooks.install',
  'plugins.sessionHooks.disable',
  'plugins.sessionHooks.enable',
  'plugins.sessionHooks.uninstall',
] as const;

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

function resolveExpectedApprovalFlow(approval: { flow?: 'blocking' | 'deferred'; result: 'required' | 'optional' | 'none' }): 'blocking' | 'deferred' {
  if (approval.flow) return approval.flow;
  return approval.result === 'required' ? 'blocking' : 'deferred';
}

describe('Action Spec Registry', () => {
  it('admits a workspace shell tool only as an approved machine action', () => {
    const actionId = PublicActionIdSchema.parse('workspace.files.exec');
    const spec = getActionSpec(actionId);
    expect(spec).toMatchObject({
      executionPlacement: 'machine',
      safety: 'danger',
      approval: { result: 'required' },
      surfaces: { agent: true, mcp: true },
    });
  });
  it('declares origin daemon admission without broadening neighboring Machine Actions or public discovery', () => {
    for (const actionId of [...PLUGIN_DEV_LOOP_ACTION_IDS_V1, 'machines.services.logs.read', 'machines.services.adopt'] as const) {
      expect(getActionSpec(actionId).originalExecution?.daemonIngressSurfaces, actionId).toEqual(['cli', 'ui']);
    }
    expect(getActionSpec('machines.services.exec').originalExecution?.daemonIngressSurfaces).toEqual(['ui']);
    expect(getActionSpec('localServices.actions.restartManaged').originalExecution?.daemonIngressSurfaces).toEqual(['cli', 'ui']);
    expect(getActionSpec('machines.reboot').originalExecution?.daemonIngressSurfaces).toEqual(['ui']);
    const terminal = getActionSpec('machines.terminal.list');
    expect(terminal.originalExecution?.daemonIngressSurfaces).toEqual(['cli']);
    const neighbor = getActionSpec('machines.storage.summary.get');
    expect(neighbor.executionPlacement).toBe('machine');
    expect(neighbor.originalExecution?.daemonIngressSurfaces).toBeUndefined();
    expect(serializeActionSpec(terminal)).not.toHaveProperty('originalExecution');
    expect(serializeActionSpec(terminal)).not.toHaveProperty('invocationServerIdForInput');
    expect(actionSpecToActionDefinitionV1(terminal)).not.toHaveProperty('invocationServerIdForInput');
  });

  it('keeps the receipt-bearing workspace conflict RPC private to the daemon Action adapter', () => {
    const spec = getActionSpec('workspace.sync.conflict.resolve');
    expect(spec.surfaces.rpc).toBe(false);
    expect(spec.bindings?.rpcMethod).toBeUndefined();
    expect(spec.surfaceBindings?.rpc).toBeUndefined();
  });
  it('registers plugin dev-loop actions on agent, cli, and mcp surfaces', () => {
    const expectations = [
      ['plugins.scaffold', 'danger'],
      ['plugins.install', 'danger'],
      ['plugins.git.preview', 'safe'],
      ['plugins.uninstall', 'danger'],
      ['plugins.enable', 'danger'],
      ['plugins.disable', 'danger'],
      ['plugins.rollback', 'danger'],
      ['plugins.trust.forget', 'danger'],
      ['plugins.update_policy.set', 'danger'],
      ['plugins.dev.submit', 'danger'],
      ['plugins.dev.unregister', 'danger'],
      ['plugins.dev.install', 'danger'],
      ['plugins.dev.typecheck', 'danger'],
      ['plugins.dev.build', 'danger'],
      ['plugins.dev.test', 'danger'],
      ['plugins.dev.publication.inspect', 'safe'],
      ['plugins.dev.publication.prepare', 'safe'],
      ['plugins.dev.publish', 'danger'],
      ['plugins.dev.publication.status', 'safe'],
      ['plugins.doctor', 'danger'],
      ['plugins.pack', 'danger'],
      ['plugins.reload', 'danger'],
      ['plugins.list', 'safe'],
      ['plugins.change.status', 'safe'],
      ['plugins.change.decline', 'safe'],
      ['plugins.logs.read', 'safe'],
    ] as const;

    for (const [actionId, safety] of expectations) {
      const spec = getActionSpec(actionId as ActionId);
      // Declining a review is the person's own answer in the App that showed it.
      const openToCallers = actionId !== 'plugins.change.decline';
      expect(spec.safety).toBe(safety);
      expect(spec.surfaces.agent).toBe(openToCallers);
      expect((spec.surfaces as Record<string, unknown>).session_agent).toBeUndefined();
      expect(spec.surfaces.cli).toBe(openToCallers);
      expect(spec.surfaces.mcp).toBe(openToCallers);
      expect(spec.surfaces.plugin).toBe(openToCallers);
      expect(spec.bindings?.mcpToolName).toBe(actionId.replaceAll('.', '_'));
      expect(spec.outputSchema).toBeDefined();
    }

    expect(expectations.map(([actionId]) => actionId)).toEqual(PLUGIN_DEV_LOOP_ACTION_IDS_V1);
    expect(SIGNED_ROOT_ACTION_IDS).toEqual(expect.arrayContaining(expectations.map(([actionId]) => actionId)));
    expect(PUBLIC_ACTION_IDS).toEqual(expect.arrayContaining(
      expectations
        .map(([actionId]) => actionId)
        .filter((actionId) => getActionSpec(actionId).surfaces.api),
    ));
    expect(PUBLIC_ACTION_IDS).not.toContain('plugins.dev');
  });

  it('admits the development Settings operations through the same machine Action family', () => {
    for (const actionId of ['plugins.dev.submit', 'plugins.dev.unregister', 'plugins.dev.test', 'plugins.pack']) {
      const spec = getActionSpec(actionId as ActionId);
      expect(spec.surfaces.ui).toBe(true);
      expect(spec.inputSchema.safeParse(actionId === 'plugins.pack'
        ? { locator: '/workspace/plugin' }
        : { projectRoot: '/workspace/plugin' }).success).toBe(true);
    }
  });

  it('projects daemon-issued plugin reviews through one typed pending-review envelope', () => {
    const schema = getActionSpec('plugins.dev.submit').outputSchema;

    expect(schema?.safeParse({
      ok: false,
      kind: 'plugins_dev_submit',
      outcome: 'reviewRequired',
      pendingReview: {
        kind: 'reviewRequired', reviewKind: 'projectTrust',
        pendingChangeId: 'pending-plugin-change',
        review: { sourceRootPath: '/plugins/acme' },
      },
    }).success).toBe(true);
    expect(schema?.safeParse({
      ok: false,
      kind: 'plugins_install',
      outcome: 'reviewRequired',
      pendingReview: {
        kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
        pendingChangeId: 'pending-plugin-change',
        review: { pluginId: 'acme.plugin' },
      },
    }).success).toBe(true);

    expect(schema?.safeParse({
      ok: false,
      kind: 'plugins_dev_submit',
      outcome: 'reviewRequired',
      pendingChangeId: 'pending-plugin-change',
      review: { sourceRootPath: '/plugins/acme' },
    }).success).toBe(false);
    expect(schema?.safeParse({
      ok: false,
      kind: 'plugins_dev_submit',
      outcome: 'reviewRequired',
    }).success).toBe(false);
    expect(schema?.safeParse({
      ok: false,
      kind: 'plugins_reload',
      outcome: 'reviewRequired',
      pendingReview: {
        kind: 'pending',
        pendingChangeId: 'pending-plugin-change',
        review: {},
      },
    }).success).toBe(false);
    expect(schema?.safeParse({
      ok: true,
      kind: 'plugins_unknown',
    }).success).toBe(false);

    expect(serializeActionSpec(getActionSpec('plugins.dev.submit')).outputSchema).toMatchObject({
      anyOf: expect.any(Array),
    });

    expect(getActionSpec('plugins.change.status').outputSchema?.safeParse({
      ok: true,
      kind: 'plugins_change_status',
      status: { kind: 'daemonUnavailable' },
    }).success).toBe(true);
  });

  it('admits declared Settings administration on UI, Agent and MCP through bound Actions', () => {
    for (const actionId of [
      'plugins.settings.list',
      'plugins.settings.get',
      'plugins.settings.set',
      'plugins.settings.reset',
      'plugins.settings.secret.status',
      'plugins.settings.secret.bind',
      'plugins.settings.secret.unbind',
      'plugins.settings.secret.delete',
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.ui).toBe(true);
      for (const surface of ['agent', 'mcp'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId, surface, requireToolBinding: true }))
          .toMatchObject({ available: true });
      }
      expect(spec.surfaces.cli).toBe(true);
    }
    for (const actionId of ['plugins.settings.secret.bind', 'plugins.settings.secret.unbind', 'plugins.settings.secret.delete'] as const) {
      expect(getActionSpec(actionId).surfaces.api).toBe(false);
      expect(PublicActionIdSchema.safeParse(actionId).success).toBe(false);
    }
  });

  it('defaults package trust to an ordinary approval Artifact with user-changeable policy', () => {
    for (const retiredActionId of ['plugins.call', 'plugins.trust']) {
      expect(ActionIdSchema.safeParse(retiredActionId).success).toBe(false);
      expect(() => getActionSpec(retiredActionId as ActionId)).toThrow();
    }

    const install = getActionSpec('plugins.install');
    expect(install.approval.result).toBe('optional');
    expect(resolveExpectedApprovalFlow(install.approval)).toBe('deferred');
    expect(install.approvalPolicy).toMatchObject({ uiConfirmation: 'policy' });
    for (const surface of ['ui', 'cli', 'agent', 'mcp', 'plugin', 'api'] as const) {
      const context = { surface, authority: surface === 'ui' || surface === 'cli' ? 'present_user' as const : 'account_automation' as const };
      expect(resolveActionApprovalRouting({ actionId: install.id, spec: install, context }).required)
        // Typed at the person's own command line, the command is their yes.
        .toBe(surface !== 'ui' && surface !== 'cli');
      if (surface === 'ui') {
        expect(resolveActionApprovalRouting({ actionId: install.id, spec: install, context }))
          .toMatchObject({ required: false, uiConfirmationRequired: true });
      }
      expect(resolveActionApprovalRouting({ actionId: install.id, spec: install, context,
        settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [install.id]: [surface] } }),
      }).required).toBe(false);
    }
    expect(install.surfaces.rpc).toBe(false);
    expect(install.surfaces.api).toBe(true);
    expect(SignedRootActionIdSchema.safeParse(install.id).success).toBe(true);
    expect(PublicActionIdSchema.safeParse(install.id).success).toBe(true);
    expect(install.surfaces.plugin).toBe(true);
    expect(install.requiredAuthority).toBe('account_automation');

    for (const actionId of [
      'plugins.permissions.grants.request',
      'plugins.permissions.grants.grant',
      'plugins.permissions.grants.revoke',
      'plugins.permissions.grants.dismissRequest',
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.agent).toBe(actionId !== 'plugins.permissions.grants.request');
      expect(spec.surfaces.mcp).toBe(actionId !== 'plugins.permissions.grants.request');
    }
  });

  it('surfaces plugin inspection, scaffold, install and uninstall to UI', () => {
    expect(getActionSpec('plugins.list').surfaces.ui).toBe(true);
    expect(getActionSpec('plugins.reload').surfaces.ui).toBe(true);
    expect(getActionSpec('plugins.scaffold').surfaces.ui).toBe(true);
    expect(getActionSpec('plugins.install').surfaces).toMatchObject({ ui: true, agent: true, mcp: true });
    expect(getActionSpec('plugins.uninstall').surfaces.ui).toBe(true);
  });

  it('requires a plugin id for plugin uninstall', () => {
    const schema = getActionSpec('plugins.uninstall').inputSchema;

    expect(schema.safeParse({ pluginId: 'acme.dev-loop' }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
  });

  it('supports broad final action surfaces and rejects implementation-specific surface keys', () => {
    const parsed = ActionSurfaceSchema.parse({
      ui: false,
      voice: false,
      mcp: false,
      cli: false,
      agent: true,
      rpc: false,
      api: true,
      plugin: true,
    });

    expect(parsed.agent).toBe(true);
    expect(parsed.api).toBe(true);
    expect(parsed.plugin).toBe(true);
    expect(() => ActionSurfaceSchema.parse({
      [`ui_${'button'}`]: true,
      agent: true,
      mcp: false,
      cli: false,
    })).toThrow();
    expect(() => ActionSurfaceSchema.parse({
      ui: false,
      voice: false,
      agent: true,
      mcp: false,
      cli: false,
      rpc: false,
      api: true,
      plugin: false,
      // Retired R7 spelling must stay rejected; no compatibility alias.
      session_agent: true,
    })).toThrow();
    expect(() => ActionSurfaceSchema.parse({
      agent: true,
      mcp: false,
      cli: false,
    })).toThrow();
  });

  it('validates ActionSpec tool exposure metadata only for supported tool surfaces', () => {
    const base = {
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      approval: { result: 'optional', flow: 'deferred' },
      placements: [],
      surfaces: {
        ui: true,
        voice: true,
        agent: true,
        mcp: true,
        cli: true,
        rpc: false,
        api: false,
        plugin: false,
      },
      bindings: { mcpToolName: 'review_start' },
      outputSchema: z.unknown(),
      inputSchema: z.strictObject({}),
    } as const;

    expect(ActionSpecSchema.parse({
      ...base,
      toolExposure: {
        agent: 'discoverable_only',
        mcp: 'direct',
        cli: 'direct',
      },
    }).toolExposure).toEqual({
      agent: 'discoverable_only',
      mcp: 'direct',
      cli: 'direct',
    });

    expect(ActionSpecSchema.safeParse({
      ...base,
      toolExposure: {
        agent: 'hidden',
      },
    }).success).toBe(false);
    expect(ActionSpecSchema.safeParse({
      ...base,
      toolExposure: {
        voice: 'direct',
      },
    }).success).toBe(false);
  });

  it('fails closed when a plugin-visible ActionSpec has no representable output schema', () => {
    const base = {
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      approval: { result: 'optional', flow: 'deferred' },
      placements: [],
      surfaces: {
        ui: false,
        voice: false,
        agent: false,
        mcp: false,
        cli: false,
        rpc: false,
        api: false,
        plugin: true,
      },
      inputSchema: z.strictObject({}),
    } as const;

    expect(ActionSpecSchema.safeParse(base).success).toBe(false);
    expect(ActionSpecSchema.safeParse({ ...base, outputSchema: z.unknown() }).success).toBe(false);
    expect(ActionSpecSchema.safeParse({
      ...base,
      outputSchema: z.strictObject({ ok: z.boolean() }),
    }).success).toBe(true);
  });

  it('requires an explicit host-stamped caller policy for every non-safe Plugin Action', () => {
    const base = {
      id: 'review.start',
      title: 'Start review',
      safety: 'danger',
      approval: { result: 'optional', flow: 'deferred' },
      placements: [],
      surfaces: {
        ui: false,
        voice: false,
        agent: false,
        mcp: false,
        cli: false,
        rpc: false,
        api: false,
        plugin: true,
      },
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ ok: z.boolean() }),
    } as const;

    expect(ActionSpecSchema.safeParse(base).success).toBe(false);
    expect(ActionSpecSchema.safeParse({
      ...base,
      pluginCallerPolicy: { kind: 'caller' },
    }).success).toBe(true);
  });

  it('rejects an ad-hoc exact-plugin grant and admits only the declared reload administration shape', () => {
    const base = {
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      approval: { result: 'none' },
      placements: [],
      surfaces: {
        ui: false,
        voice: false,
        agent: false,
        mcp: false,
        cli: false,
        rpc: false,
        api: false,
        plugin: true,
      },
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ ok: z.boolean() }),
    } as const;

    expect(ActionSpecSchema.safeParse({
      ...base,
      pluginCallerPolicy: { kind: 'caller' },
    }).success).toBe(true);
    expect(ActionSpecSchema.safeParse({
      ...base,
      pluginCallerPolicy: { kind: 'exact_plugin', pluginId: 'happier.channels' },
    }).success).toBe(false);
    // No policy names a plugin identity: the retired reload allowlist shape is refused.
    expect(ActionSpecSchema.safeParse({
      ...base,
      pluginCallerPolicy: {
        kind: 'self_or_inspector_admin',
        targetPluginIdField: 'pluginId',
        administrativeCallers: [{ pluginId: 'happier.inspector', contributionLocalId: 'inspector-app' }],
      },
    }).success).toBe(false);
  });

  it('validates owner-local RPC, API, and plugin surface bindings without serializing a second action row', () => {
    const transform = (value: unknown) => value;
    const parsed = ActionSpecSchema.parse({
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      approval: { result: 'optional', flow: 'deferred' },
      placements: [],
      bindings: { rpcMethod: 'review.start' },
      surfaces: {
        ui: false,
        voice: false,
        agent: false,
        mcp: false,
        cli: false,
        rpc: true,
        api: true,
        plugin: true,
      },
      inputSchema: z.strictObject({ semantic: z.string() }),
      outputSchema: z.strictObject({ result: z.string() }),
      surfaceBindings: {
        rpc: {
          inputSchema: z.strictObject({ carrier: z.string() }),
          decodeInput: transform,
          outputSchema: z.strictObject({ carrierResult: z.string() }),
          encodeOutput: transform,
        },
        plugin: {
          inputSchema: z.strictObject({ callerInput: z.string() }),
          bindInput: transform,
          projectOutput: transform,
        },
        api: {
          inputSchema: z.strictObject({ callerInput: z.string() }),
          bindInput: transform,
        },
      },
    });

    expect(parsed.surfaceBindings?.rpc?.decodeInput).toBe(transform);
    expect(parsed.surfaceBindings?.api?.bindInput).toBe(transform);
    expect(parsed.surfaceBindings?.plugin?.projectOutput).toBe(transform);
  });

  it('projects plugin installation for signed roots and the public API', () => {
    expect(getActionSpec('plugins.install').surfaces.api).toBe(true);
    expect(SIGNED_ROOT_ACTION_IDS).toContain('plugins.install');
    expect(PUBLIC_ACTION_IDS).toContain('plugins.install');
    expect(PublicActionIdSchema.safeParse('plugins.install').success).toBe(true);
    expect(Object.hasOwn(PUBLIC_ACTION_INPUT_SCHEMAS, 'plugins.install')).toBe(true);
    expect(Object.hasOwn(PUBLIC_ACTION_OUTPUT_SCHEMAS, 'plugins.install')).toBe(true);
  });

  // Runtime safety: registry objects must validate against the schema.
  it.each(listActionSpecs())('exposes stable action spec $id', (spec) => {
    expect(ActionSpecSchema.safeParse(spec).error?.issues).toBeUndefined();
  });

  it('keeps the workflow trigger patch editable for updates and reviewed legacy conversions', () => {
    const spec = getActionSpec('workflow.trigger.update');
    expect(ActionSpecSchema.safeParse(spec).error?.issues).toBeUndefined();
    const hints = serializeActionSpec(spec).inputHints;
    expect(ActionInputHintsSchema.safeParse(hints).error?.issues).toBeUndefined();
    for (const input of [{ patch: { enabled: false } }, { confirmLegacyConversion: true, patch: { enabled: false } }]) {
      const editable = hints?.fields.filter((field) => !field.visibleWhen || evaluateInputPredicate(field.visibleWhen, input));
      expect(editable).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'patch', widget: 'json', required: true }),
      ]));
    }
  });

  it('exposes user Account mutations as human-decided requests and keeps live secret inputs on their host', () => {
    for (const actionId of ['account.sessions.signOutEverywhere', 'account.apiTokens.create', 'account.apiTokens.update',
      'account.apiTokens.revoke', 'account.apiTokens.revokeAll'] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.requiredAuthority, actionId).toBe('present_user');
      expect(spec.surfaces.agent, actionId).toBe(actionId !== 'account.apiTokens.create');
      expect(spec.surfaces.mcp, actionId).toBe(actionId !== 'account.apiTokens.create');
      expect(spec.surfaces.plugin, actionId).toBe(true);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
    }
    for (const actionId of ['account.password.enroll', 'account.password.change', 'account.password.remove'] as const) {
      expect(getActionSpec(actionId).approvalInputCustody, actionId).toBe('live_only');
      expect(getActionSpec(actionId).surfaces, actionId).toMatchObject({ agent: false, mcp: false });
    }
  });

  it('publishes valid direct tools for Account security request and read parity', () => {
    for (const [actionId, toolName] of [
      ['account.apiTokens.create', 'account_api_tokens_create'],
      ['account.apiTokens.update', 'account_api_tokens_update'],
      ['account.apiTokens.revoke', 'account_api_tokens_revoke'],
      ['account.apiTokens.revokeAll', 'account_api_tokens_revoke_all'],
      ['account.apiTokens.list', 'account_api_tokens_list'],
      ['account.security.get', 'account_security_get'],
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.bindings?.mcpToolName, actionId).toBe(toolName);
      expect(spec.surfaces.agent, actionId).toBe(actionId !== 'account.apiTokens.create');
      expect(spec.surfaces.mcp, actionId).toBe(actionId !== 'account.apiTokens.create');
      expect(ActionSpecSchema.safeParse(spec).success, actionId).toBe(true);
    }
  });

  it('does not use plugin identity as a denial of user Session controls', () => {
    for (const actionId of ['session.permission.respond', 'session.approval_reviewer.set',
      'session.attention.set', 'session.permission_mode.set'] as const) {
      expect(getActionSpec(actionId).surfaces.plugin, actionId).toBe(true);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
    }
  });

  it('keeps concrete browser result contracts when public plugin exposure reaches runtime Actions', () => {
    const clear = getActionSpec('browser.diagnostics.clear').outputSchema;
    const pause = getActionSpec('browser.diagnostics.pause').outputSchema;
    const resume = getActionSpec('browser.diagnostics.resume').outputSchema;
    const recordingStatus = getActionSpec('browser.recording.status').outputSchema;
    const attachRecording = getActionSpec('browser.recording.attachToComposer').outputSchema;
    const cancelActiveInput = getActionSpec('browser.automation.cancelActive').inputSchema;
    const cancelActiveOutput = getActionSpec('browser.automation.cancelActive').outputSchema;

    expect(clear?.safeParse({ ok: true }).success).toBe(true);
    expect(clear?.safeParse({ ok: true, unexpected: true }).success).toBe(false);
    expect(pause?.safeParse({ ok: true, status: 'paused', viewId: 'view-1' }).success).toBe(true);
    expect(resume?.safeParse({ ok: true, status: 'resumed', viewId: 'view-1' }).success).toBe(true);
    expect(pause?.safeParse({ ok: true, status: 'resumed', viewId: 'view-1' }).success).toBe(false);
    expect(recordingStatus?.safeParse(null).success).toBe(true);
    expect(recordingStatus?.safeParse({}).success).toBe(false);
    expect(attachRecording?.safeParse({ ok: true, attachmentId: 'attachment-1' }).success).toBe(true);
    expect(attachRecording?.safeParse({ ok: true }).success).toBe(false);
    expect(cancelActiveInput?.safeParse({
      browserSessionId: 'browser-session-1',
      viewId: 'view-1',
    }).success).toBe(true);
    expect(cancelActiveInput?.safeParse({
      browserSessionId: 'browser-session-1',
      viewId: 'view-1',
      requesterRef: { kind: 'spoofed' },
    }).success).toBe(false);
    expect(getActionSpec('browser.automation.cancelActive').requiredAuthority).toBe('account_automation');
    expect(cancelActiveOutput?.safeParse({
      v: 1,
      outcome: 'canceled',
      canceledCount: 1,
    }).success).toBe(true);
    expect(cancelActiveOutput?.safeParse({
      v: 1,
      outcome: 'owner_mismatch',
      canceledCount: 1,
    }).success).toBe(false);
  });

  it('binds every browser automation Action id to its one permitted actionKind', () => {
    const actionKinds = {
      'browser.automation.status': 'getStatus',
      'browser.automation.snapshot': 'snapshot',
      'browser.automation.semanticSnapshot': 'semanticSnapshot',
      'browser.automation.queryElements': 'queryElements',
      'browser.automation.waitFor': 'waitFor',
  'browser.automation.check': 'check',
      'browser.automation.timeline.get': 'getActionTimeline',
      'browser.automation.navigate': 'navigate',
      'browser.automation.reload': 'reload',
      'browser.automation.goBack': 'goBack',
      'browser.automation.goForward': 'goForward',
      'browser.automation.click': 'click',
      'browser.automation.tap': 'tap',
      'browser.automation.type': 'type',
      'browser.automation.press': 'press',
      'browser.automation.scroll': 'scroll',
      'browser.automation.hover': 'hover',
      'browser.automation.focus': 'focus',
      'browser.automation.select': 'select',
      'browser.automation.setValue': 'setValue',
      'browser.automation.upload': 'upload',
      'browser.automation.drag': 'drag',
    } as const;

    for (const [actionId, actionKind] of Object.entries(actionKinds)) {
      const inputSchema = getActionSpec(actionId as ActionId).inputSchema;
      const mismatchedActionKind = actionKind === 'snapshot' ? 'click' : 'snapshot';
      const request = {
        v: 1,
        automationRequestId: 'automation-request-1',
        browserSessionId: 'browser-session-1',
        viewId: 'view-1',
        navigationGeneration: 1,
        requestedBy: 'agent',
        requesterRef: { kind: 'session', id: 'session-1' },
        timeoutMs: 1_000,
        ...(actionKind === 'check' ? { payload: { expect: { kind: 'url', match: 'equals', value: 'https://example.test/' } } } : {}),
      };

      expect(inputSchema.safeParse({ ...request, actionKind }).success).toBe(true);
      expect(inputSchema.safeParse({ ...request, actionKind: mismatchedActionKind }).success).toBe(false);
    }
  });

  it('matches runtime surface availability to the actual backing census', () => {
    expect(resolveRuntimeActionSurfaces('localServices.inventory.list').agent).toBe(true);
    expect(resolveRuntimeActionSurfaces('localServices.inventory.refresh').agent).toBe(true);
    expect(resolveRuntimeActionSurfaces('devices.simulator.input.orientation').agent).toBe(false);
  });

  it('projects strict Agent inventory rows for SDK Agent selection', () => {
    const schema = getActionSpec('agents.backends.list').outputSchema;
    const catalogAgent = {
      targetKey: 'backend:codex',
      label: 'Codex',
      enabled: true,
      agentId: 'codex',
      identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
    };

    expect(schema.safeParse({ items: [catalogAgent] }).success).toBe(true);
    expect(schema.safeParse({ items: [catalogAgent], unexpected: true }).success).toBe(false);
    expect(schema.safeParse({
      items: [{ ...catalogAgent, unexpected: true }],
    }).success).toBe(false);
    expect(schema.safeParse({
      items: [{
        targetKey: 'backend:review-bot',
        label: 'Review Bot',
        enabled: true,
        backendId: 'review-bot',
      }],
    }).success).toBe(true);
  });

  it('does not leak untyped runtime result carriers onto public Action surfaces', () => {
    const recordingList = getActionSpec('browser.recording.listForView').outputSchema;
    const launcherSnapshot = getActionSpec('localServices.launcher.snapshot').outputSchema;
    const previewStatus = getActionSpec('localServices.preview.status').outputSchema;
    const publicPreviewStatus = getActionSpec('localServices.publicPreview.status').outputSchema;
    const peerSnapshot = getActionSpec('peerMediation.observability.snapshot').outputSchema;

    for (const schema of [
      recordingList,
      launcherSnapshot,
      previewStatus,
      publicPreviewStatus,
      peerSnapshot,
    ]) {
      expect(schema?.safeParse({ opaqueRuntimeResult: true }).success).toBe(false);
    }
  });

  it('keeps interactive billing checkout available and excludes API-token checkout', () => {
    expect(getActionSpec('billing.checkout.open').surfaces).toMatchObject({
      ui: true, agent: true, mcp: true, cli: true, api: false,
    });
    expect(PublicActionIdSchema.safeParse('billing.checkout.open').success).toBe(false);
  });

  it('classifies every current ActionSpec explicitly for API and plugin invocation', () => {
    expect(SignedRootActionIdSchema.safeParse('account.apiTokens.list').success).toBe(true);
    for (const spec of listActionSpecs()) {
      expect(Object.prototype.hasOwnProperty.call(spec.surfaces, 'api')).toBe(true);
      expect(typeof spec.surfaces.api).toBe('boolean');
      expect(Object.prototype.hasOwnProperty.call(spec.surfaces, 'plugin')).toBe(true);
      expect(typeof spec.surfaces.plugin).toBe('boolean');
      expect(spec.surfaces.plugin, spec.id).toBe(
        (!isRuntimeActionIdV1(spec.id) || isRuntimeActionExecutorReal(spec.id))
          && !isPluginSurfaceExcludedActionId(spec.id),
      );
      expect(PublicActionIdSchema.safeParse(spec.id).success, spec.id).toBe(spec.surfaces.api);
      expect(PluginInvocableActionIdSchema.safeParse(spec.id).success, spec.id).toBe(spec.surfaces.plugin);
      expect(Object.hasOwn(PUBLIC_ACTION_INPUT_SCHEMAS, spec.id), spec.id).toBe(spec.surfaces.api);
      expect(Object.hasOwn(PUBLIC_ACTION_OUTPUT_SCHEMAS, spec.id), spec.id).toBe(spec.surfaces.api);
      expect(Object.hasOwn(PLUGIN_ACTION_INPUT_SCHEMAS, spec.id), spec.id).toBe(spec.surfaces.plugin);
      expect(Object.hasOwn(PLUGIN_ACTION_OUTPUT_SCHEMAS, spec.id), spec.id).toBe(spec.surfaces.plugin);

      expect(SignedRootActionIdSchema.safeParse(spec.id).success, spec.id).toBe(
        !isInternalActionId(spec.id)
          && !isHumanSecretApiExcludedActionId(spec.id)
          && !isAppInvocationOnlyActionId(spec.id)
          // Interactive sign-in on this device; it declares no result to return.
          && spec.id !== SUPPORTER_GITHUB_LINK_ACTION_ID_V1,
      );
    }

    expect(SIGNED_ROOT_ACTION_IDS).toContain('approval.request.decide');
    expect(SIGNED_ROOT_ACTION_IDS).toContain('plugins.install');
    expect(SIGNED_ROOT_ACTION_IDS).toContain('automation.conversation.targets.list');
    expect(PUBLIC_ACTION_IDS).not.toContain('automation.conversation.targets.list');
    expect(PUBLIC_ACTION_IDS).toContain('approval.request.decide');
    expect(PUBLIC_ACTION_IDS).toContain('plugins.install');

    // Listed in the API, and refused there for a token: admission requires the person.
    for (const [actionId, requiredAuthority, api] of [
      ['account.apiTokens.create', 'present_user', true],
      ['account.apiTokens.list', 'account_automation', false],
      ['account.apiTokens.update', 'present_user', true],
      ['account.apiTokens.revoke', 'present_user', true],
      ['account.apiTokens.revokeAll', 'present_user', true],
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.api, actionId).toBe(api);
      expect(spec.surfaces.plugin).toBe(true);
      expect(spec.requiredAuthority).toBe(requiredAuthority);
    }

    const invokeContributedAction = getActionSpec('action.invoke');
    expect(invokeContributedAction.surfaces.api).toBe(true);
    expect(invokeContributedAction.surfaces.plugin).toBe(true);
    expect(invokeContributedAction.requiredAuthority).toBe('account_automation');

    expect(getActionSpec('memory.search').surfaces.plugin).toBe(true);
    expect(getActionSpec('memory.get_window').surfaces.plugin).toBe(true);
    expect(getActionSpec('memory.ensure_up_to_date').surfaces.plugin).toBe(true);
    expect(getActionSpec('session.permission_mode.set').surfaces.plugin).toBe(true);
    expect(PluginInvocableActionIdSchema.safeParse('session.permission_mode.set').success).toBe(true);
    expect(getActionSpec('skills.found.list').surfaces.plugin).toBe(true);
    expect(getActionSpec('sessions.external.materialize.start').surfaces.plugin).toBe(true);
    // CONTRACTS.md C1: the six-method `SessionsService.external` contextual
    // service is the author capability. Candidate discovery, linking,
    // transcript page/read-after and raw durable takeover Start stay off the
    // plugin projection: the Action executor serves them only for a host
    // caller, so publishing them would compile for authors and then fail.
    // Dynamic follow lifetime is exposed only through followTranscript; the
    // low-level ephemeral lease Actions remain host/RPC compatibility routes.
    expect(
      listActionSpecs()
        .filter((spec) => spec.id.startsWith('sessions.external.') && spec.surfaces.plugin !== true)
        .map((spec) => spec.id)
        .sort(),
    ).toEqual([
      'sessions.external.candidate.delete',
      'sessions.external.candidates.list',
      'sessions.external.follow',
      'sessions.external.link.ensure',
      'sessions.external.takeover',
      'sessions.external.takeover.start',
      'sessions.external.transcript.page',
      'sessions.external.transcript.readAfter',
      'sessions.external.unfollow',
    ]);
    for (const actionId of [
      'sessions.external.follow',
      'sessions.external.unfollow',
    ] as const) {
      expect(getActionSpec(actionId).surfaces.plugin, actionId).toBe(false);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success, actionId).toBe(false);
      expect(Object.hasOwn(PLUGIN_ACTION_INPUT_SCHEMAS, actionId), actionId).toBe(false);
      expect(Object.hasOwn(PLUGIN_ACTION_OUTPUT_SCHEMAS, actionId), actionId).toBe(false);
    }
    const durableBackgroundFollowActionId = 'sessions.external.backgroundFollow.set';
    expect(getActionSpec(durableBackgroundFollowActionId).surfaces.plugin).toBe(true);
    expect(PluginInvocableActionIdSchema.safeParse(durableBackgroundFollowActionId).success).toBe(true);
    expect(Object.hasOwn(PLUGIN_ACTION_INPUT_SCHEMAS, durableBackgroundFollowActionId)).toBe(true);
    expect(Object.hasOwn(PLUGIN_ACTION_OUTPUT_SCHEMAS, durableBackgroundFollowActionId)).toBe(true);
    // Excluding them from the plugin projection never removes the host route
    // the current RPC/API clients already use.
    for (const spec of listActionSpecs()) {
      if (!spec.id.startsWith('sessions.external.') || spec.surfaces.plugin === true) continue;
      expect(spec.surfaces.rpc, spec.id).toBe(true);
      expect(spec.surfaces.api, spec.id).toBe(spec.id !== 'sessions.external.takeover');
    }
    expect(getActionSpec('voice_agent.start').surfaces.plugin).toBe(true);
    for (const spec of listActionSpecs()) {
      if (spec.id.startsWith('approval.request.')) {
        expect(spec.surfaces.plugin, spec.id).toBe(true);
      }
    }
    expect(getActionSpec('session.permission.respond').surfaces.plugin).toBe(true);
    expect(getActionSpec('session.user_action.answer').surfaces.plugin).toBe(true);
  });

  it('keeps Agent hook mutations off PAT while preserving signed and plugin access', () => {
    for (const { id, sideEffectClass } of PLUGIN_SESSION_HOOK_MANAGEMENT_ACTION_SPECS_V1) {
      expect(PublicActionIdSchema.safeParse(id).success, id).toBe(sideEffectClass === 'read');
      expect(SignedRootActionIdSchema.safeParse(id).success, id).toBe(true);
      expect(PluginInvocableActionIdSchema.safeParse(id).success, id).toBe(true);
    }
  });

  it('exposes ORC-19 profile publication and Settle to agents with canonical approval metadata', () => {
    for (const [actionId, approval] of [
      ['launch_profiles.publish', { result: 'required' }],
      ['session.attention.set', { result: 'none' }],
      ['session.read_state.set', { result: 'none' }],
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.agent, actionId).toBe(true);
      expect(spec.requiredAuthority, actionId).toBe('account_automation');
      expect(listActionSpecsForSurface('agent').map((row) => row.id)).toContain(actionId);
      expect(spec.approval, actionId).toEqual(approval);
      expect(serializeActionSpec(spec).approval, actionId).toEqual(approval);
    }
  });

  it('publishes private Discussion read-position writes as present-user Actions', () => {
    const spec = getActionSpec('discussion.read_state.set');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces.cli).toBe(true);
    expect(spec.requiredAuthority).toBe('present_user');
    expect(spec.surfaces.api).toBe(true);
    expect(PUBLIC_ACTION_IDS).toContain('discussion.read_state.set');
    expect(PublicActionIdSchema.safeParse('discussion.read_state.set').success).toBe(true);
    expect(SignedRootActionIdSchema.safeParse('discussion.read_state.set').success).toBe(true);
  });

  it('gives remote permission mediation an Account-automation minimum so a host-stamped plugin caller can reach it', () => {
    // PERM-03/PERM-10: the mediator arm is plugin-only provenance, so a
    // present-user requirement here would make the whole vertical unreachable.
    for (const actionId of [
      'session.permission.remote.pending.list',
      'session.permission.remote.respond',
      'session.user_action.remote.answer',
      'session.permission.remote.grants.list',
      'session.permission.remote.grants.revoke',
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.requiredAuthority, actionId).toBe('account_automation');
      expect(spec.surfaces.plugin, actionId).toBe(true);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
    }

    // The mediator-private reads/writes stay off the PAT surface; the
    // owner-visible grant ledger operations remain ordinary Account API.
    expect(getActionSpec('session.permission.remote.pending.list').surfaces.api).toBe(false);
    expect(getActionSpec('session.permission.remote.respond').surfaces.api).toBe(false);
    expect(getActionSpec('session.user_action.remote.answer').surfaces.api).toBe(false);
    expect(getActionSpec('session.permission.remote.grants.list').surfaces.api).toBe(true);
    expect(getActionSpec('session.permission.remote.grants.revoke').surfaces.api).toBe(true);
  });

  it('publishes permission answers to trusted plugins while retaining opt-in token decision admission', () => {
    const permission = getActionSpec('session.permission.respond');
    const userAction = getActionSpec('session.user_action.answer');
    expect(permission.requiredAuthority).toBe('account_automation');
    expect(userAction.requiredAuthority).toBe('present_user');
    const userActionInput = userAction.surfaceBindings?.plugin?.inputSchema;

    expect(permission.surfaceBindings?.plugin).toBeUndefined();
    expect(permission.surfaces).toMatchObject({
      ui: true,
      cli: true,
      rpc: true,
      agent: true,
      mcp: true,
      voice: true,
      api: true,
      plugin: true,
    });
    expect(SignedRootActionIdSchema.safeParse('session.permission.respond').success).toBe(true);
    expect(SIGNED_ROOT_ACTION_IDS).toContain('session.permission.respond');
    expect(PublicActionIdSchema.safeParse('session.permission.respond').success).toBe(true);
    expect(PUBLIC_ACTION_IDS).toContain('session.permission.respond');
    expect(PluginInvocableActionIdSchema.safeParse('session.permission.respond').success).toBe(true);
    expect(PLUGIN_INVOCABLE_ACTION_IDS).toContain('session.permission.respond');
    expect(PLUGIN_ACTION_INPUT_SCHEMAS).toHaveProperty('session.permission.respond');

    expect(userActionInput?.parse({
      requestId: 'question-1',
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    })).toEqual({
      requestId: 'question-1',
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    });
    expect(userActionInput?.safeParse({
      requestId: 'question-1',
      decision: 'approve',
      updatedPermissions: {},
    }).success).toBe(false);
    expect(permission.outputSchema.parse({ ok: true })).toEqual({ ok: true });
    expect(permission.outputSchema.safeParse({ ok: true, sessionId: 'private' }).success).toBe(false);
    expect(userAction.outputSchema.parse({ ok: true })).toEqual({ ok: true });
  });

  it('preserves a plugin worker question target and defaults only an omitted Session operand', async () => {
    const spec = getActionSpec('session.user_action.answer');
    const binding = spec.surfaceBindings?.plugin;
    const context = { actionId: spec.id, surface: 'plugin' as const,
      caller: { kind: 'plugin' as const, pluginId: 'example' }, defaultSessionId: 'manager' };
    const response = { requestId: 'worker-question', disposition: 'pass_up' };
    for (const sessionId of ['worker', { selector: 'manager', of: 'worker' }]) {
      const input = binding?.inputSchema.parse({ ...response, sessionId });
      expect(await binding?.bindInput?.(input, context)).toEqual({ ...response, sessionId });
    }
    expect(await binding?.bindInput?.(binding.inputSchema.parse(response), context))
      .toEqual({ ...response, sessionId: 'manager' });
    expect(binding?.inputSchema.safeParse({ ...response, sessionId: { selector: 'manager', accountId: 'foreign' } }).success).toBe(false);
    expect(binding?.inputSchema.safeParse({ ...response, readSessionActionRpcOrigin: {} }).success).toBe(false);
  });

  it('exposes the remote permission mediation Actions only through their canonical caller surfaces', () => {
    const pending = getActionSpec('session.permission.remote.pending.list' as any);
    const respond = getActionSpec('session.permission.remote.respond' as any);
    const grantsList = getActionSpec('session.permission.remote.grants.list' as any);
    const grantsRevoke = getActionSpec('session.permission.remote.grants.revoke' as any);

    expect(pending.surfaces).toMatchObject({
      plugin: true,
      ui: false,
      cli: false,
      rpc: true,
      agent: false,
      mcp: false,
      voice: false,
    });
    expect(respond.surfaces).toMatchObject({
      plugin: true,
      ui: false,
      cli: false,
      rpc: true,
      agent: false,
      mcp: false,
      voice: false,
    });
    expect(grantsList.surfaces).toMatchObject({ plugin: true, ui: true, cli: true, rpc: true, agent: true, mcp: true, voice: false });
    expect(grantsRevoke.surfaces).toMatchObject({ plugin: true, ui: true, cli: true, rpc: true, agent: true, mcp: true, voice: false });

    expect(respond.inputSchema.safeParse({
      sessionId: 'session-1',
      requestId: 'request-1',
      sourceRef: 'binding-1',
      sourceRevisionOrEpoch: 'rev-1',
      idempotencyKey: 'retry-1',
      actor: { namespace: 'discord', principalId: 'user-1' },
      decision: 'allow',
      scope: 'request',
      mediatorPluginId: 'forged',
    }).success).toBe(false);
  });

  it('generates runtime plugin ids and schema maps from the canonical registry rows', () => {
    const expected = listActionSpecsForSurface('plugin').map((spec) => spec.id).sort();
    expect([...PLUGIN_INVOCABLE_ACTION_IDS].sort()).toEqual(expected);
    expect(Object.keys(PLUGIN_ACTION_INPUT_SCHEMAS).sort()).toEqual(expected);
    expect(Object.keys(PLUGIN_ACTION_OUTPUT_SCHEMAS).sort()).toEqual(expected);
    for (const actionId of PLUGIN_INVOCABLE_ACTION_IDS) {
      const spec = getActionSpec(actionId);
      expect(PLUGIN_ACTION_INPUT_SCHEMAS[actionId]).toBe(
        spec.surfaceBindings?.plugin?.inputSchema ?? spec.inputSchema,
      );
      const pluginOutputSchema = Reflect.get(
        spec.surfaceBindings?.plugin ?? {},
        'outputSchema',
      );
      expect(PLUGIN_ACTION_OUTPUT_SCHEMAS[actionId]).toBe(
        pluginOutputSchema ?? spec.outputSchema,
      );
    }

    const runStartInput = {
      intent: 'voice_agent',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      connectedServices: 'openai-codex:native',
    };
    expect(PLUGIN_ACTION_INPUT_SCHEMAS['execution.run.start'].safeParse(runStartInput).success).toBe(true);
    expect(PLUGIN_ACTION_INPUT_SCHEMAS['execution.run.start'].safeParse({
      ...runStartInput,
      intent: undefined,
    }).success).toBe(false);

    const installSchema = PLUGIN_ACTION_INPUT_SCHEMAS['plugins.sessionHooks.install'];
    expect(installSchema.safeParse({
      agent: { localId: 'codex' },
      expectedPreviewId: `hook-install-preview:v1:${'a'.repeat(64)}`,
    }).success).toBe(true);
    expect(installSchema.safeParse({
      machineId: 'caller-controlled-machine',
      agent: { localId: 'codex' },
      expectedPreviewId: `hook-install-preview:v1:${'a'.repeat(64)}`,
    }).success).toBe(false);
    expect(installSchema.safeParse({
      agent: { pluginId: 'spoofed-plugin', localId: 'codex' },
      expectedPreviewId: `hook-install-preview:v1:${'a'.repeat(64)}`,
    }).success).toBe(false);
    expect(PLUGIN_ACTION_INPUT_SCHEMAS['execution.run.start'].safeParse({
      ...runStartInput,
      profileId: 'profile-1',
    }).success).toBe(false);
    expect(PLUGIN_ACTION_INPUT_SCHEMAS['session.usageLimit.checkNow'].parse({
      sessionId: 'session-1',
      provider: 'codex',
    })).toMatchObject({ sessionId: 'session-1', agentId: 'codex' });
    expect(PluginInvocableActionIdSchema.safeParse('sessions.subagents.list').success).toBe(true);
    expect(PluginInvocableActionIdSchema.safeParse('voice_agent.start').success).toBe(true);
  });

  it('exposes bounded subagent reads and keeps the legacy snapshot and lifecycle mutations RPC-only', () => {
    const readActionIds = [
      'sessions.subagents.list',
      'sessions.subagents.get',
    ] as const;
    const internalActionIds = [
      'sessions.subagents.watch',
      'sessions.subagents.upsert',
      'sessions.subagents.updateStatus',
      'sessions.subagents.complete',
    ] as const;
    for (const actionId of readActionIds) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.surfaces.api).toBe(true);
      expect(spec.surfaces.plugin).toBe(true);
      expect(PublicActionIdSchema.safeParse(actionId).success).toBe(true);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success).toBe(true);
      expect(Object.hasOwn(PUBLIC_ACTION_INPUT_SCHEMAS, actionId)).toBe(true);
      expect(Object.hasOwn(PUBLIC_ACTION_OUTPUT_SCHEMAS, actionId)).toBe(true);
      expect(Object.hasOwn(PLUGIN_ACTION_INPUT_SCHEMAS, actionId)).toBe(true);
      expect(Object.hasOwn(PLUGIN_ACTION_OUTPUT_SCHEMAS, actionId)).toBe(true);
      expect(isPluginSurfaceExcludedActionId(actionId)).toBe(false);
      expect(isInternalActionId(actionId)).toBe(false);
    }
    for (const actionId of internalActionIds) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.surfaces.api).toBe(false);
      expect(spec.surfaces.plugin).toBe(false);
      expect(PublicActionIdSchema.safeParse(actionId).success).toBe(false);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success).toBe(false);
      expect(Object.hasOwn(PUBLIC_ACTION_INPUT_SCHEMAS, actionId)).toBe(false);
      expect(Object.hasOwn(PUBLIC_ACTION_OUTPUT_SCHEMAS, actionId)).toBe(false);
      expect(Object.hasOwn(PLUGIN_ACTION_INPUT_SCHEMAS, actionId)).toBe(false);
      expect(Object.hasOwn(PLUGIN_ACTION_OUTPUT_SCHEMAS, actionId)).toBe(false);
      expect(isPluginSurfaceExcludedActionId(actionId)).toBe(true);
      expect(isInternalActionId(actionId)).toBe(true);
    }

    for (const actionId of ['subagents.plan.start', 'subagents.delegate.start', 'voice_agent.start'] as const) {
      expect(getActionSpec(actionId).surfaces).toEqual(expect.objectContaining({
        api: true,
        plugin: true,
      }));
    }

    const contextualExternalActionId = 'sessions.external.candidates.list';
    expect(getActionSpec(contextualExternalActionId).surfaces.plugin).toBe(false);
    expect(isPluginSurfaceExcludedActionId(contextualExternalActionId)).toBe(true);
  });

  it('keeps SDK-required discovery, run, path, and transcript Actions public in the canonical projection', () => {
    const sdkRequiredActionIds = [
      'action.spec.search',
      'action.spec.get',
      'action.options.resolve',
      'execution.run.wait',
      'paths.list_recent',
      'session.status.get',
      'session.transcript.get',
      'session.log.tail',
      'transcript.page',
      'transcript.readAfter',
      'transcript.follow',
      'transcript.unfollow',
      'transcript.search',
    ] as const;

    for (const actionId of sdkRequiredActionIds) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.api, actionId).toBe(true);
      expect(spec.surfaces.plugin, actionId).toBe(true);
      expect(PUBLIC_ACTION_IDS, actionId).toContain(actionId);
      expect(PublicActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
      expect(Object.hasOwn(PUBLIC_ACTION_INPUT_SCHEMAS, actionId), actionId).toBe(true);
      expect(Object.hasOwn(PUBLIC_ACTION_OUTPUT_SCHEMAS, actionId), actionId).toBe(true);
    }
  });

  it('classifies every non-safe Plugin Action under the host-stamped caller policy', () => {
    const nonSafePluginActions = listActionSpecsForSurface('plugin').filter(
      (spec) => spec.safety !== 'safe',
    );

    expect(nonSafePluginActions).not.toHaveLength(0);
    expect(nonSafePluginActions.filter(
      (spec) => spec.pluginCallerPolicy?.kind !== 'caller',
    ).map((spec) => spec.id)).toEqual([]);
  });

  it('separates closed public targeted text from trusted plugin input', () => {
    const input = { sessionId: 's1', message: 'Continue', recipient: { kind: 'execution_run', runId: 'run-1' } };
    expect(getActionSpec('session.message.send').inputHints?.fields).toContainEqual(
      expect.objectContaining({ path: 'recipient', widget: 'json' }),
    );
    expect(getActionSpec('session.message.send').inputHints?.fields).toContainEqual(
      expect.objectContaining({ path: 'reply', widget: 'select', options: expect.arrayContaining([
        expect.objectContaining({ value: 'wait' }),
      ]) }),
    );
    const publicInput = PUBLIC_ACTION_INPUT_SCHEMAS['session.message.send'];
    expect(publicInput.parse(input)).toEqual(input);
    const recovery = { ...input, requestedAction: { v: 2, kind: 'recover_execution_run' } };
    expect(publicInput.parse(recovery)).toEqual(recovery);
    for (const schema of [publicInput, getActionSpec('session.message.send').inputSchema]) {
      expect(schema.safeParse({ ...recovery, recipient: undefined }).success).toBe(false);
      expect(schema.safeParse({ ...recovery, recipient: { kind: 'session' } }).success).toBe(false);
    }
    const structuredInput = { v: 1, mentions: [{ kind: 'happier.session', ref: 'session:s1', token: '@session' }] };
    expect(publicInput.parse({ ...input, message: '@session Continue', structuredInput }))
      .toEqual({ ...input, message: '@session Continue', structuredInput });
    // 27141215f5a admits authored metadata through the canonical Send schema.
    expect(publicInput.parse({ ...input, messageMeta: {} })).toEqual({ ...input, messageMeta: {} });
    for (const extra of [
      { source: { sourceRef: 'private-source' } },
      { attachments: [] },
      { idempotencyKey: 'plugin-owned-identity' },
      { authority: 'present_user' },
    ]) expect(publicInput.safeParse({ ...input, ...extra }).success).toBe(false);
    expect(publicInput.safeParse({ ...input, recipient: { ...input.recipient, label: 'Display only' } }).success).toBe(false);
    expect(getActionSpec('session.message.send').inputSchema.safeParse({ ...input, unknown: true }).success).toBe(false);
    const pluginInput = PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'];
    expect(pluginInput.parse({ ...input, idempotencyKey: 'input-1' })).toEqual({ ...input, idempotencyKey: 'input-1' });
    const launch = { sessionId: 's1', kind: 'sessionSubagentLaunch', launch: { kind: 'agent_team_create', teamId: 'reviewers' }, idempotencyKey: 'launch-1' };
    expect(pluginInput.safeParse(launch).success).toBe(true);
    expect(pluginInput.safeParse({ ...launch, recipient: input.recipient }).success).toBe(false);
    expect(publicInput.safeParse(launch).success).toBe(false);

    const publicOutput = PUBLIC_ACTION_OUTPUT_SCHEMAS['session.message.send'];
    expect(publicOutput.parse({ status: 'accepted', localId: 'caller-local-id' })).toEqual({
      status: 'accepted',
      localId: 'caller-local-id',
    });
    expect(publicOutput.parse({
      status: 'failed',
      localId: 'caller-local-id',
      code: 'session_input_turn_failed',
    })).toEqual({
      status: 'failed',
      localId: 'caller-local-id',
      code: 'session_input_turn_failed',
    });
    expect(publicOutput.parse({
      status: 'cancelled',
      localId: 'caller-local-id',
      code: 'session_input_turn_cancelled',
    })).toEqual({
      status: 'cancelled',
      localId: 'caller-local-id',
      code: 'session_input_turn_cancelled',
    });
    expect(publicOutput.safeParse({
      status: 'accepted',
      localId: 'caller-local-id',
      executorDiagnostic: 'must-not-cross-the-public-boundary',
    }).success).toBe(false);
  });

  it('admits explicit reply modes and refuses the predecessor boolean', () => {
    for (const [schema, input] of [
      [getActionSpec('session.message.send').inputSchema, { sessionId: 's1', message: 'Which revision?' }],
      [PUBLIC_ACTION_INPUT_SCHEMAS['session.message.send'], { sessionId: 's1', message: 'Which revision?' }],
      [PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'], { sessionId: 's1', message: 'Which revision?', idempotencyKey: 'ask-one' }],
    ] as const) {
      for (const reply of ['none', 'wait', 'return']) {
        expect(schema.safeParse({ ...input, reply, timeoutSeconds: 3601 }).success).toBe(true);
        for (const wait of [false, true]) expect(schema.safeParse({ ...input, reply, wait }).success).toBe(false);
      }
      expect(schema.safeParse({ ...input, reply: 'eventually' }).success).toBe(false);
      expect(schema.safeParse({ ...input, reply: 'wait', timeoutSeconds: 0 }).success).toBe(false);
      for (const wait of [false, true]) expect(schema.safeParse({ ...input, wait }).success).toBe(false);
    }
  });

  it('exposes exact committed reply outcomes without admitting a destination or authored turn', () => {
    const id = ActionIdSchema.parse('session.message.reply');
    const input = { sessionId: 's1', requestLocalId: 'original-input', reply: { kind: 'pass' } };
    for (const schema of [getActionSpec(id).inputSchema, PUBLIC_ACTION_INPUT_SCHEMAS[id], PLUGIN_ACTION_INPUT_SCHEMAS[id]]) {
      expect(schema.parse(input)).toEqual(input);
      for (const extra of [{ destinationSessionId: 's2' }, { turnId: 'guessed-turn' }, { message: 'uncommitted answer' }]) {
        expect(schema.safeParse({ ...input, ...extra }).success).toBe(false);
      }
      expect(schema.parse({ ...input, reply: { kind: 'answer', message: 'The checked revision is 42.' } }))
        .toMatchObject({ reply: { kind: 'answer', message: 'The checked revision is 42.' } });
      expect(schema.safeParse({ ...input, reply: { kind: 'answer', message: '   ' } }).success).toBe(false);
      expect(schema.safeParse({ ...input, outcome: { kind: 'answer', publicationRef: {
        kind: 'session', session: { serverId: 'home', sessionId: 's1' }, messageId: 'unrelated' },
      } }).success).toBe(false);
    }
    const messageRef = { kind: 'session', session: { serverId: 'home', sessionId: 's1' }, messageId: 'committed-answer' };
    const replied = { status: 'replied', localId: 'original-input', outcome: { kind: 'answer', text: '42', messageRef } };
    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['session.message.send'].parse(replied)).toEqual(replied);
    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['session.message.send'].safeParse({ ...replied,
      outcome: { kind: 'answer', text: '42', localId: 'not-a-message-ref' } }).success).toBe(false);
  });

  it('exposes one original-input exchange control with a required observed revision', () => {
    const id = ActionIdSchema.parse('session.exchange.control');
    const input = { sessionId: 's1', originInputLocalId: 'original-input', decision: 'continue_more' };
    for (const schema of [PUBLIC_ACTION_INPUT_SCHEMAS[id], PLUGIN_ACTION_INPUT_SCHEMAS[id]]) {
      expect(schema.parse(input)).toEqual(input);
      expect(schema.safeParse({ ...input, observedRevision: 'session-message-row-revision:v1:3' }).success).toBe(false);
      expect(schema.safeParse({ ...input, additionalTurns: 100 }).success).toBe(false);
    }
    expect(getActionSpec(id).inputSchema.parse({ ...input,
      observedRevision: 'session-message-row-revision:v1:3' })).toMatchObject(input);
    expect(getActionSpec(id)).toMatchObject({ safety: 'danger', requiredAuthority: 'account_automation',
      surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true } });
  });

  it('keeps public transcript and wait inputs closed and their outputs exact', () => {
    const selectedMessage = { sessionId: 'session-1', messageId: 'committed-answer', maxCharsPerMessage: null };
    expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.transcript.get'].parse(selectedMessage)).toEqual(selectedMessage);
    expect(getActionSpec('session.transcript.get').inputSchema.parse(selectedMessage)).toEqual(selectedMessage);
    for (const paging of [{ cursor: null }, { direction: 'before' }, { limit: 1 }, { projection: 'externalShareableV1' }]) {
      expect(getActionSpec('session.transcript.get').inputSchema.safeParse({ ...selectedMessage, ...paging }).success).toBe(false);
      expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.transcript.get'].safeParse({ ...selectedMessage, ...paging }).success).toBe(false);
    }
    expect(PLUGIN_ACTION_INPUT_SCHEMAS['session.transcript.get'].safeParse({
      ...selectedMessage, projection: 'externalShareableV1',
    }).success).toBe(false);
    expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.transcript.get'].safeParse({
      sessionId: 'session-1',
      limit: 20,
      includeTools: true,
    }).success).toBe(true);
    expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.transcript.get'].safeParse({
      sessionId: 'session-1',
      projection: 'externalShareableV1',
    }).success).toBe(false);
    expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.transcript.get'].safeParse({
      sessionId: 'session-1',
      unknown: true,
    }).success).toBe(false);

    for (const actionId of ['session.wait.idle', 'execution.run.wait'] as const) {
      const valid = actionId === 'session.wait.idle'
        ? { sessionId: 'session-1', timeoutSeconds: 30 }
        : { sessionId: 'session-1', runId: 'run-1', timeoutSeconds: 30 };
      expect(PUBLIC_ACTION_INPUT_SCHEMAS[actionId].safeParse(valid).success).toBe(true);
      expect(PUBLIC_ACTION_INPUT_SCHEMAS[actionId].safeParse({ ...valid, unknown: true }).success).toBe(false);
    }

    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['session.wait.idle'].safeParse({
      ok: true,
      sessionId: 'session-1',
      idle: true,
      observedAt: 1,
    }).success).toBe(true);
    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['session.wait.idle'].safeParse({
      ok: true,
      sessionId: 'session-1',
      idle: true,
      observedAt: 1,
      unknown: true,
    }).success).toBe(false);
  });

  it('keeps Plugin Session input and transcript access at their canonical closed schemas', () => {
    const pluginMessageInput = PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'];
    expect(pluginMessageInput.safeParse({
      sessionId: 'session-1',
      message: 'Forward this',
      idempotencyKey: 'message-42',
      source: {
        sourceRef: 'channel-7',
        sourceRevisionOrEpoch: 'message-42',
        remoteApprovalMaxScope: 'request',
        requestedPermissionCeiling: 'read-only',
      },
    }).success).toBe(true);
    expect(pluginMessageInput.safeParse({
      sessionId: 'session-1',
      message: 'Forward this',
      idempotencyKey: 'message-42',
      permissionModeOverride: 'yolo',
    }).success).toBe(false);

    const pluginTranscriptInput = PLUGIN_ACTION_INPUT_SCHEMAS['session.transcript.get'];
    expect(pluginTranscriptInput.safeParse({
      sessionId: 'session-1',
      projection: 'externalShareableV1',
      cursor: '7',
      limit: 20,
    }).success).toBe(true);
    expect(pluginTranscriptInput.safeParse({
      sessionId: 'session-1',
      includeRaw: true,
    }).success).toBe(false);

    const pluginTranscriptOutput = PLUGIN_ACTION_OUTPUT_SCHEMAS['session.transcript.get'];
    expect(pluginTranscriptOutput.safeParse({
      ok: true,
      sessionId: 'session-1',
      items: [],
      nextCursor: null,
      hasMore: false,
      diagnostics: {
        rawRowsScanned: 0,
        pagesFetched: 0,
        scanLimitReached: false,
        payloadTruncations: 0,
      },
    }).success).toBe(false);

    for (const actionId of [
      'session.history.get',
      'session.events.get',
      'session.messages.recent.get',
    ]) {
      expect(getActionSpec(actionId as ActionId).surfaces.plugin).toBe(true);
      expect(PluginInvocableActionIdSchema.safeParse(actionId).success).toBe(true);
    }
    expect(getActionSpec('session.permission_mode.set').surfaces.plugin).toBe(true);
    expect(PluginInvocableActionIdSchema.safeParse('session.permission_mode.set').success).toBe(true);
  });

  it('keeps plugin External Session action inputs and results public-safe and strict', async () => {
    const status = getActionSpec('sessions.external.status.get');
    expect(status.inputSchema.parse({ sessionId: 'session-1' })).toEqual({
      sessionId: 'session-1',
    });
    expect(status.inputSchema.safeParse({
      sessionId: 'session-1',
      machineId: 'private-machine',
    }).success).toBe(false);
    expect(status.outputSchema?.safeParse({
      ok: true,
      machineOnline: true,
      runnerActive: false,
      activity: 'idle',
      canTakeOverDirect: false,
      canTakeOverPersist: true,
      canForceStop: false,
      trustedPid: 42,
    }).success).toBe(false);

    expect(getActionSpec('sessions.external.follow').inputSchema.parse({
      sessionId: 'session-1',
      ttlMs: 1_000,
    })).toEqual({ sessionId: 'session-1', ttlMs: 1_000 });
    expect(getActionSpec('sessions.external.follow').inputSchema.parse({
      sessionId: 'session-1',
      acceptedTailCursor: ' happier_external_cursor_v1:Y3Vyc29y ',
    })).toEqual({
      sessionId: 'session-1',
      acceptedTailCursor: 'happier_external_cursor_v1:Y3Vyc29y',
    });
    expect(getActionSpec('sessions.external.unfollow').inputSchema.safeParse({
      sessionId: 'session-1',
      leaseId: 'lease-1',
      source: { kind: 'private' },
    }).success).toBe(false);
    expect(getActionSpec('sessions.external.backgroundFollow.set').inputSchema.parse({
      sessionId: 'session-1',
      enabled: true,
    })).toEqual({ sessionId: 'session-1', enabled: true });

    for (const { actionId, acceptsRetryable } of [
      { actionId: 'sessions.external.status.get', acceptsRetryable: false },
      { actionId: 'sessions.external.backgroundFollow.set', acceptsRetryable: true },
    ] as const) {
      const spec = getActionSpec(actionId);
      const projectedFailure = await spec.surfaceBindings?.plugin?.projectOutput?.({
        ok: false,
        errorCode: 'agent_unavailable',
        error: 'agent_unavailable',
        retryable: true,
        providerMessage: 'private provider detail',
      }, {
        actionId,
        surface: 'plugin',
        caller: { kind: 'plugin', pluginId: 'fixture' },
      });

      expect(projectedFailure, actionId).toEqual({
        ok: false,
        errorCode: 'agent_unavailable',
        error: 'agent_unavailable',
        ...(acceptsRetryable ? { retryable: true } : {}),
      });
      expect(await spec.surfaceBindings?.plugin?.projectOutput?.({
        ok: false,
        errorCode: 'invalid_request',
        error: 'invalid_request',
      }, {
        actionId,
        surface: 'plugin',
        caller: { kind: 'plugin', pluginId: 'fixture' },
      }), actionId).toEqual({
        ok: false,
        errorCode: 'invalid_request',
        error: 'invalid_request',
      });
      expect(spec.outputSchema?.safeParse({
        ok: false,
        errorCode: 'agent_unavailable',
        error: 'agent_unavailable',
      }).success, actionId).toBe(true);
      expect(spec.outputSchema?.safeParse({
        ok: false,
        errorCode: 'agent_unavailable',
        error: 'agent_unavailable',
        retryable: true,
      }).success, actionId).toBe(acceptsRetryable);
      const extended = { ok: false, errorCode: 'agent_unavailable', error: 'agent_unavailable', providerMessage: 'private provider detail' };
      if (acceptsRetryable) {
        expect(spec.outputSchema?.parse(extended), actionId).toEqual({ ok: false, errorCode: 'agent_unavailable', error: 'agent_unavailable' });
      } else {
        expect(spec.outputSchema?.safeParse(extended).success, actionId).toBe(false);
      }
    }

    // Low-level ephemeral lease Actions retain their domain/RPC schemas but
    // publish no plugin projection; followTranscript owns author lifetime.
    const follow = getActionSpec('sessions.external.follow');
    expect(follow.surfaceBindings?.plugin).toBeUndefined();
    expect(getActionSpec('sessions.external.unfollow').surfaceBindings?.plugin).toBeUndefined();
    expect(follow.outputSchema?.safeParse({
      ok: false,
      errorCode: 'agent_unavailable',
      error: 'agent_unavailable',
      retryable: true,
    }).success).toBe(true);
    expect(follow.outputSchema?.safeParse({
      ok: false,
      errorCode: 'agent_unavailable',
      error: 'agent_unavailable',
      retryable: 'no',
    }).success).toBe(false);
    expect(follow.outputSchema?.safeParse({
      ok: false,
      errorCode: 'agent_unavailable',
      error: 'agent_unavailable',
      providerMessage: 'private provider detail',
    }).success).toBe(false);

    const operation = getActionSpec('sessions.external.operation.status.get');
    const operationRef = {
      sessionId: 'session-1',
      operationId: 'operation-1',
      revision: 3,
    };
    expect(operation.inputSchema.parse(operationRef)).toEqual(operationRef);
    expect(operation.inputSchema.safeParse({
      ...operationRef,
      sessionId: ' session-1 ',
    }).success).toBe(false);
    expect(operation.inputSchema.safeParse({
      ...operationRef,
      operationId: ' operation-1 ',
    }).success).toBe(false);
    expect(operation.surfaceBindings?.rpc?.inputSchema.safeParse({
      ...operationRef,
      sessionId: ' session-1 ',
      operationId: ' operation-1 ',
    }).success).toBe(false);
    expect(operation.surfaceBindings?.rpc?.inputSchema.parse(operationRef)).toEqual(operationRef);

    const materialize = getActionSpec('sessions.external.materialize.start');
    const materializeRequest = {
      request: {
        v: 1,
        idempotencyKey: 'materialize-1',
        sessionId: 'session-1',
        plan: 'materialize',
        targetStorageMode: 'external-linked',
        targetRuntimeMode: null,
      },
    };
    expect(materialize.inputSchema.parse(materializeRequest)).toEqual(materializeRequest);
    expect(materialize.inputSchema.safeParse({
      request: {
        ...materializeRequest.request,
        idempotencyKey: ' materialize-1 ',
      },
    }).success).toBe(false);
    expect(materialize.inputSchema.safeParse({
      request: {
        ...materializeRequest.request,
        idempotencyKey: 'x'.repeat(256),
      },
    }).success).toBe(true);
    expect(materialize.inputSchema.safeParse({
      request: {
        ...materializeRequest.request,
        idempotencyKey: 'x'.repeat(257),
      },
    }).success).toBe(false);
    expect(materialize.surfaceBindings?.rpc?.inputSchema.parse({
      request: {
        ...materializeRequest.request,
        idempotencyKey: ' materialize-1 ',
      },
    })).toEqual(materializeRequest);
    const publicResult = {
      ok: true,
      operation: operationRef,
      presentation: {
        v: 1,
        operationId: 'operation-1',
        revision: 3,
        kind: 'materialize',
        status: 'running',
        phase: 'validating',
      },
    };
    expect(operation.outputSchema?.parse(publicResult)).toEqual(publicResult);
    expect(operation.outputSchema?.safeParse({
      ...publicResult,
      progress: { private: true },
    }).success).toBe(false);

    const privateResponse = {
      ok: true,
      progress: {
        v: 1,
        operationId: 'operation-1',
        revision: 3,
        request: {
          plan: 'materialize',
          targetStorageMode: 'external-linked',
          targetRuntimeMode: null,
        },
        timeline: ['validating', 'staging', 'importing', 'publishing'],
        status: 'running',
        phase: 'validating',
        updatedAtMs: 10,
        priorStableStorage: { state: 'machine_only' },
        currentStorageState: 'machine_only',
        checkpoint: {
          sourcePagesRead: 1,
          stagedItemCount: 2,
          importedItemCount: 1,
          requiredItemFailures: {
            total: 0,
            record: 0,
            media: 0,
            conversion: 0,
            diagnosticsTruncated: false,
          },
        },
        fence: { kind: 'none' },
      },
    };
    const projected = await operation.surfaceBindings?.plugin?.projectOutput?.(privateResponse, {
      actionId: 'sessions.external.operation.status.get',
      surface: 'plugin',
      caller: { kind: 'plugin', pluginId: 'fixture' },
      input: operationRef,
    });
    expect(projected).toEqual(publicResult);
    expect(await operation.surfaceBindings?.plugin?.projectOutput?.(publicResult, {
      actionId: 'sessions.external.operation.status.get',
      surface: 'plugin',
      caller: { kind: 'plugin', pluginId: 'fixture' },
      input: operationRef,
    })).toEqual(publicResult);
    expect(() => operation.surfaceBindings?.plugin?.projectOutput?.({
      ...publicResult,
      operation: { ...publicResult.operation, sessionId: 'session-other' },
    }, {
      actionId: 'sessions.external.operation.status.get',
      surface: 'plugin',
      caller: { kind: 'plugin', pluginId: 'fixture' },
      input: operationRef,
    })).toThrow('external_session_operation_session_mismatch');
    expect(operation.surfaceBindings?.rpc?.outputSchema.parse(privateResponse))
      .toEqual(privateResponse);
    expect(await operation.surfaceBindings?.rpc?.encodeOutput(privateResponse, {
      actionId: 'sessions.external.operation.status.get',
      surface: 'rpc',
      caller: { kind: 'host' },
      input: operationRef,
    })).toEqual(privateResponse);
  });

  it('keeps deciding grant operations present-user-gated while preserving plugin self-revocation', () => {
    expect(getActionSpec('plugins.permissions.grants.list').surfaces.plugin).toBe(true);
    expect(getActionSpec('plugins.permissions.grants.request').surfaces.plugin).toBe(true);
    expect(getActionSpec('plugins.permissions.grants.revoke').surfaces.plugin).toBe(true);
    expect(getActionSpec('plugins.permissions.grants.grant').surfaces.plugin).toBe(true);
    expect(getActionSpec('plugins.permissions.grants.dismissRequest').surfaces.plugin).toBe(true);
    for (const actionId of [
      'plugins.permissions.grants.grant',
      'plugins.permissions.grants.dismissRequest',
    ] as const) {
      expect(getActionSpec(actionId).requiredAuthority).toBe('present_user');
    }
    const revoke = getActionSpec('plugins.permissions.grants.revoke');
    expect(revoke.requiredAuthority).toBe('account_automation');
    expect(revoke.surfaces.api).toBe(false);
    expect(isPluginProvenanceOnlyActionId(revoke.id)).toBe(true);
    expect(PLUGIN_ACTION_INPUT_SCHEMAS['plugins.permissions.grants.list'].safeParse({
      grantId: 'grant-host-private-exact-lookup',
    }).success).toBe(false);
  });

  it('binds credential permission subjects to the host-stamped plugin identity', async () => {
    const spec = getActionSpec('plugins.permissions.grants.request');
    const input = {
      capability: 'credentials.materialize.raw',
      targetScope: { kind: 'account' },
      subject: {
        kind: 'credential_access_disclosure',
        contribution: { localId: 'voice-provider' },
        credentialSlotId: 'voice-api-key',
        purpose: 'voice.conversation',
        accessDeclarationDigest: 'a'.repeat(64),
        selectedAuthorityDigest: 'c'.repeat(64),
        selectedRawAccessDigest: 'd'.repeat(64),
      },
      reason: 'Use the declared voice credential',
    };
    const parsed = spec.surfaceBindings?.plugin?.inputSchema?.parse(input);
    const bound = await spec.surfaceBindings?.plugin?.bindInput?.(parsed, {
      actionId: spec.id,
      surface: 'plugin',
      caller: { kind: 'plugin', pluginId: 'acme.voice' },
    });

    expect(bound).toMatchObject({
      pluginId: 'acme.voice',
      requester: { kind: 'plugin', pluginId: 'acme.voice' },
      subject: {
        contribution: { pluginId: 'acme.voice', localId: 'voice-provider' },
      },
    });
  });

  it('uses nameable output schemas for plugin-visible Memory actions', () => {
    const search = getActionSpec('memory.search');
    const window = getActionSpec('memory.get_window');
    const ensure = getActionSpec('memory.ensure_up_to_date');

    expect(search.outputSchema?.safeParse({ v: 1, ok: true, hits: [] }).success).toBe(true);
    expect(window.outputSchema?.safeParse({ v: 1, snippets: [], citations: [] }).success).toBe(true);
    expect(ensure.outputSchema?.safeParse({ ok: true }).success).toBe(true);
    expect(search.outputSchema?.safeParse({ arbitrary: true }).success).toBe(false);
    expect(window.outputSchema?.safeParse({ arbitrary: true }).success).toBe(false);
  });

  it('retains the named action approval contracts as new Action families are added', () => {
    expect(sorted(listActionSpecs().map((spec) => spec.id))).toEqual(expect.arrayContaining(sorted([
      ...RESULT_REQUIRED_BLOCKING_ACTION_IDS,
      ...RESULT_REQUIRED_DEFERRED_ACTION_IDS,
      ...RESULT_NONE_DEFERRED_ACTION_IDS,
      ...RESULT_OPTIONAL_DEFERRED_ACTION_IDS,
    ])));
  });

  it.each([
    ...RESULT_REQUIRED_BLOCKING_ACTION_IDS.map((actionId) => ({ actionId, result: 'required', flow: 'blocking' })),
    ...RESULT_REQUIRED_DEFERRED_ACTION_IDS.map((actionId) => ({ actionId, result: 'required', flow: 'deferred' })),
    ...RESULT_NONE_DEFERRED_ACTION_IDS.map((actionId) => ({ actionId, result: 'none', flow: 'deferred' })),
    ...RESULT_OPTIONAL_DEFERRED_ACTION_IDS.map((actionId) => ({ actionId, result: 'optional', flow: 'deferred' })),
  ])('classifies action approval result and flow contracts for $actionId', ({ actionId, result, flow }) => {
    const approval = getActionSpec(actionId as ActionId).approval;
    expect(approval.result).toBe(result);
    expect(resolveExpectedApprovalFlow(approval)).toBe(flow);
  });

  it('exports approval metadata schema helpers', async () => {
    const module = await import('./actionSpecs.js') as Record<string, unknown>;

    expect(module.ActionApprovalSchema).toBeDefined();
    expect(module.resolveActionApprovalFlow).toEqual(expect.any(Function));
  });

  it('uses default blocking flow for result-required approval metadata', () => {
    expect(getActionSpec('session.list').approval).toEqual({ result: 'required' });
    expect(getActionSpec('prompt_doc.get').approval).toEqual({ result: 'required' });
  });

  it('uses default deferred flow for no-result approval metadata', () => {
    expect(getActionSpec('session.title.set').approval).toEqual({ result: 'none' });
  });

  it('requires optional-result approval metadata to declare an explicit flow', () => {
    const base = {
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      placements: [],
      surfaces: {
        ui: true,
        voice: true,
        agent: false,
        mcp: true,
        cli: true,
        rpc: false,
        api: false,
        plugin: false,
      },
      bindings: { mcpToolName: 'review_start' },
      outputSchema: z.unknown(),
      inputSchema: z.strictObject({}),
    };

    expect(() => ActionSpecSchema.parse({
      ...base,
      approval: { result: 'optional' },
    })).toThrow(/flow/i);
    expect(ActionSpecSchema.parse({
      ...base,
      approval: { result: 'optional', flow: 'deferred' },
    }).approval).toEqual({
      result: 'optional',
      flow: 'deferred',
    });
  });

  it('serializes approval metadata in action catalog entries', () => {
    const serialized = serializeActionSpec(getActionSpec('session.list'));

    expect(serialized.approval).toEqual({ result: 'required' });
  });

  it('serializes generic-only tool exposure without inventing a direct MCP binding', () => {
    const parsed = ActionSpecSchema.parse({
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      approval: { result: 'optional', flow: 'deferred' },
      placements: [],
      surfaces: {
        ui: true,
        voice: true,
        agent: true,
        mcp: true,
        cli: true,
        rpc: false,
        api: false,
        plugin: false,
      },
      outputSchema: z.unknown(),
      inputSchema: z.strictObject({}),
      toolExposure: {
        agent: 'discoverable_only',
      },
    });

    expect(serializeActionSpec(parsed).toolExposure).toEqual({
      agent: 'discoverable_only',
    });
    expect(parsed.bindings?.mcpToolName).toBeUndefined();
    const genericSpec = getActionSpec('session.folders.list');
    expect(ActionSpecSchema.safeParse(genericSpec).success).toBe(true);
    expect(protocol.isActionDirectToolExposedOn(genericSpec, 'mcp')).toBe(false);
    expect(ActionSpecSchema.safeParse({
      ...parsed, bindings: { mcpToolName: '' },
    }).success).toBe(false);
    expect(ActionSpecSchema.safeParse({
      ...parsed, outputSchema: undefined,
    }).success).toBe(false);
  });

  it('does not reuse MCP tool bindings across action specs', () => {
    const ownersByToolName = new Map<string, string>();

    for (const spec of listActionSpecs()) {
      const toolName = String(spec.bindings?.mcpToolName ?? '').trim();
      if (!toolName) continue;
      const existingOwner = ownersByToolName.get(toolName);
      expect(existingOwner, `${toolName} is bound by both ${existingOwner} and ${spec.id}`).toBeUndefined();
      ownersByToolName.set(toolName, spec.id);
    }
  });

  it('rejects UI placements when the broad UI surface is disabled', () => {
    const parsed = ActionSpecSchema.safeParse({
      id: 'session.list',
      title: 'List sessions',
      safety: 'safe',
      approval: { result: 'required' },
      placements: ['command_palette'],
      surfaces: {
        ui: false,
        voice: false,
        agent: false,
        mcp: false,
        cli: false,
        rpc: false,
        api: false,
        plugin: false,
      },
      inputSchema: z.strictObject({}),
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: ['surfaces', 'ui'],
      }),
    ]));
  });

  it('finds known action specs by id', () => {
    const spec = getActionSpec('execution.run.list');
    expect(spec.id).toBe('execution.run.list');
    expect(spec.surfaces.voice).toBe(true);
  });

  it('keeps the execution-run observation and control surface coherent for agents', () => {
    for (const id of ['execution.run.start', 'execution.run.list', 'execution.run.get', 'execution.run.wait', 'execution.run.stop', 'execution.run.send'] as const) {
      expect(getActionSpec(id).surfaces.agent, id).toBe(true);
    }
  });

  it('preserves omitted delegate permission for causal admission', () => {
    const parsed = getActionSpec('subagents.delegate.start').inputSchema.parse({
      backendTargetKeys: ['agent:codex'],
      instructions: 'Delegate this task.',
    });
    expect(parsed.permissionMode).toBeUndefined();
  });

  it('rejects a sidechain id without sidechain scope at the session-events schema owner', () => {
    const schema = getActionSpec('session.events.get').inputSchema;
    expect(schema.safeParse({ sessionId: 'session_1', sidechainId: 'side_1' }).success).toBe(false);
    expect(schema.safeParse({ sessionId: 'session_1', scope: 'sidechain', sidechainId: 'side_1' }).success).toBe(true);
  });

  it('documents the four execution-run Session scope cases without a second Action family', () => {
    const start = getActionSpec('execution.run.start');
    const sessionId = start.inputHints?.fields.find((field) => field.path === 'sessionId');

    expect(start.inputSchema.safeParse({
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Inspect the requested change.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      sessionId: 'session_1',
    }).success).toBe(true);
    expect(start.inputSchema.safeParse({
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Inspect the requested change.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      sessionId: null,
    }).success).toBe(true);
    expect(start.inputSchema.safeParse({
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Inspect the requested change.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    }).success).toBe(true);
    expect(start.description).toContain('A nonempty sessionId selects that exact authorized Session.');
    expect(start.description).toContain('Omitting sessionId inherits the current Action Session, or selects detached scope when none exists.');
    expect(start.description).toContain('sessionId:null selects detached scope even inside a current Session.');
    expect(sessionId?.description).toBe('Use a nonempty value for an exact authorized Session. Omit it to inherit the current Action Session, or to select detached scope when no current Session exists. Set null to select detached scope even inside a current Session.');
    expect(listActionSpecs().some((spec) => spec.id.startsWith('execution.oneShot.'))).toBe(false);
  });

  it('keeps execution-run Action docs, hints, and examples aligned on scope and wait semantics', () => {
    const scopeActionIds = [
      'execution.run.start',
      'execution.run.list',
      'execution.run.get',
      'execution.run.stop',
      'execution.run.action',
      'execution.run.wait',
    ] as const;

    for (const id of scopeActionIds) {
      const spec = getActionSpec(id);
      const sessionId = spec.inputHints?.fields.find((field) => field.path === 'sessionId');
      expect(spec.description).toContain('A nonempty sessionId selects that exact authorized Session.');
      expect(spec.description).toContain('Omitting sessionId inherits the current Action Session, or selects detached scope when none exists.');
      expect(spec.description).toContain('sessionId:null selects detached scope even inside a current Session.');
      expect(sessionId?.description).toContain('Use a nonempty value for an exact authorized Session.');
      expect(sessionId?.description).toContain('Omit it to inherit the current Action Session, or to select detached scope when no current Session exists.');
      expect(sessionId?.description).toContain('Set null to select detached scope even inside a current Session.');
    }

    const startExample = JSON.parse(getActionSpec('execution.run.start').examples?.mcp?.argsExample ?? '{}');
    const listExample = JSON.parse(getActionSpec('execution.run.list').examples?.voice?.argsExample ?? '{}');
    const getExample = JSON.parse(getActionSpec('execution.run.get').examples?.voice?.argsExample ?? '{}');
    expect(startExample).not.toHaveProperty('sessionId');
    expect(startExample.waitForCompletion).toBe(true);
    expect(startExample.waitTimeoutSeconds).toBe(60);
    expect(listExample).not.toHaveProperty('sessionId');
    expect(getExample.sessionId).toBeNull();

    for (const id of ['review.start', 'subagents.plan.start', 'subagents.delegate.start', 'voice_agent.start'] as const) {
      expect(JSON.parse(getActionSpec(id).examples?.voice?.argsExample ?? '{}')).not.toHaveProperty('sessionId');
    }

    const start = getActionSpec('execution.run.start');
    const waitForCompletion = start.inputHints?.fields.find((field) => field.path === 'waitForCompletion');
    const waitTimeoutSeconds = start.inputHints?.fields.find((field) => field.path === 'waitTimeoutSeconds');
    // The overview an Agent reads first has to name both ways to wait.
    expect(start.description).toContain('waitForCompletion');
    expect(start.description).toContain('waitTimeoutSeconds');
    expect(waitForCompletion).toEqual({
      path: 'waitForCompletion',
      title: 'Wait for completion',
      description: 'Wait for the Run to end or for a long-lived Run to finish its turn and be ready for the next message.',
      widget: 'boolean',
    });
    expect(waitTimeoutSeconds).toEqual({
      path: 'waitTimeoutSeconds',
      title: 'Wait timeout seconds',
      description: 'Optional observation deadline; requires waitForCompletion=true and never stops the run.',
      widget: 'text',
    });

    const wait = getActionSpec('execution.run.wait');
    expect(wait.description).toContain('Timeout only ends this observation; it does not stop, retry, or start the run.');
    expect(wait.description).toContain('Cancellation only ends this wait.');
  });

  it("keeps Voice's Session execution-run subset on the canonical plugin Action projection", () => {
    const voiceOperations = [
      ['execution.run.start', 'startExecutionRun'],
      ['execution.run.get', 'getExecutionRun'],
      ['execution.run.stop', 'stopExecutionRun'],
      ['execution.run.list', 'listExecutionRuns'],
    ] as const;

    for (const [actionId, voiceClientToolName] of voiceOperations) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces).toMatchObject({ voice: true, plugin: true, api: true });
      expect(spec.bindings?.voiceClientToolName).toBe(voiceClientToolName);
    }

    expect(getActionSpec('execution.run.send').surfaces.voice).toBe(false);
    expect(getActionSpec('execution.run.send').bindings?.voiceClientToolName).toBeUndefined();
    expect(getActionSpec('execution.run.wait').surfaces).toMatchObject({ voice: false, plugin: true, api: true });
  });

  it('exposes saved explanation listing and clearing to dedicated voice tools', () => {
    const bindings = new Map(listActionSpecs()
      .filter((spec) => spec.surfaces.voice && spec.bindings?.voiceClientToolName)
      .map((spec) => [spec.bindings!.voiceClientToolName, spec.id]));
    expect(bindings.get('listScmDiffSummaryResults')).toBe('scm.diffSummary.result.list');
    expect(bindings.get('clearScmDiffSummaryResults')).toBe('scm.diffSummary.result.clear');
  });

  it('surfaces Action discovery and machine listing on the credential-aware CLI', () => {
    for (const actionId of ['action.spec.search', 'action.spec.get', 'machines.list'] as const) {
      expect(getActionSpec(actionId).surfaces.cli, actionId).toBe(true);
    }
    expect(getActionSpec('action.spec.search').surfaces.agent).toBe(true);
    expect(getActionSpec('action.spec.search').surfaces.mcp).toBe(true);
  });

  it('retains tracked-target MCP declarations without advertising client placement on CLI', () => {
    const primaryTarget = getActionSpec('session.target.primary.set');
    const trackedTarget = getActionSpec('session.target.tracked.set');

    expect(primaryTarget.surfaces).toMatchObject({ mcp: true, cli: false });
    expect(trackedTarget.surfaces).toMatchObject({ mcp: true, cli: false });
    expect(trackedTarget.bindings?.mcpToolName).toBe('session_target_tracked_set');
    expect(getActionSpec('session.list').surfaces.mcp).toBe(true);
    expect(getActionSpec('session.activity.get').surfaces.mcp).toBe(true);
    expect(getActionSpec('session.transcript.get' as ActionId).bindings?.mcpToolName).toBe('session_transcript_get');
    expect(getActionSpec('session.events.get' as ActionId).bindings?.mcpToolName).toBe('session_events_get');
    expect(getActionSpec('session.messages.recent.get').surfaces.mcp).toBe(true);
  });

  it('accepts current qualified targets and the released bare-id input', () => {
    const primaryTarget = getActionSpec('session.target.primary.set');
    const trackedTarget = getActionSpec('session.target.tracked.set');

    expect(primaryTarget.inputSchema.parse({ serverId: 'home-a', sessionId: 'same' })).toEqual({
      serverId: 'home-a',
      sessionId: 'same',
    });
    expect(primaryTarget.inputSchema.parse({ sessionId: null })).toEqual({ sessionId: null });
    expect(primaryTarget.inputSchema.safeParse({ sessionId: 'same' }).success).toBe(false);
    expect(primaryTarget.inputSchema.safeParse({ sessionTitle: 'Same' }).success).toBe(false);
    expect(primaryTarget.inputSchema.safeParse({ serverId: 'home-a', sessionId: 'same', extra: true }).success).toBe(false);

    expect(trackedTarget.inputSchema.parse({
      sessionAddresses: [
        { serverId: 'home-a', sessionId: 'same' },
        { serverId: 'home-b', sessionId: 'same' },
      ],
    })).toEqual({
      sessionAddresses: [
        { serverId: 'home-a', sessionId: 'same' },
        { serverId: 'home-b', sessionId: 'same' },
      ],
    });
    expect(trackedTarget.inputSchema.parse({ sessionIds: ['same'] })).toEqual({ sessionIds: ['same'] });
    expect(trackedTarget.inputSchema.safeParse({
      sessionAddresses: [{ serverId: 'home-a', sessionId: 'same', extra: true }],
    }).success).toBe(false);
  });

  it('accepts more than 50 qualified targets so an exact-Home replacement reaches the dependency', () => {
    const trackedTarget = getActionSpec('session.target.tracked.set');

    const sessionAddresses = Array.from({ length: 51 }, (_, index) => ({
      serverId: 'home-a',
      sessionId: `session-${index}`,
    }));
    expect(trackedTarget.inputSchema.parse({ sessionAddresses })).toEqual({ sessionAddresses });

    // The predecessor bare-id compatibility arm is uncapped by the same finding.
    const sessionIds = Array.from({ length: 51 }, (_, index) => `session-${index}`);
    expect(trackedTarget.inputSchema.parse({ sessionIds })).toEqual({ sessionIds });
  });

  it('accepts session.list filter fields in the action schema', () => {
    const spec = getActionSpec('session.list');

    expect(
      spec.inputSchema.parse({
        limit: 200,
        cursor: 'cursor-1',
        includeLastMessagePreview: false,
        activeOnly: true,
        archivedOnly: false,
        includeSystem: true,
        resumableOnly: true,
        includeRows: true,
      }),
    ).toEqual({
      limit: 200,
      cursor: 'cursor-1',
      includeLastMessagePreview: false,
      activeOnly: true,
      archivedOnly: false,
      includeSystem: true,
      resumableOnly: true,
      includeRows: true,
    });
  });

  it('keeps the released session activity compatibility seam strict and numeric', () => {
    const spec = getActionSpec('session.activity.get');

    expect(spec.inputSchema.safeParse({
      sessionId: 'session-1',
      windowSeconds: 60,
      transcriptContent: 'must-not-cross-the-boundary',
    }).success).toBe(false);
    expect(spec.outputSchema.safeParse({
      ok: true,
      sessionId: 'session-1',
      presence: 'online',
      active: true,
      thinking: false,
      working: false,
      blocked: true,
      permissionRequired: true,
      actionRequired: false,
      updatedAt: 1_700_000_000_000,
      permissionRequestIds: ['request-1'],
      messageCounts: { total: 3, assistant: 2, user: 1 },
      pendingCount: 2,
      pendingPermissionRequestCount: 1,
      pendingUserActionRequestCount: 1,
    }).success).toBe(true);
    expect(spec.outputSchema.safeParse({ ok: true, sessionId: 'session-1' }).success).toBe(false);
    expect(spec.outputSchema.safeParse({
      ok: true,
      sessionId: 'session-1',
      presence: null,
      active: false,
      thinking: false,
      working: false,
      blocked: false,
      permissionRequired: false,
      actionRequired: false,
      updatedAt: null,
      transcriptContent: 'must-not-cross-the-boundary',
    }).success).toBe(false);
    expect(spec.outputSchema.safeParse({
      ok: true,
      sessionId: 'session-1',
      presence: null,
      active: false,
      thinking: false,
      working: false,
      blocked: false,
      permissionRequired: false,
      actionRequired: false,
      updatedAt: null,
      messageCounts: { total: -1, assistant: 0, user: 0 },
    }).success).toBe(false);
  });

  it('marks old transcript/session-history actions as deprecated aliases', () => {
    expect(getActionSpec('session.messages.recent.get').description).toMatch(/^DEPRECATED:/);
    expect(getActionSpec('session.history.get').description).toContain('DEPRECATED: use session_events_get');
  });

  it('defines session work-state, goal, and catalog action specs', () => {
    expect(getActionSpec('session.work_state.get' as any).bindings?.mcpToolName).toBe('session_work_state_get');
    expect(getActionSpec('session.goal.get' as any).bindings?.mcpToolName).toBe('session_goal_get');
    expect(getActionSpec('session.goal.set' as any).bindings?.mcpToolName).toBe('session_goal_set');
    expect(getActionSpec('session.goal.clear' as any).bindings?.mcpToolName).toBe('session_goal_clear');
    expect(getActionSpec('session.vendor_plugin_catalog.list' as any).bindings?.mcpToolName).toBe(
      'session_vendor_plugin_catalog_list',
    );
    expect(getActionSpec('session.skill_catalog.list' as any).bindings?.mcpToolName).toBe('session_skill_catalog_list');

    const goalSetSchema = getActionSpec('session.goal.set' as any).inputSchema;
    expect(goalSetSchema.parse({ sessionId: 's1', status: 'paused' })).toEqual({
      sessionId: 's1',
      status: 'paused',
    });
    expect(goalSetSchema.parse({ sessionId: 's1', tokenBudget: null })).toEqual({
      sessionId: 's1',
      tokenBudget: null,
    });
    expect(() => goalSetSchema.parse({ sessionId: 's1' })).toThrow();
  });

  it('validates catalog action output schemas with runtime catalog contracts', () => {
    const vendorOutputSchema = getActionSpec('session.vendor_plugin_catalog.list' as any).outputSchema;
    expect(vendorOutputSchema.parse({
      supported: true,
      vendorPlugins: [
        {
          v: 1,
          backendId: 'codex',
          vendorPluginRef: 'plugin://gmail@openai-curated',
          displayName: 'Gmail',
          installed: true,
          enabled: true,
        },
      ],
      catalog: {
        v: 1,
        backendId: 'codex',
        updatedAt: 1,
        items: [
          {
            v: 1,
            backendId: 'codex',
            vendorPluginRef: 'plugin://gmail@openai-curated',
            displayName: 'Gmail',
            installed: true,
            enabled: true,
          },
        ],
      },
    })).toMatchObject({
      vendorPlugins: [
        expect.objectContaining({
          backendId: 'codex',
          mentionable: true,
        }),
      ],
    });
    expect(() => vendorOutputSchema.parse({ vendorPlugins: [{ v: 1, backendId: 'codex' }] })).toThrow();

    const skillOutputSchema = getActionSpec('session.skill_catalog.list' as any).outputSchema;
    expect(skillOutputSchema.parse({
      supported: true,
      skills: [
        {
          v: 1,
          id: 'vendor:codex:review',
          origin: 'vendor',
          name: 'review',
          backendId: 'codex',
          path: '/skills/review/SKILL.md',
        },
      ],
      catalog: {
        v: 1,
        backendId: 'codex',
        updatedAt: 1,
        items: [
          {
            v: 1,
            id: 'vendor:codex:review',
            origin: 'vendor',
            name: 'review',
            backendId: 'codex',
            path: '/skills/review/SKILL.md',
          },
        ],
      },
    })).toMatchObject({
      skills: [
        expect.objectContaining({
          id: 'vendor:codex:review',
          origin: 'vendor',
        }),
      ],
    });
    expect(() => skillOutputSchema.parse({ skills: [{ v: 1, origin: 'vendor' }] })).toThrow();
  });

  it('declares usage-limit recovery action specs with conservative agent settings', () => {
    const enable = getActionSpec('session.usageLimit.waitResume.enable' as any);
    const cancel = getActionSpec('session.usageLimit.waitResume.cancel' as any);
    const checkNow = getActionSpec('session.usageLimit.checkNow' as any);
    const consumeResetCredit = getActionSpec('session.usageLimit.consumeResetCredit' as any);

    expect(enable.inputSchema).toBe((protocol as any).SessionUsageLimitWaitResumeEnableRequestV1Schema);
    expect(cancel.inputSchema).toBe((protocol as any).SessionUsageLimitWaitResumeCancelRequestV1Schema);
    expect(checkNow.inputSchema).toBe((protocol as any).SessionUsageLimitCheckNowRequestV1Schema);
    expect(consumeResetCredit.inputSchema).toBe((protocol as any).SessionUsageLimitConsumeResetCreditRequestV1Schema);
    expect(enable.bindings?.mcpToolName).toBe('session_usage_limit_wait_resume_enable');
    expect(cancel.bindings?.mcpToolName).toBe('session_usage_limit_wait_resume_cancel');
    expect(checkNow.bindings?.mcpToolName).toBe('session_usage_limit_check_now');
    expect(consumeResetCredit.bindings?.mcpToolName).toBe('session_usage_limit_consume_reset_credit');
    expect(enable.approval).toEqual({ result: 'none', flow: 'deferred' });
    expect(cancel.approval).toEqual({ result: 'none', flow: 'deferred' });
    expect(checkNow.approval.result).toBe('required');
    expect(consumeResetCredit.approval.result).toBe('required');
    expect(checkNow.safety).toBe('safe');
    expect(consumeResetCredit.safety).toBe('danger');
    expect(enable.surfaces.agent).toBe(true);
    expect(cancel.surfaces.agent).toBe(true);
    expect(checkNow.surfaces.agent).toBe(true);
    expect(consumeResetCredit.surfaces.agent).toBe(true);
    expect(enable.inputHints?.fields.find((field) => field.path === 'resumePromptMode')).toMatchObject({
      options: expect.arrayContaining([
        expect.objectContaining({ value: 'custom' }),
      ]),
    });
    expect(cancel.inputHints?.fields.map((field) => field.path)).toEqual(expect.arrayContaining([
      'issueFingerprint',
      'armedAtMs',
      'runtimeAuthRecoveryAttemptId',
    ]));
    expect(cancel.examples?.mcp?.argsExample).toContain('armedAtMs');
    expect(checkNow.inputHints?.fields.find((field) => field.path === 'provider')).toMatchObject({
      path: 'provider',
      widget: 'text',
    });
    expect(checkNow.inputHints?.fields.find((field) => field.path === 'operation')).toMatchObject({
      widget: 'select',
        options: expect.arrayContaining([
          expect.objectContaining({ value: 'check_now' }),
          expect.objectContaining({ value: 'switch_account_now' }),
        ]),
    });
    expect(checkNow.inputHints?.fields.find((field) => field.path === 'operation')).not.toMatchObject({
      options: expect.arrayContaining([
        expect.objectContaining({ value: 'consume_reset_credit' }),
      ]),
    });
    expect(checkNow.inputHints?.fields.find((field) => field.path === 'resumePromptMode')).toMatchObject({
      widget: 'select',
      options: expect.arrayContaining([
        expect.objectContaining({ value: 'standard' }),
        expect.objectContaining({ value: 'off' }),
        expect.objectContaining({ value: 'custom' }),
      ]),
    });
    expect(consumeResetCredit.inputHints?.fields.find((field) => field.path === 'provider')).toMatchObject({
      path: 'provider',
      widget: 'text',
    });
    expect(consumeResetCredit.inputHints?.fields.find((field) => field.path === 'resumePromptMode')).toMatchObject({
      widget: 'select',
      options: expect.arrayContaining([
        expect.objectContaining({ value: 'standard' }),
        expect.objectContaining({ value: 'off' }),
        expect.objectContaining({ value: 'custom' }),
      ]),
    });
    expect(enable.inputSchema.parse({
      sessionId: 's1',
      issueFingerprint: 'usage-limit:s1:123',
      resumePromptMode: 'off',
    })).toEqual({
      sessionId: 's1',
      issueFingerprint: 'usage-limit:s1:123',
      resumePromptMode: 'off',
    });
    expect(enable.inputSchema.safeParse({
      sessionId: 's1',
      resumePromptMode: 'invalid',
    }).success).toBe(false);
    expect(cancel.inputSchema.parse({
      sessionId: 's1',
      issueFingerprint: null,
    })).toEqual({
      sessionId: 's1',
      issueFingerprint: null,
    });
  });

  it('declares runtime-unification action specs with executor-specific UI/Agent routes and canonical public projections', () => {
    for (const id of RUNTIME_ACTION_IDS) {
      const spec = getActionSpec(id as ActionId);
      expect(spec.id).toBe(id);
      const publicProjection = !isInternalActionId(id);
      const controlRpcMethod = Object.hasOwn(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS, id)
        ? LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS[id as keyof typeof LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS] : undefined;
      const answeringClient = id === 'localServices.actions.copyUrl'
        || id === 'localServices.launcher.openPreview' || id === 'localServices.publicPreview.copyUrl';
      const domainRpc = resolveLocalServiceDomainActionRpcBinding(id as RuntimeActionIdV1);
      const serviceFrontDoor = id === 'localServices.launcher.start' || controlRpcMethod !== undefined;
      expect(spec.surfaces, id).toEqual({
        ...resolveRuntimeActionSurfaces(id as RuntimeActionIdV1),
        // The family now declares actual native-control ingress separately
        // from the generic runtime UI/Agent backing default.
        ...(serviceFrontDoor ? { rpc: true, cli: true, voice: !answeringClient } : {}),
        ...(domainRpc ? { cli: true, voice: !answeringClient, ...(answeringClient ? { rpc: false } : {}) } : {}),
        ...(id === 'projects.service.relocate' ? { cli: true } : {}),
        ...(domainRpc || (serviceFrontDoor && !answeringClient) ? { mcp: true } : {}),
        ...(publicProjection && spec.requiredAuthority === 'present_user' ? { agent: true, mcp: true } : {}),
        api: publicProjection,
        plugin: publicProjection,
      });
      if (serviceFrontDoor) {
        expect(spec.bindings?.rpcMethod).toBe(id === 'localServices.launcher.start'
          ? RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START : controlRpcMethod);
      } else if (domainRpc) {
        expect(spec.bindings?.rpcMethod).toBe(domainRpc.rpcMethod);
      } else if (id === 'projects.service.relocate') {
        expect(spec.bindings?.mcpToolName).toBe('projects_service_relocate');
        expect(spec.bindings?.rpcMethod).toBeUndefined();
      } else {
        // Voice reaches mounted Browser and Computer Actions by their id, never through an RPC or a named tool.
        expect(spec.bindings, id).toEqual(/^(browser|computer)\./.test(id) && spec.surfaces.voice
          ? { voiceActionById: 'mounted_client' } : undefined);
      }
    }

    // Spot-check the only remaining fail-closed leaf stays disabled on every surface.
    for (const id of [
      // Absolute-orientation input has no producer (stock scrcpy rotate is relative) → stays
      // statically-unbacked / UNSURFACED. (Resource-gated stream controls like keyframe/snapshot are
      // backed by the Android server-restart producer and surface when advertised, so they are NOT
      // spot-checked as unconditionally disabled here.)
      'devices.simulator.input.orientation',
    ]) {
      expect(getActionSpec(id as ActionId).surfaces.agent).toBe(false);
      expect(getActionSpec(id as ActionId).surfaces.ui).toBe(false);
    }
    // Spot-check the dangerous agent-initiated subset is now reachable on `agent` (incl. the
    // newly-surfaced recording.start danger leaf — its approval floor was required in place first).
    for (const id of [
      'browser.context.capturePage',
      'browser.context.captureScreenshot',
      'browser.recording.start',
      // browser.diagnostics INTERACTION verbs — now backed by the live sidecar CDP interaction
      // transport (DIAG-INTERACTION) and surfaced. `eval` stays danger-floored for consent.
      'browser.diagnostics.eval',
      'browser.diagnostics.pause',
      'browser.diagnostics.resume',
      'browser.diagnostics.getProperties',
      'browser.diagnostics.releaseObjectGroup',
      'browser.diagnostics.elementPicker.start',
      'browser.diagnostics.elementPicker.cancel',
      'localServices.publicPreview.create',
      'localServices.actions.stopManaged',
      'devices.simulator.input.tap',
      'devices.simulator.input.pinch',
    ]) {
      expect(getActionSpec(id as ActionId).surfaces.agent).toBe(true);
      expect(getActionSpec(id as ActionId).surfaces.ui).toBe(true);
    }

    expect(getActionSpec('browser.diagnostics.eval' as ActionId)).toMatchObject({
      safety: 'danger',
      sideEffectClass: 'danger',
    });
    expect(getActionSpec('localServices.publicPreview.create' as ActionId)).toMatchObject({
      safety: 'danger',
      sideEffectClass: 'danger',
    });
    expect(getActionSpec('localServices.publicPreview.revoke' as ActionId)).toMatchObject({
      safety: 'danger',
      sideEffectClass: 'danger',
    });
    expect(getActionSpec('devices.simulator.input.tap' as ActionId)).toMatchObject({
      safety: 'danger',
      sideEffectClass: 'external',
    });

    expect(() => getActionSpec('daemon.browser.recording.start' as ActionId)).toThrow();
    expect(() => getActionSpec('daemon.localServices.preview.snapshot' as ActionId)).toThrow();
    expect(() => getActionSpec('daemon.devices.simulator.preview.action' as ActionId)).toThrow();
  });

  it('places injected diagnostics approval at the mounted client while CDP remains on its Machine', () => {
    const spec = getActionSpec('browser.diagnostics.eval');
    const input = spec.inputSchema.parse({ v: 1, browserSessionId: 'browser_session_1', viewId: 'view_1', navigationGeneration: 0,
      tier: 'injectedPage', evalRequestId: 'eval_1', expression: 'document.title', objectGroupId: 'group_1', diagnosticsInteractionEnabled: true });
    expect(resolveActionExecutionPlacementForInput(spec, input, undefined, 'ui')).toBe('client');
    expect(resolveActionExecutionPlacementForInput(spec, { ...input, tier: 'cdp' }, undefined, 'ui')).toBe('machine');
    expect(spec.executionPlacements).toEqual(['client', 'machine']);
  });

  it('binds each diagnostics picker Action to its admitted engine verb and exact Browser Session', () => {
    for (const action of ['start', 'cancel'] as const) {
      const schema = getActionSpec(`browser.diagnostics.elementPicker.${action}`).inputSchema;
      const input = { v: 1, browserSessionId: 'browser_session_1', viewId: 'view_1', navigationGeneration: 0,
        tier: 'injectedPage', pickerRequestId: 'picker_1', diagnosticsInteractionEnabled: true, action };
      expect(schema.safeParse(input).success).toBe(true);
      expect(schema.safeParse({ ...input, action: action === 'start' ? 'cancel' : 'start' }).success).toBe(false);
      const { browserSessionId: _session, ...unqualified } = input;
      expect(schema.safeParse(unqualified).success).toBe(false);
    }
  });

  it('does not declare retired unbacked runtime actions', () => {
    for (const id of RETIRED_UNBACKED_RUNTIME_ACTION_IDS) {
      expect(ActionIdSchema.safeParse(id).success).toBe(false);
      expect(RuntimeActionIdV1Schema.options).not.toContain(id);
      expect(() => getActionSpec(id as ActionId)).toThrow();
    }

    // Distinct diagnostics picker verbs have real CLI/UI producers and must stay surfaced.
    for (const id of [
      'browser.diagnostics.elementPicker.start',
      'browser.diagnostics.elementPicker.cancel',
    ] as const) {
      expect(ActionIdSchema.safeParse(id).success).toBe(true);
      expect(RuntimeActionIdV1Schema.options).toContain(id);
      expect(getActionSpec(id).surfaces.ui).toBe(true);
      expect(getActionSpec(id).surfaces.agent).toBe(true);
    }
  });

  it('derives runtime host action effects from the canonical ActionSpec side-effect owner', () => {
    expect(resolveRuntimeActionHostEffectClass('localServices.launcher.start')).toBe('destructive');
    expect(resolveRuntimeActionHostEffectClass('localServices.actions.stopManaged')).toBe('destructive');
    expect(resolveRuntimeActionHostEffectClass('localServices.actions.restartManaged')).toBe('destructive');
    expect(resolveRuntimeActionHostEffectClass('localServices.publicPreview.create')).toBe('destructive');
    expect(resolveRuntimeActionHostEffectClass('localServices.publicPreview.revoke')).toBe('destructive');
    expect(resolveRuntimeActionHostEffectClass('localServices.publicPreview.copyUrl')).toBeNull();
    expect(resolveRuntimeActionHostEffectClass('browser.navigate')).toBe('externalNavigation');
    expect(resolveRuntimeActionHostEffectClass('devices.simulator.input.tap')).toBeNull();
  });

  it('uses the daemon launcher start request and response schemas for launcher start runtime actions', () => {
    const spec = getActionSpec('localServices.launcher.start');

    expect(spec.inputSchema.parse({
      machineId: 'machine-a',
      targetId: 'managed:web',
      sessionId: 'session-a',
    })).toEqual({
      machineId: 'machine-a',
      targetId: 'managed:web',
      sessionId: 'session-a',
    });
    expect(spec.inputSchema.safeParse({
      targetId: 'managed:web',
    }).success).toBe(false);
    expect(spec.outputSchema?.parse({
      protocolVersion: 1,
      machineId: 'machine-a',
      targetId: 'managed:web',
      status: 'succeeded',
      snapshot: {
        v: 1,
        machineId: 'machine-a',
        updatedAt: 4_000,
        targets: [],
      },
    })).toMatchObject({
      status: 'succeeded',
      targetId: 'managed:web',
    });
  });

  it('uses the browser command dispatch result schema for browser control runtime actions', () => {
    const spec = getActionSpec('browser.navigate');

    expect(spec.outputSchema.parse({
      v: 1,
      commandId: 'command_1',
      status: 'dispatched',
      adapterKind: 'chromiumSidecar',
      events: [],
    })).toMatchObject({
      commandId: 'command_1',
      status: 'dispatched',
      adapterKind: 'chromiumSidecar',
    });

    expect(() => spec.outputSchema.parse({
      v: 1,
      commandId: 'command_2',
      status: 'failed',
      adapterKind: 'chromiumSidecar',
      error: {
        code: 'not_a_browser_error',
        message: 'Nope.',
      },
    })).toThrow();
  });

  it('binds each browser control Action id to its exact command kind', () => {
    const browserSessionId = 'browser_session_1';
    const viewId = 'view_1';
    const target = {
      kind: 'externalUrl',
      targetId: 'target_1',
      url: 'https://browser.example.test/start',
    } as const;
    const navigateCommand = {
      kind: 'navigate',
      commandId: 'command_navigate',
      browserSessionId,
      viewId,
      url: 'https://browser.example.test/next',
    } as const;
    const focusCommand = {
      kind: 'focusView',
      commandId: 'command_focus',
      browserSessionId,
      viewId,
    } as const;
    const cases = [
      ['browser.view.open', {
        kind: 'openView',
        commandId: 'command_open',
        browserSessionId,
        viewId,
        target,
        platform: 'web',
      }],
      ['browser.view.close', {
        kind: 'closeView',
        commandId: 'command_close',
        browserSessionId,
        viewId,
      }],
      ['browser.view.focus', focusCommand],
      ['browser.target.set', {
        kind: 'setTarget',
        commandId: 'command_target',
        browserSessionId,
        viewId,
        target,
      }],
      ['browser.navigate', navigateCommand],
      ['browser.reload', {
        kind: 'reload',
        commandId: 'command_reload',
        browserSessionId,
        viewId,
      }],
      ['browser.goBack', {
        kind: 'goBack',
        commandId: 'command_back',
        browserSessionId,
        viewId,
      }],
      ['browser.goForward', {
        kind: 'goForward',
        commandId: 'command_forward',
        browserSessionId,
        viewId,
      }],
      ['browser.stop', {
        kind: 'stop',
        commandId: 'command_stop',
        browserSessionId,
        viewId,
      }],
    ] as const satisfies ReadonlyArray<readonly [RuntimeActionIdV1, Readonly<Record<string, unknown>>]>;

    for (const [actionId, command] of cases) {
      const spec = getActionSpec(actionId);
      expect(spec.inputSchema.safeParse(command).success).toBe(true);
      expect(spec.inputSchema.safeParse(command.kind === 'navigate' ? focusCommand : navigateCommand).success).toBe(false);
    }

    expect(getActionSpec('browser.view.open').inputSchema.safeParse({
      kind: 'openView',
      commandId: 'command_open_missing_target',
      browserSessionId,
      viewId,
    }).success).toBe(false);
    expect(getActionSpec('browser.target.set').inputSchema.safeParse({
      kind: 'setTarget',
      commandId: 'command_target_missing_target',
      browserSessionId,
      viewId,
    }).success).toBe(false);
  });

  it('declares session events MCP examples with provider event kind filters', () => {
    expect(getActionSpec('session.events.get' as ActionId).examples?.mcp?.argsExample).toBe(
      '{"sessionId":"{{sessionId}}","limit":50,"kinds":["tool_call","tool_result"]}',
    );
  });

  it('declares session transcript full-text defaults and optional truncation metadata', () => {
    const transcript = getActionSpec('session.transcript.get' as ActionId);

    expect(transcript.examples?.mcp?.argsExample).toBe('{"sessionId":"{{sessionId}}","limit":20,"cursor":null,"direction":"before","roles":["user","assistant"],"maxCharsPerMessage":null}');
    expect(transcript.surfaceBindings?.voice?.inputSchema.safeParse(JSON.parse(transcript.examples!.voice!.argsExample!)))
      .toMatchObject({ success: true });
    expect(transcript.inputHints?.fields.find((field) => field.path === 'maxCharsPerMessage')).toEqual({
      path: 'maxCharsPerMessage',
      title: 'Message truncation chars',
      description: 'Optional per-message truncation budget. Omit or pass null for full message text.',
      widget: 'text',
    });
    expect(transcript.inputSchema.parse({ sessionId: 's1', maxCharsPerMessage: null })).toEqual({
      sessionId: 's1',
      maxCharsPerMessage: null,
    });
    expect(transcript.inputSchema.parse({ sessionId: 's1', maxCharsPerMessage: 50_000 })).toEqual({
      sessionId: 's1',
      maxCharsPerMessage: 50_000,
    });
    expect(() => transcript.inputSchema.parse({ sessionId: 's1', maxCharsPerMessage: 50_001 })).toThrow();
    expect(transcript.inputSchema.parse({
      sessionId: 's1',
      projection: 'externalShareableV1',
      cursor: '7',
      limit: 20,
    })).toEqual({
      sessionId: 's1',
      projection: 'externalShareableV1',
      cursor: '7',
      limit: 20,
    });
    expect(SessionTranscriptGetExternalShareableInputV1Schema.parse({
      sessionId: 's1',
      projection: 'externalShareableV1',
      cursor: '7',
      limit: 20,
    })).toEqual({
      sessionId: 's1',
      projection: 'externalShareableV1',
      cursor: '7',
      limit: 20,
    });
    expect(() => transcript.inputSchema.parse({ sessionId: 's1', projection: 'rawExternalV1' })).toThrow();
    expect(() => transcript.inputSchema.parse({
      sessionId: 's1',
      projection: 'externalShareableV1',
      includeRaw: true,
    })).toThrow();
    expect(() => SessionTranscriptGetExternalShareableInputV1Schema.parse({
      sessionId: 's1',
      projection: 'externalShareableV1',
      includeRaw: true,
    })).toThrow();
  });

  it('keeps transcript item attribution on the canonical provider field and rejects an undeclared agentId', () => {
    const transcript = getActionSpec('session.transcript.get' as ActionId);
    if (!transcript?.outputSchema) throw new Error('session.transcript.get output schema is unavailable');
    const page = {
      ok: true as const,
      sessionId: 's1',
      items: [{
        id: 'i1',
        createdAt: 1,
        semanticRole: 'assistant' as const,
        role: 'assistant' as const,
        kind: 'assistant_message',
        provider: 'openai',
      }],
      nextCursor: null,
      hasMore: false,
      diagnostics: {
        rawRowsScanned: 1,
        pagesFetched: 1,
        scanLimitReached: false,
        payloadTruncations: 0,
      },
    };

    expect(transcript.outputSchema.parse(page)).toMatchObject({
      items: [{ provider: 'openai' }],
    });
    // The canonical item schema intentionally exposes its existing provider
    // field. A different Agent-id field is not part of this strict result
    // contract and must not be silently accepted.
    const { provider: _provider, ...itemWithoutProvider } = page.items[0]!;
    expect(() => transcript.outputSchema!.parse({
      ...page,
      items: [{ ...itemWithoutProvider, agentId: 'codex' }],
    })).toThrow();
  });

  it('declares the transcript paging vocabulary so a discovering caller can page backwards', () => {
    const transcript = getActionSpec('session.transcript.get' as ActionId);

    // The action reads backwards by default, but a caller that only sees the
    // catalog cannot choose a parameter the catalog never mentions. Declaring
    // the option space here is what lets a consumer derive the call instead of
    // transcribing a literal it read out of the server's normalizer.
    expect(transcript.inputHints?.fields.find((field) => field.path === 'direction')).toEqual({
      path: 'direction',
      title: 'Direction',
      description: 'Page away from the cursor: before reads older items (the default), after reads newer ones.',
      widget: 'select',
      options: [
        { value: 'before', label: 'Before cursor (older)' },
        { value: 'after', label: 'After cursor (newer)' },
      ],
    });
    // Both halves of the idiom: a direction with no cursor still starts at the
    // newest page, so the example has to show the pair.
    const mcpExample = JSON.parse(String(transcript.examples?.mcp?.argsExample ?? '{}')) as Record<string, unknown>;
    expect(mcpExample).toMatchObject({ direction: 'before', cursor: null });
    expect(transcript.inputSchema.safeParse(mcpExample).success).toBe(true);

    // Every value the hints offer is one the action actually accepts.
    for (const option of transcript.inputHints?.fields.find((field) => field.path === 'direction')?.options ?? []) {
      expect(transcript.inputSchema.safeParse({ sessionId: 's1', direction: option.value }).success).toBe(true);
    }
    expect(transcript.inputSchema.safeParse({ sessionId: 's1', direction: 'sideways' }).success).toBe(false);
  });

  it('names the transcript page maximum once, at the schema that enforces it', () => {
    const transcript = getActionSpec('session.transcript.get' as ActionId);

    expect(transcript.inputSchema.safeParse({ sessionId: 's1', limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT }).success).toBe(true);
    expect(transcript.inputSchema.safeParse({ sessionId: 's1', limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT + 1 }).success).toBe(false);
  });

  it('declares a closed result contract for the external shareable transcript projection', () => {
    const transcript = getActionSpec('session.transcript.get' as ActionId);
    const externalShareableResult = {
      ok: true,
      sessionId: 's1',
      projection: 'externalShareableV1',
      items: [],
      scannedThroughSeq: 0,
      hasMore: false,
    } as const;

    expect(transcript.outputSchema.safeParse(externalShareableResult).success).toBe(true);
    expect(transcript.outputSchema.safeParse({
      ...externalShareableResult,
      serverOnlyReceipt: { accountId: 'private-account' },
    }).success).toBe(false);
  });

  it('surfaces approval actions on external mcp and cli (power user/internal)', () => {
    expect(getActionSpec('approval.request.create').surfaces.mcp).toBe(true);
    expect(getActionSpec('approval.request.create').surfaces.cli).toBe(true);
    expect(getActionSpec('approval.request.decide').surfaces.mcp).toBe(true);
    expect(getActionSpec('approval.request.decide').surfaces.cli).toBe(true);
  });

  it('publishes safe approval reads wherever approvals can be decided', () => {
    for (const actionId of ['approval.request.list', 'approval.request.get'] as const) {
      const spec = getActionSpec(actionId);
      for (const surface of ['ui', 'agent', 'mcp', 'cli', 'rpc', 'api', 'plugin'] as const) {
        expect(spec.surfaces[surface], `${actionId} on ${surface}`).toBe(getActionSpec('approval.request.decide').surfaces[surface]);
        expect(listActionSpecsForCatalogSurface({ surface }).map(entry => entry.id)).toContain(spec.id);
      }
      expect(spec.safety).toBe('safe');
      expect(spec.sideEffectClass).toBe('read');
      expect(spec.approvalPolicy?.control).toBe(true);
    }
  });

  it('binds approval queue RPC wire methods to ActionSpec rows', () => {
    const expectedBindings = new Map([
      ['skills.found.list', RPC_METHODS.SKILLS_FOUND_LIST],
      ['approval.request.list', 'approval.request.list'],
      ['approval.request.get', 'approval.request.get'],
      ['approval.request.create', 'approval.request.create'],
      ['approval.request.decide', 'approval.request.decide'],
    ]);

    for (const [actionId, rpcMethod] of expectedBindings) {
      const spec = getActionSpec(actionId as any);

      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
    }
  });

  it('binds plugin permission grant RPC wire methods to ActionSpec rows', () => {
    const expectedBindings = new Map([
      ['plugins.permissions.grants.list', 'plugins.permissions.grants.list'],
      ['plugins.permissions.grants.request', 'plugins.permissions.grants.request'],
      ['plugins.permissions.grants.grant', 'plugins.permissions.grants.grant'],
      ['plugins.permissions.grants.revoke', 'plugins.permissions.grants.revoke'],
      ['plugins.permissions.grants.dismissRequest', 'plugins.permissions.grants.dismissRequest'],
    ]);

    for (const [actionId, rpcMethod] of expectedBindings) {
      const spec = getActionSpec(actionId as any);

      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
    }
  });

  it('accepts canceled approval status in approval list filters', () => {
    const spec = getActionSpec('approval.request.list' as any);

    expect(spec.inputSchema.parse({ status: 'canceled', limit: 10 })).toEqual({
      status: 'canceled',
      limit: 10,
    });
    expect(spec.inputHints?.fields.find((field) => field.path === 'status')?.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'canceled' }),
      ]),
    );
  });

  it('validates approval-list cursors and Action filters at the input boundary', () => {
    const spec = getActionSpec('approval.request.list');
    expect(spec.inputSchema.safeParse({ status: 'open', actionId: 'session.message.send', cursor: 'opaque-artifact-cursor', limit: 100 }).success).toBe(true);
    for (const input of [{ actionId: 'unknown.action' }, { cursor: '' }, { cursor: 42 }, { limit: 101 }]) {
      expect(spec.inputSchema.safeParse(input).success).toBe(false);
    }
  });

  it('admits typed pet selection from automation while retaining empty chooser navigation', () => {
    const spec = getActionSpec('ui.pet.choose');
    expect(spec.slash?.tokens).toEqual(['/pet', '/h.pet']);
    expect(spec.placements).toContain('slash_command');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces.agent).toBe(true);
    expect(spec.surfaces.mcp).toBe(true);
    expect(spec.surfaces.cli).toBe(false);
    expect(spec.executionPlacement).toBe('client');
    for (const input of [{}, { petRef: { kind: 'builtIn', petId: 'milo' } },
      { petRef: { kind: 'accountPet', accountPetId: 'custom-cat' } },
      { deviceOverride: { kind: 'inherit' } }, { deviceOverride: { kind: 'happierManagedLocal', sourceKey: 'managed:cat' } }]) {
      expect(spec.inputSchema.parse(input)).toEqual(input);
    }
    expect(spec.inputSchema.safeParse({ petRef: { kind: 'builtIn', petId: 'milo', unknown: true } }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ deviceOverride: { kind: 'inherit' }, petRef: { kind: 'builtIn', petId: 'milo' } }).success).toBe(false);
  });

  it('projects SCM pull-request actions through RPC, SDK and automated request surfaces', () => {
    const expected: readonly [ActionId, 'read' | 'write' | 'external' | 'danger'][] = [
      ['scm.pullRequest.list', 'read'],
      ['scm.pullRequest.get', 'read'],
      ['scm.pullRequest.openOrReuse', 'external'],
      ['scm.pullRequest.openCompose', 'read'],
      ['scm.pullRequest.checkout', 'write'],
      ['scm.pullRequest.prepareWorktree', 'write'],
      ['scm.pullRequest.runStacked', 'danger'],
    ] as const;

    for (const [id, sideEffectClass] of expected) {
      const spec = getActionSpec(id);
      expect(spec.bindings?.rpcMethod).toBe(id);
      expect(spec.bindings?.sdkMethod).toBe(id);
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.surfaces.api).toBe(true);
      expect(spec.surfaces.mcp).toBe(true);
      expect(spec.surfaces.agent).toBe(true);
      expect(spec.surfaces.voice).toBe(
        id === 'scm.pullRequest.list' || id === 'scm.pullRequest.get' || id === 'scm.pullRequest.openOrReuse' || id === 'scm.pullRequest.checkout',
      );
      expect(spec.sideEffectClass).toBe(sideEffectClass);
    }

    expect(getActionSpec('scm.pullRequest.list').safety).toBe('safe');
    expect(getActionSpec('scm.pullRequest.openOrReuse').safety).toBe('danger');
    expect(getActionSpec('scm.pullRequest.runStacked').safety).toBe('danger');
  });

  it('keeps prepared review-workspace materialization plugin-only', () => {
    const spec = getActionSpec('scm.reviewWorkspace.materializePrepared');

    expect(spec.bindings?.sdkMethod).toBe(spec.id);
    expect(spec.surfaces.plugin).toBe(true);
    expect(spec.surfaces.api).toBe(false);
    expect(spec.surfaces.rpc).toBe(false);
    expect(isPluginProvenanceOnlyActionId(spec.id)).toBe(true);

    expect(spec.inputSchema.parse({
      cwd: '/repo',
      displayName: 'feature',
      sourceTip: {
        repository: {
          kind: 'github',
          deployment: 'https://github.com',
          repository: 'acme/repository',
        },
        cloneUrl: 'https://github.com/acme/repository.git',
        branch: 'feature',
        sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
        fetchRef: 'refs/heads/feature',
      },
      verification: { targetPath: '/repo/.happier/worktrees/feature' },
    })).toEqual(expect.objectContaining({
      verification: { targetPath: '/repo/.happier/worktrees/feature' },
    }));
    expect(spec.outputSchema.parse({
      success: true,
      verification: {
        targetPath: '/repo/.happier/worktrees/feature',
        sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
      },
    })).toEqual(expect.objectContaining({
      verification: expect.objectContaining({
        sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
      }),
    }));
  });

  it('projects SCM repository provisioning through RPC, SDK and automated request surfaces', () => {
    const expected: readonly [ActionId, 'read' | 'write' | 'external' | 'danger'][] = [
      ['scm.repository.clone', 'external'],
      ['scm.repository.init', 'write'],
      ['scm.repository.removeIndexLock', 'danger'],
      ['scm.hostingRepository.describePublishTargets', 'read'],
      ['scm.hostingRepository.publish', 'external'],
    ] as const;

    for (const [id, sideEffectClass] of expected) {
      const spec = getActionSpec(id);
      expect(spec.bindings?.rpcMethod).toBe(id);
      expect(spec.bindings?.sdkMethod).toBe(id);
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.surfaces.api).toBe(true);
      expect(spec.surfaces.mcp).toBe(true);
      expect(spec.surfaces.agent).toBe(true);
      expect(spec.surfaces.voice).toBe(false);
      expect(spec.sideEffectClass).toBe(sideEffectClass);
      expect(spec.outputSchema).toMatchObject({
        parse: expect.any(Function),
      });
    }

    expect(getActionSpec('scm.repository.clone').safety).toBe('danger');
    expect(getActionSpec('scm.repository.init').safety).toBe('danger');
    expect(getActionSpec('scm.repository.removeIndexLock').safety).toBe('danger');
    expect(getActionSpec('scm.hostingRepository.describePublishTargets').safety).toBe('safe');
    expect(getActionSpec('scm.hostingRepository.publish').safety).toBe('danger');
    expect(getActionSpec('scm.repository.removeIndexLock').inputHints?.fields)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: 'confirmed',
          required: true,
          widget: 'boolean',
        }),
      ]));
  });

  it('projects SCM diff-summary generation through its current client, voice, RPC and SDK surfaces', () => {
    const spec = getActionSpec('scm.diffSummary.generate' as ActionId);

    expect(spec.bindings?.rpcMethod).toBe('scm.diffSummary.generate');
    expect(spec.bindings?.sdkMethod).toBe('scm.diffSummary.generate');
    expect(spec.surfaces.rpc).toBe(true);
    expect(spec.surfaces.api).toBe(true);
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces.mcp).toBe(true);
    expect(spec.surfaces.voice).toBe(true);
    expect(spec.surfaces.agent).toBe(true);
    expect(spec.sideEffectClass).toBe('external');
    expect(spec.safety).toBe('safe');

    expect(spec.inputSchema.parse({
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' },
      checkpointReceiptId: 'checkpoint.diff_computed',
    })).toMatchObject({
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' },
      checkpointReceiptId: 'checkpoint.diff_computed',
    });

    expect(() => spec.inputSchema.parse({
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' },
    })).toThrow();

    expect(spec.outputSchema.parse({
      success: true,
      summaryMarkdown: 'Changed one file.',
      sourceKey: 'checkpoint:checkpoint.diff_computed',
      checkpointReceiptId: 'checkpoint.diff_computed',
      metadata: {
        source: { kind: 'turnCheckpoint' },
        sourceKey: 'checkpoint:checkpoint.diff_computed',
        checkpointReceiptId: 'checkpoint.diff_computed',
        contentConfidence: 'exact',
        attributionScope: 'unknown',
      },
      requestedOutputs: ['summary'],
      outputs: { summary: { state: 'partial', value: { summaryMarkdown: 'Changed one file.' } } },
    })).toMatchObject({
      success: true,
      summaryMarkdown: 'Changed one file.',
      sourceKey: 'checkpoint:checkpoint.diff_computed',
      outputs: { summary: { state: 'partial', value: { summaryMarkdown: 'Changed one file.' } } },
    });
  });

  it('classifies Agent-owned candidate deletion like its destructive external-session siblings', () => {
    const spec = getActionSpec('sessions.external.candidate.delete');

    // Deleting the Agent's own session record is destructive and irreversible
    // at the Agent, so it is `danger` and stays a machine-placed RPC route.
    expect(spec.safety).toBe('danger');
    expect(spec.sideEffectClass).toBe('danger');
    // The same reachable host route as its destructive sibling
    // `operation.discard` — including the Agent/MCP request surfaces. Destructive
    // execution still belongs to the canonical machine owner and approval policy.
    expect(spec.surfaces).toEqual({
      ...getActionSpec('sessions.external.operation.discard').surfaces,
      plugin: false,
    });
    expect(spec.surfaces).toMatchObject({ rpc: true, api: true, mcp: true, voice: false, cli: true, agent: true });
    // Host-synthesized Agent session lifecycle is deliberately outside the
    // External Sessions plugin contribution, which owns discovery and
    // transcripts only.
    expect(spec.surfaces.plugin).toBe(false);
    expect(isPluginSurfaceExcludedActionId('sessions.external.candidate.delete')).toBe(true);
    // The product confirmation is the surface's own destructive modal. Every
    // destructive external-session sibling (link.ensure, takeover,
    // operation.discard) carries the optional deferred approval, so a user who
    // already confirmed in the UI must not also face a required central
    // approval invented for this one Action.
    expect(spec.approval).toEqual({ result: 'optional', flow: 'deferred' });
    expect(spec.approval).toEqual(getActionSpec('sessions.external.operation.discard').approval);
  });

  it('projects external-session actions through canonical external-session RPC bindings and legacy direct-session aliases', () => {
    const expected: readonly [ActionId, string, string | null, string | null, 'read' | 'write' | 'danger', boolean][] = [
      ['sessions.external.candidates.list', RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST, RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST_LEGACY, 'sessions.external.listCandidates', 'read', true],
      ['sessions.external.candidate.delete', RPC_METHODS.DAEMON_EXTERNAL_SESSION_CANDIDATE_DELETE, RPC_METHODS.DAEMON_DIRECT_SESSION_CANDIDATE_DELETE_LEGACY, null, 'danger', true],
      ['sessions.external.link.ensure', RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE, RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE_LEGACY, null, 'write', true],
      ['sessions.external.follow', RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH, null, null, 'write', true],
      ['sessions.external.unfollow', RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH, null, null, 'write', true],
      ['sessions.external.status.get', RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET_LEGACY, null, 'read', true],
      ['sessions.external.transcript.page', RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE, RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_PAGE_LEGACY, 'sessions.external.pageTranscript', 'read', true],
      ['sessions.external.transcript.readAfter', RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER, RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER_LEGACY, 'sessions.external.readAfterTranscript', 'read', true],
      ['sessions.external.takeover', RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER, RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_LEGACY, 'sessions.external.takeover.execute', 'danger', false],
    ];

    for (const [id, rpcMethod, legacyRpcMethod, sdkMethod, sideEffectClass, api] of expected) {
      const spec = getActionSpec(id);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
      if (legacyRpcMethod) {
        expect(spec.bindings?.rpcMethodAliases).toContain(legacyRpcMethod);
      } else {
        expect(spec.bindings?.rpcMethodAliases).toBeUndefined();
      }
      expect(spec.bindings?.sdkMethod ?? null).toBe(sdkMethod);
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.surfaces.api).toBe(api);
      const automated = ['sessions.external.candidates.list', 'sessions.external.candidate.delete', 'sessions.external.link.ensure', 'sessions.external.transcript.page', 'sessions.external.transcript.readAfter', 'sessions.external.status.get'].includes(id);
      expect(spec.surfaces.mcp).toBe(automated);
      expect(spec.surfaces.agent).toBe(automated);
      expect(spec.surfaces.voice).toBe(false);
      expect(spec.sideEffectClass).toBe(sideEffectClass);
    }

    const backgroundFollow = getActionSpec('sessions.external.backgroundFollow.set');
    expect(backgroundFollow.bindings?.rpcMethod).toBe(
      RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET,
    );
    expect(backgroundFollow.bindings?.rpcMethodAliases).toBeUndefined();
    expect(backgroundFollow.surfaces.rpc).toBe(true);
    expect(backgroundFollow.surfaces.api).toBe(true);
    expect(backgroundFollow.sideEffectClass).toBe('write');

    const takeover = getActionSpec('sessions.external.takeover');
    expect(takeover.bindings?.rpcMethodAliases).toEqual([
      RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_LEGACY,
      RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST_LEGACY,
    ]);
  });

  it('projects operation actions without inventing compatibility aliases or a second takeover owner', () => {
    const expected: readonly [ActionId, string, 'read' | 'write' | 'danger'][] = [
      ['sessions.external.materialize.start', RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, 'write'],
      ['sessions.external.takeover.start', RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, 'danger'],
      ['sessions.external.operation.status.get', RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_STATUS_GET, 'read'],
      ['sessions.external.operation.cancel', RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_CANCEL, 'write'],
      ['sessions.external.operation.resume', RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME, 'write'],
      ['sessions.external.operation.retry', RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RETRY, 'write'],
      ['sessions.external.operation.discard', RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_DISCARD, 'danger'],
    ];

    for (const [id, rpcMethod, sideEffectClass] of expected) {
      const spec = getActionSpec(id);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
      expect(spec.bindings?.rpcMethodAliases).toBeUndefined();
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.surfaces.api).toBe(true);
      expect(spec.surfaces.cli).toBe(true);
      // Raw durable takeover Start is not a plugin-discoverable workflow:
      // SessionsService.external.takeover privately delegates to it.
      expect(spec.surfaces.plugin).toBe(id !== 'sessions.external.takeover.start');
      expect(spec.sideEffectClass).toBe(sideEffectClass);
    }

    const takeoverStart = getActionSpec('sessions.external.takeover.start');
    const intent = { request: { v: 1, idempotencyKey: 'takeover-1', sessionId: 'session-1', plan: 'takeover',
      targetStorageMode: 'persisted', targetDirectory: '/workspace', targetRuntimeMode: 'terminal' } };
    const source = { machineId: 'machine-1', remoteSessionId: 'remote-1', linkGeneration: '7',
      qualifiedIdentity: { v: 1, agent: { pluginId: 'example.agent', localId: 'example' },
        source: { kind: 'jsonl', contractVersion: 1 } } };
    expect(takeoverStart.inputSchema.safeParse(intent).success).toBe(true);
    expect(takeoverStart.inputSchema.safeParse({ request: { ...intent.request, source } }).success).toBe(false);
    expect(takeoverStart.surfaceBindings?.rpc?.inputSchema.safeParse({ request: { ...intent.request, source } }).success).toBe(true);
    expect(takeoverStart.outputSchema.safeParse({ ok: true, progress: {} }).success).toBe(false);
    expect(takeoverStart.surfaceBindings?.rpc?.decodeInput).toBeDefined();
    expect(takeoverStart.surfaceBindings?.rpc?.encodeOutput).toBeDefined();

    expect(getActionSpec('sessions.external.takeover').bindings?.rpcMethod).toBe(
      RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER,
    );
  });

  it('binds non-external transcript RPC wire methods to ActionSpec rows', () => {
    const expectedBindings = new Map([
      ['session.log.tail', RPC_METHODS.SESSION_LOG_TAIL],
      ['transcript.page', RPC_METHODS.TRANSCRIPT_PAGE],
      ['transcript.readAfter', RPC_METHODS.TRANSCRIPT_READ_AFTER],
      ['transcript.follow', RPC_METHODS.TRANSCRIPT_FOLLOW],
      ['transcript.unfollow', RPC_METHODS.TRANSCRIPT_UNFOLLOW],
      ['transcript.import', RPC_METHODS.TRANSCRIPT_IMPORT],
      ['transcript.search', RPC_METHODS.TRANSCRIPT_SEARCH],
    ]);

    for (const [actionId, rpcMethod] of expectedBindings) {
      const spec = getActionSpec(actionId as ActionId);

      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
      expect(spec.surfaces.api).toBe(true);
      expect(spec.surfaces.mcp).toBe(false);
      expect(spec.surfaces.voice).toBe(false);
    }
  });

  it('keeps transcript action schemas bounded by cursor, offset, count, and query inputs', () => {
    expect(getActionSpec('session.log.tail' as ActionId).inputSchema.parse({
      path: '/tmp/session.log',
      maxBytes: 4096,
      offset: 12,
    })).toMatchObject({ maxBytes: 4096, offset: 12 });

    expect(getActionSpec('transcript.page' as ActionId).inputSchema.parse({
      sessionId: 'session-1',
      cursor: 'cursor-1',
      maxBytes: 4096,
      maxItems: 25,
    })).toMatchObject({ sessionId: 'session-1', cursor: 'cursor-1', maxItems: 25 });

    expect(getActionSpec('transcript.readAfter' as ActionId).inputSchema.parse({
      sessionId: 'session-1',
      cursor: 'cursor-1',
      maxBytes: 4096,
      maxItems: 25,
    })).toMatchObject({ cursor: 'cursor-1', maxItems: 25 });

    expect(getActionSpec('transcript.follow' as ActionId).inputSchema.parse({
      sessionId: 'session-1',
      cursor: 'tail',
      leaseId: 'lease-1',
      maxBytes: 4096,
      maxItems: 25,
    })).toMatchObject({ leaseId: 'lease-1', cursor: 'tail' });

    expect(getActionSpec('transcript.import' as ActionId).inputSchema.parse({
      sessionId: 'session-1',
      importId: 'import-operation-1',
      items: [{ id: 'item-1', role: 'user', content: { t: 'plain', v: { text: 'hello' } } }],
      maxItems: 1,
    })).toMatchObject({ sessionId: 'session-1', importId: 'import-operation-1', maxItems: 1 });

    expect(getActionSpec('transcript.search' as ActionId).inputSchema.parse({
      sessionId: 'session-1',
      query: 'permission',
      cursor: 'cursor-1',
      maxItems: 10,
    })).toMatchObject({ query: 'permission', cursor: 'cursor-1' });

    expect(() => getActionSpec('transcript.search' as ActionId).inputSchema.parse({
      sessionId: 'session-1',
      query: '',
    })).toThrow();
  });

  it('defines transcript unfollow as a strict safe write at the canonical Session owner', () => {
    const spec = getActionSpec('transcript.unfollow' as ActionId);

    expect(spec.safety).toBe('safe');
    expect(spec.sideEffectClass).toBe('write');
    expect(spec.executionPlacement).toBe('session');
    expect(spec.inputSchema.parse({ leaseId: 'lease-1' })).toEqual({ leaseId: 'lease-1' });
    expect(spec.inputSchema.parse({ sessionId: 'session-1', leaseId: 'lease-1' })).toEqual({
      sessionId: 'session-1',
      leaseId: 'lease-1',
    });
    expect(() => spec.inputSchema.parse({ leaseId: 'lease-1', unexpected: true })).toThrow();
    expect(spec.outputSchema?.parse({ ok: true, released: true })).toEqual({ ok: true, released: true });
    expect(() => spec.outputSchema?.parse({ ok: true, released: true, unexpected: true })).toThrow();
  });

  it('accepts explicit execution.run.list filter fields in the action schema', () => {
    const spec = getActionSpec('execution.run.list');

    expect(
      spec.inputSchema.parse({
        sessionId: 'session_1',
        backendId: 'claude',
        status: 'running',
        limit: 5,
      }),
    ).toEqual({
      sessionId: 'session_1',
      backendId: 'claude',
      status: 'running',
      limit: 5,
    });
  });

  it('projects public execution-run actions through session RPC bindings', () => {
    const expected: readonly [ActionId, string, 'read' | 'write'][] = [
      ['execution.run.start', SESSION_RPC_METHODS.EXECUTION_RUN_START, 'write'],
      ['execution.run.list', SESSION_RPC_METHODS.EXECUTION_RUN_LIST, 'read'],
      ['execution.run.get', SESSION_RPC_METHODS.EXECUTION_RUN_GET, 'read'],
      ['execution.run.wait', SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, 'read'],
      ['execution.run.send', SESSION_RPC_METHODS.EXECUTION_RUN_SEND, 'write'],
      ['execution.run.ensure', SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, 'write'],
      ['execution.run.ensure_or_start', SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START, 'write'],
      ['execution.run.stream.start', SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START, 'write'],
      ['execution.run.stream.read', SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ, 'read'],
      ['execution.run.stream.cancel', SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL, 'write'],
      ['execution.run.stop', SESSION_RPC_METHODS.EXECUTION_RUN_STOP, 'write'],
      ['execution.run.action', SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, 'write'],
    ];

    for (const [id, rpcMethod, sideEffectClass] of expected) {
      const spec = getActionSpec(id);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.sideEffectClass).toBe(sideEffectClass);
    }

    expect(getActionSpec('execution.run.ensure_or_start').bindings?.rpcMethodAliases).toEqual([
      SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1,
    ]);
  });

  it('uses canonical execution-run response DTOs for the plugin Action projection', () => {
    expect(getActionSpec('execution.run.start').outputSchema).toBe(ExecutionRunStartResponseSchema);
    expect(getActionSpec('execution.run.list').outputSchema).toBe(ExecutionRunListResponseSchema);
    expect(getActionSpec('execution.run.get').outputSchema).toBe(ExecutionRunGetResponseSchema);
    expect(getActionSpec('execution.run.send').outputSchema).toBe(ExecutionRunSendResponseSchema);
    expect(getActionSpec('execution.run.stop').outputSchema).toBe(ExecutionRunStopResponseSchema);
    const streamingCases = [
      ['execution.run.stream.start', ExecutionRunTurnStreamStartResponseSchema],
      ['execution.run.stream.read', ExecutionRunTurnStreamReadResponseSchema],
      ['execution.run.stream.cancel', ExecutionRunTurnStreamCancelResponseSchema],
    ] as const;
    for (const [actionId, canonicalSchema] of streamingCases) {
      const projectedSchema = getActionSpec(actionId).outputSchema;
      expect(projectedSchema, actionId).toBeInstanceOf(z.ZodMiniLazy);
      if (!(projectedSchema instanceof z.ZodMiniLazy)) throw new Error(`${actionId} must remain cycle-safe`);
      expect(projectedSchema._zod.innerType, actionId).toBe(canonicalSchema);
    }
  });

  it('uses closed Action-definition DTOs for Action discovery results', () => {
    const summary = serializeActionSpec(getActionSpec('session.list'));
    const definition = actionSpecToActionDefinitionV1(getActionSpec('session.list'));

    expect(getActionSpec('action.spec.search').outputSchema.safeParse({
      actionSpecs: [summary],
      unexpected: true,
    }).success).toBe(false);
    expect(getActionSpec('action.spec.get').outputSchema.safeParse({
      actionSpec: definition,
      unexpected: true,
    }).success).toBe(false);
    expect(getActionSpec('action.spec.search').outputSchema.safeParse({
      actionSpecs: [{ ...summary, unexpected: true }],
    }).success).toBe(false);
    expect(getActionSpec('action.spec.search').outputSchema.safeParse({
      actionSpecs: [{ ...summary, slash: { tokens: ['/actions'], unexpected: true } }],
    }).success).toBe(false);
    expect(getActionSpec('action.spec.search').outputSchema.safeParse({
      actionSpecs: [{ ...summary, bindings: { mcpToolName: 'actions_list', unexpected: true } }],
    }).success).toBe(false);
    expect(getActionSpec('action.spec.get').outputSchema.safeParse({
      actionSpec: {
        ...definition,
        execution: {
          handler: { target: 'host', unexpected: true },
        },
      },
    }).success).toBe(false);
    expect(getActionSpec('action.spec.get').outputSchema.safeParse({
      actionSpec: {
        ...definition,
        execution: {
          handler: 'actions.get',
          unexpected: true,
        },
      },
    }).success).toBe(false);
  });

  it('admits machineId as a named agents.backends.list input field', () => {
    const spec = getActionSpec('agents.backends.list');

    expect(spec.inputSchema.parse({
      machineId: 'machine-1',
      limit: 10,
    })).toMatchObject({
      machineId: 'machine-1',
      limit: 10,
    });
  });

  it('rejects a non-string agents.backends.list machineId instead of trusting passthrough', () => {
    const spec = getActionSpec('agents.backends.list');

    expect(() => spec.inputSchema.parse({ machineId: '' })).toThrow();
    expect(() => spec.inputSchema.parse({ machineId: 7 })).toThrow();
  });

  it('requires backendTargetKey when listing models for customAcp', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        agentId: 'customAcp',
        machineId: 'machine-1',
      }),
    ).toThrow();
  });

  it('requires backendTargetKey when listing models for a legacy configured ACP flavor carrier', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        agentId: 'acp:review-bot',
        machineId: 'machine-1',
      }),
    ).toThrow();
  });

  it('requires backendTargetKey when listing models for a nested customAcp configured ACP placeholder', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        agentId: 'acp:customAcp',
        machineId: 'machine-1',
      }),
    ).toThrow();
  });

  it('accepts a matching legacy configured ACP flavor carrier when listing models with a canonical configured backendTargetKey', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        agentId: 'acp:review-bot',
        backendTargetKey: 'backend:review-bot:configured:review-bot',
        machineId: 'machine-1',
      }),
    ).not.toThrow();
  });

  it('rejects mismatched agentId and backendTargetKey when listing models', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        agentId: 'claude',
        backendTargetKey: 'agent:codex',
        machineId: 'machine-1',
      }),
    ).toThrow();
  });

  it('rejects agent:customAcp as a backendTargetKey when listing models', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        backendTargetKey: 'agent:customAcp',
        machineId: 'machine-1',
      }),
    ).toThrow();
  });

  it('admits canonical agents.models.list selection and refuses unknown input fields', () => {
    const spec = getActionSpec('agents.models.list');
    const input = {
      backendTargetKey: 'backend:codex',
      machineId: 'machine-1',
      limit: 10,
    };
    expect(spec.inputSchema.parse(input)).toEqual(input);
    expect(spec.inputSchema.safeParse({ ...input, providerTraceId: 'preview-field' }).success).toBe(false);
  });

  it('accepts a canonical plugin backendTargetKey with an explicit runtime carrier when listing models', () => {
    const spec = getActionSpec('agents.models.list');

    expect(() =>
      spec.inputSchema.parse({
        agentId: 'claude',
        backendTargetKey: 'backend:plugin-review-bot',
        machineId: 'machine-1',
      }),
    ).not.toThrow();
  });

  it('registers both friendly and namespaced slash aliases for review.start', () => {
    const spec = getActionSpec('review.start');
    expect(spec.slash?.tokens).toEqual(['/review', '/h.review', '/qa']);
  });

  it('keeps review.start input hints engine-generic', () => {
    const spec = getActionSpec('review.start');
    const fieldPaths = spec.inputHints?.fields.map((field) => field.path) ?? [];

    expect(fieldPaths.filter((path) => path.startsWith('engines.'))).toEqual([]);
  });

  it('exposes execution.run.start for cli and external mcp surfaces', () => {
    const spec = getActionSpec('execution.run.start' as any);
    expect(spec.surfaces.cli).toBe(true);
    expect(spec.surfaces.mcp).toBe(true);
  });

  it('exposes execution.run.wait for cli and external mcp surfaces', () => {
    const spec = getActionSpec('execution.run.wait' as any);
    expect(spec.surfaces.cli).toBe(true);
    expect(spec.surfaces.mcp).toBe(true);
    expect(spec.surfaces.rpc).toBe(true);
    expect(spec.bindings?.rpcMethod).toBe(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT);
    expect(spec.bindings?.mcpToolName).toBe('execution_run_wait');
    expect(spec.inputSchema.parse({ sessionId: 'session_1', runId: 'run_1' })).toEqual({
      sessionId: 'session_1',
      runId: 'run_1',
    });
    expect(spec.inputSchema.parse({ sessionId: 'session_1', runId: 'run_1', timeoutSeconds: 7_200 })).toEqual({
      sessionId: 'session_1',
      runId: 'run_1',
      timeoutSeconds: 7_200,
    });
  });

  it('exposes session.spawn_new as an MCP tool', () => {
    const spec = getActionSpec('session.spawn_new');
    expect(spec.surfaces.mcp).toBe(true);
    expect(spec.bindings?.mcpToolName).toBe('session_spawn_new');
  });

  it('treats default as a reset sentinel only when no provider connection is selected', () => {
    const spec = getActionSpec('session.model.set');
    expect(spec.inputSchema.safeParse({
      sessionId: 'session-1',
      modelId: 'default',
      providerConnectionId: 'pc_work',
    }).success).toBe(true);
    expect(spec.inputSchema.safeParse({
      sessionId: 'session-1',
      modelId: 'default',
    }).success).toBe(true);
    expect(spec.inputSchema.safeParse({
      sessionId: 'session-1',
      modelId: 'provider-model',
      providerConnectionId: 'pc_work',
    }).success).toBe(true);
  });

  const canonicalSessionSpawnInput = {
    creationKey: 'manual:attempt-7',
    executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
    directory: { kind: 'path', path: '/tmp/project' },
    organizationPlacement: { sectionId: null, tagIds: [] },
    agentTarget: {
      kind: 'agent',
      identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
    },
  } as const;

  it('accepts the exact canonical Session creation contract', () => {
    const spec = getActionSpec('session.spawn_new');

    expect(spec.inputSchema.parse(canonicalSessionSpawnInput)).toEqual(canonicalSessionSpawnInput);
  });

  it('projects canonical Session spawn placement into its public API request exactly once', () => {
    const projection = projectSessionSpawnNewApiRequest(canonicalSessionSpawnInput);

    expect(projection).toEqual({
      input: {
        creationKey: 'manual:attempt-7',
        executionTarget: canonicalSessionSpawnInput.executionTarget,
        directory: { kind: 'path', path: '/tmp/project' },
        organizationPlacement: { sectionId: null, tagIds: [] },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
        },
      },
      target: { kind: 'machine', machineId: 'machine-1' },
    });
    expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.spawn_new'].safeParse(projection.input).success).toBe(true);
    expect(getActionSpec('session.spawn_new').inputSchema.safeParse(projection.input).success).toBe(true);
    const bound = getActionSpec('session.spawn_new').surfaceBindings?.api?.bindInput?.({
      ...projection.input, executionTarget: { serverId: 'other-home', machineId: 'other-machine' },
    }, { actionId: 'session.spawn_new', surface: 'api', caller: { kind: 'host' },
      serverId: canonicalSessionSpawnInput.executionTarget.serverId, externalActionTarget: projection.target });
    expect(bound).toEqual(canonicalSessionSpawnInput);
  });
  it('keeps generic API creation terminal before its strict predecessor daemon reader', () => {
    // The generic API sender has no selected-target capability observation.
    // Its shared projection, used by UI and CLI API transports, owns withholding
    // the ordinary transport's optional observation preference.
    const { organizationPlacement: _placement, ...input } = canonicalSessionSpawnInput;
    const observed = { ...input, observeSessionCommit: true };
    expect(getActionSpec('session.spawn_new').inputSchema.parse(observed)).toMatchObject({ observeSessionCommit: true });
    const projection = projectSessionSpawnNewApiRequest(observed);
    expect(projection.input).not.toHaveProperty('observeSessionCommit');
    expect(preObservationSpawnInput.parse({ ...projection.input, executionTarget: input.executionTarget })).toEqual(input);
    expect(PUBLIC_ACTION_INPUT_SCHEMAS['session.spawn_new'].safeParse({ ...projection.input, observeSessionCommit: true }).success)
      .toBe(false);
  });

  it('accepts a structured provider-bound model selection without flat model carriers', () => {
    const spec = getActionSpec('session.spawn_new');

    expect(spec.inputSchema.safeParse({
      ...canonicalSessionSpawnInput,
      modelSelection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'backend:codex',
          providerConnectionId: 'pc_work',
          modelId: 'provider-model',
        },
      },
    }).success).toBe(true);
  });

  it.each([
    ['flat Agent id', { agentId: 'codex' }],
    ['flat backend target key', { backendTargetKey: 'backend:codex' }],
    ['flat model selection', { modelId: 'provider-model', providerConnectionId: 'pc_work' }],
    ['legacy backend transport', { backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } }],
    ['legacy runtime carrier', { runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} } }],
    ['flat machine target', { machineId: 'machine-2' }],
    ['legacy path', { path: '/other/project' }],
    ['host assertion', { host: 'machine-1.local' }],
  ] as const)('rejects retired Session spawn ingress: %s', (_label, legacyField) => {
    const spec = getActionSpec('session.spawn_new');

    expect(spec.inputSchema.safeParse({ ...canonicalSessionSpawnInput, ...legacyField }).success).toBe(false);
  });

  it('leaves an omitted Session directory to the creation owner and refuses an unknown kind', () => {
    const schema = getActionSpec('session.spawn_new').inputSchema;
    expect(schema.safeParse({ ...canonicalSessionSpawnInput, directory: undefined }).success).toBe(true);
    expect(schema.safeParse({ ...canonicalSessionSpawnInput, directory: { kind: 'path' } }).success).toBe(false);
  });

  it.each([
    ['execution target', { ...canonicalSessionSpawnInput, executionTarget: undefined }],
    ['Agent target', { ...canonicalSessionSpawnInput, agentTarget: undefined }],
  ] as const)('preserves an omitted %s for creation-default resolution', (_label, input) => {
    const parsed = getActionSpec('session.spawn_new').inputSchema.parse(input);
    expect(parsed).toEqual(input);
  });

  it('advertises dynamic option sources for rich session.spawn_new fields', () => {
    const spec = getActionSpec('session.spawn_new');
    const fieldsByPath = new Map((spec.inputHints?.fields ?? []).map((field) => [field.path, field]));

    expect(fieldsByPath.get('agentTarget')).toMatchObject({
      optionsSourceId: 'agents.backends.enabled',
    });
    expect(fieldsByPath.get('modelSelection')).toMatchObject({
      optionsSourceId: 'agents.models.available',
    });
    expect(fieldsByPath.get('agentModeId')).toMatchObject({
      optionsSourceId: 'agents.session_modes.available',
    });
    expect(fieldsByPath.get('configuration')).toMatchObject({
      optionsSourceId: 'agents.config_options.available',
    });
    expect(fieldsByPath.get('directory')).toMatchObject({
      widget: 'json',
      required: true,
      optionsSourceId: 'sessions.spawn.paths.recent',
    });
    expect(fieldsByPath.get('executionTarget.machineId')).toMatchObject({
      optionsSourceId: 'sessions.spawn.machines.available',
    });
    expect(fieldsByPath.get('executionTarget.serverId')).toMatchObject({
      optionsSourceId: 'sessions.spawn.servers.available',
    });
    // A person picks a saved Preset by name in both starts, never by typing an id.
    const presetPicker = { title: 'Preset', widget: 'select', optionsSourceId: 'sessions.spawn.profiles.available' };
    expect(fieldsByPath.get('profileId')).toMatchObject(presetPicker);
    expect(getActionSpec('subagents.delegate.start').inputHints?.fields.find(field => field.path === 'launchProfileId'))
      .toMatchObject(presetPicker);
    expect(fieldsByPath.get('connectedServices')).toMatchObject({
      optionsSourceId: 'sessions.spawn.connected_services.available',
    });
    expect(fieldsByPath.get('capabilitySelection')).toMatchObject({
      optionsSourceId: 'sessions.spawn.capabilities.preview',
    });
    expect(fieldsByPath.has('backendTargetKey')).toBe(false);
    expect(fieldsByPath.has('modelId')).toBe(false);
    expect(fieldsByPath.has('path')).toBe(false);
    expect(fieldsByPath.has('directory.path')).toBe(false);
    expect(fieldsByPath.has('machineId')).toBe(false);
    expect(ActionInputHintsSchema.safeParse(spec.inputHints).success).toBe(true);
    expect(ActionInputHintsSchema.safeParse(spec.surfaceBindings?.api?.inputHints).success).toBe(true);
  });

  it.each([
    'paths.list_recent',
    'machines.list',
    'servers.list',
    'agents.config_options.list',
    'agents.session_modes.list',
    'sessions.spawn.profiles.list',
    'sessions.spawn.connected_services.list',
    'sessions.spawn.mcp_servers.preview',
  ] as const)('surfaces %s for agent spawn option discovery', (actionId) => {
    const spec = getActionSpec(actionId as any);
    expect(spec.surfaces.agent).toBe(true);
  });

  it('does not expose legacy voice_mediator intent in ExecutionRunIntentSchema', () => {
    expect(ExecutionRunIntentSchema.safeParse('voice_agent').success).toBe(true);
    expect(ExecutionRunIntentSchema.safeParse('voice_mediator').success).toBe(false);
  });

  it('binds global voice reset to resetGlobalVoiceAgent', () => {
    const spec = getActionSpec('ui.voice_global.reset');
    expect(spec.bindings?.voiceClientToolName).toBe('resetGlobalVoiceAgent');
  });

  it('binds voice teleport to teleportVoiceAgentToSessionRoot', () => {
    const spec = getActionSpec('ui.voice_agent.teleport');
    expect(spec.bindings?.voiceClientToolName).toBe('teleportVoiceAgentToSessionRoot');
    expect(spec.surfaces.voice).toBe(true);
    expect(spec.surfaces.voice).toBe(true);
  });

  it('exposes memory action specs', () => {
    const spec = getActionSpec('memory.search');
    expect(spec.id).toBe('memory.search');
    expect(spec.surfaces.voice).toBe(true);
  });

  it('exposes session fork action spec', () => {
    const spec = getActionSpec('session.fork');
    expect(spec.id).toBe('session.fork');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces).toMatchObject({ agent: true, mcp: true, cli: true });
    expect(spec.requiredAuthority).toBe('account_automation');
    expect(spec.bindings?.mcpToolName).toBe('session_fork');
    expect(spec.cli?.commands).toContainEqual({ path: ['session', 'fork'], positionals: ['sessionId'], visibility: 'canonical' });
    expect(spec.inputSchema.safeParse({ sessionId: 'parent', strategy: 'native', forkPoint: { type: 'seq', upToSeqInclusive: 12 } }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ sessionId: 'parent', strategy: 'unrecognized' }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ sessionId: 'parent', forkPoint: { type: 'seq', upToSeqInclusive: -1 } }).success).toBe(false);
    expect(spec.placements).toContain('session_action_menu');
  });

  it('exposes session rollback action spec', () => {
    const spec = getActionSpec('session.rollback' as any);
    expect(spec.id).toBe('session.rollback');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces.rpc).toBe(true);
    expect(spec.placements).toEqual([]);

    const target = { type: 'before_user_message', userMessageSeq: 12 };
    const legacy = { ok: true, target };
    const partial = { ...legacy, effects: {
      restoredScopes: ['conversation'],
      failedScopes: [{ scope: 'workspace', code: 'vendor_workspace_restore_failed' }],
    } };
    expect(spec.outputSchema?.parse(legacy)).toEqual(legacy);
    expect(spec.outputSchema?.parse(partial)).toEqual(partial);
    expect(spec.outputSchema?.safeParse({ ...legacy, effects: { restoredScopes: ['unknown'] } }).success).toBe(false);
    expect(serializeActionSpec(spec).outputSchema).toEqual(expect.objectContaining({ anyOf: expect.arrayContaining([
      expect.objectContaining({ properties: expect.objectContaining({ effects: expect.any(Object) }) }),
    ]) }));
  });

  it('exposes checkpoint code rollback through RPC without raw menu placement', () => {
    const spec = getActionSpec('session.checkpoint_code_rollback' as any);

    expect(spec.id).toBe('session.checkpoint_code_rollback');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces.rpc).toBe(true);
    expect(spec.placements).toEqual([]);
    expect(spec.safety).toBe('danger');
    expect(spec.bindings?.rpcMethod).toBe('session.checkpointCodeRollback');
    expect(spec.inputSchema.safeParse({
      v: 1,
      sessionId: 'session-1',
      turnId: 'turn-1',
      cwd: '/repo',
      codeMode: 'code_only_without_stash',
      backupMode: 'happier_checkpoint_only',
      expectedStartRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-start/turn-1',
      expectedFinalRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-final/turn-1',
      codeOnlyTranscriptDivergenceConfirmed: true,
    }).success).toBe(true);
    expect(spec.inputSchema.safeParse({
      v: 1,
      sessionId: 'session-1',
      turnId: 'turn-1',
      cwd: '/repo',
      codeMode: 'conversation_and_code_without_stash',
      backupMode: 'happier_checkpoint_only',
      expectedStartRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-start/turn-1',
      expectedFinalRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-final/turn-1',
    }).success).toBe(false);
  });

  it('declares terminal composer clear as a confirmed destructive session-control action', () => {
    const spec = getActionSpec('session.terminalComposer.clear');

    expect(spec.inputSchema).toBe((protocol as any).SessionTerminalComposerClearRequestV1Schema);
    expect(spec.outputSchema).toBe((protocol as any).SessionTerminalComposerClearResultV1Schema);
    expect(spec.bindings?.rpcMethod).toBe((SESSION_RPC_METHODS as any).SESSION_TERMINAL_COMPOSER_CLEAR);
    expect(spec.bindings?.mcpToolName).toBe('session_terminal_composer_clear');
    expect(spec.safety).toBe('danger');
    expect(spec.sideEffectClass).toBe('danger');
    expect(spec.approval.result).toBe('required');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.surfaces.agent).toBe(true);
    expect(spec.surfaces.mcp).toBe(true);
    expect(listActionSpecsForCatalogSurface({ surface: 'agent' }).some(candidate => candidate.id === spec.id)).toBe(true);
    expect(spec.surfaces.cli).toBe(true);
    expect(spec.surfaces.rpc).toBe(true);
    expect(spec.placements).toEqual(['pending_messages']);
    expect(spec.inputHints?.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'sessionId', required: true }),
      expect.objectContaining({ path: 'expectedStateAtMs' }),
    ]));
  });

  it.each([
    'session.terminalComposer.clear',
    'session.pendingInput.interruptAndRun',
    'session.rollback',
    'session.checkpoint_code_rollback',
    'plugin.webhook.delivery.movePending',
    'workspace.sync.relationship.create',
  ] as const)('offers coordination UI capabilities with user-changeable approval defaults: %s', actionId => {
    const spec = getActionSpec(actionId);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(listActionSpecsForCatalogSurface({ surface }).some(candidate => candidate.id === actionId)).toBe(true);
      const context = { surface, authority: 'account_automation', actionCaller: { kind: 'host' } } as const;
      expect(resolveActionApprovalRouting({ actionId, spec, context,
        settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, context,
        settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } }) }).required).toBe(false);
    }
  });

  it('declares exact contextual defaults without inferring identifier semantics from field names', () => {
    expect(getActionContextualDefaults('session.terminalComposer.clear')).toEqual({
      sessionId: 'current_session',
    });
    expect(getActionContextualDefaults('review.start')).toEqual({ sessionId: 'current_session' });
    expect(getActionContextualDefaults('memory.search')).toEqual({
      machineId: 'current_session_machine',
    });
    expect(getActionContextualDefaults('memory.get_window')).toEqual({
      machineId: 'current_session_machine',
    });
    expect(getActionContextualDefaults('session.list')).toBeNull();
    expect(getActionContextualDefaults('not.real.action')).toBeNull();
  });

  it('exposes session open action spec', () => {
    const spec = getActionSpec('session.open');
    expect(spec.id).toBe('session.open');
    expect(spec.surfaces.ui).toBe(true);
    expect(spec.placements).toContain('command_palette');
    expect(spec.placements).toContain('session_info');
  });

  it('preserves rich resume intent only for its exact headless Session address', () => {
    const schema = getActionSpec('session.open').inputSchema;
    const resumeRequest = { type: 'resume-session', sessionId: 'session-1', directory: '/repo',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, resume: 'native-session',
      environmentVariables: { PROJECT: 'workspace' }, permissionMode: 'read-only', permissionModeUpdatedAt: 2,
      connectedServices: null, accountSettingsVersionHint: 4, initialTranscriptAfterSeq: 19,
      initialGoal: { objective: 'Finish the task', tokenBudget: 100 }, spawnNonce: 'resume-attempt' };
    const input = { sessionId: 'session-1', serverId: 'home', intent: 'resume', resumeRequest };
    expect(schema.parse(input)).toEqual(input);
    for (const invalid of [
      { ...input, sessionId: 'another-session' },
      { ...input, intent: undefined },
      { ...input, tabId: 'tab' },
      { ...input, resumeRequest: { ...resumeRequest, requesterSessionBootstrap: {} } },
      { ...input, resumeRequest: { ...resumeRequest, machineAdmission: {} } },
    ]) expect(schema.safeParse(invalid).success).toBe(false);
  });

  it('keeps daemon-owned workspace endpoint identity out of the public handoff input', () => {
    const inputSchema = PUBLIC_ACTION_INPUT_SCHEMAS['session.handoff'];
    const declaredKeys = Object.keys((inputSchema as unknown as { shape: Record<string, unknown> }).shape);

    expect(declaredKeys).toEqual([
      'sessionId',
      'targetMachineId',
      'targetPath',
      'targetSessionStorageMode',
      'stateTransfer',
      'workspaceAction',
    ]);
  });

  it('binds session lifecycle RPC wire methods to ActionSpec rows', () => {
    const expectedBindings = new Map([
      ['session.stop', 'stop-session'],
      ['session.fork', 'session.fork'],
      ['session.continue_with_replay', 'session.continueWithReplay'],
      ['session.rollback', 'session.rollback'],
      ['session.checkpoint_code_rollback', 'session.checkpointCodeRollback'],
      ['session.handoff', RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3],
      ['session.handoff.prepare_target', RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3],
      ['session.handoff.prepare_target.resume', RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESUME_V3],
      ['session.handoff.prepare_target_result.get', RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3],
      ['session.handoff.commit', RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3],
      ['session.handoff.abort', RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3],
      ['session.handoff.status.get', RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET_V3],
      ['session.spawn_new', RPC_METHODS.SESSION_SPAWN_NEW],
    ]);

    for (const [actionId, rpcMethod] of expectedBindings) {
      const spec = getActionSpec(actionId as any);

      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
    }

    expect(getActionSpec('session.spawn_new').surfaceBindings?.rpc).toBeDefined();
    expect(getActionSpec('session.handoff').bindings?.rpcMethodAliases).toEqual([
      RPC_METHODS.DAEMON_SESSION_HANDOFF_START,
    ]);
    expect(getActionSpec('session.handoff.prepare_target.resume').bindings?.rpcMethodAliases).toBeUndefined();
  });

  it('binds prepare-target result-get output to its bounded shared response schema', () => {
    const spec = getActionSpec('session.handoff.prepare_target_result.get' as ActionId);

    expect(spec.outputSchema).toBe(protocol.SessionHandoffPrepareTargetResultGetResponseSchema);
    expect(spec.outputSchema.parse({
      ok: false,
      errorCode: 'target_identity_conflict',
      error: 'The native handoff target conflicts with the exported session identity',
    })).toEqual({
      ok: false,
      errorCode: 'target_identity_conflict',
      error: 'The native handoff target conflicts with the exported session identity',
    });
    expect(spec.outputSchema.safeParse({
      ok: false,
      errorCode: 'target_import_failed',
      error: 'generic failure must not enter this bounded seam',
    }).success).toBe(false);
    expect(spec.outputSchema.parse({
      ok: false,
      errorCode: 'not_found',
    })).toEqual({
      ok: false,
      errorCode: 'not_found',
    });
    expect(spec.outputSchema.parse({
      ok: false,
      errorCode: 'awaiting_recovery',
      error: 'Prepare-target job is awaiting_recovery',
    })).toEqual({
      ok: false,
      errorCode: 'awaiting_recovery',
      error: 'Prepare-target job is awaiting_recovery',
    });
  });

  it('binds session permission RPC wire methods to existing ActionSpec rows', () => {
    const expectedBindings = new Map([
      ['session.permission.respond', 'session.permission.respond'],
      ['session.user_action.answer', 'session.user_action.answer'],
      ['session.permission_mode.set', 'session.permission_mode.set'],
    ]);

    for (const [actionId, rpcMethod] of expectedBindings) {
      const spec = getActionSpec(actionId as any);

      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
    }
  });

  it('treats approval decisions as danger-class actions', () => {
    const spec = getActionSpec('approval.request.decide');
    expect(spec.safety).toBe('danger');
  });

  it('exposes prompt library mutation actions for approval workflows', () => {
    expect(getActionSpec('prompt_doc.update').safety).toBe('danger');
    expect(getActionSpec('prompt_bundle.update').safety).toBe('danger');
    expect(getActionSpec('prompt_registry.install').safety).toBe('danger');
  });

  it('binds daemon administrative RPC methods to ActionSpec rows', () => {
    const expectedBindings = [
      ['daemon.filesystem.listRoots', RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS, true],
      ['daemon.filesystem.browseDirectory', RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, true],
      ['bugreport.collectDiagnostics', RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS, false],
      ['bugreport.getLogTail', RPC_METHODS.BUGREPORT_GET_LOG_TAIL, false],
      ['bugreport.uploadArtifact', RPC_METHODS.BUGREPORT_UPLOAD_ARTIFACT, false],
    ] as const;

    for (const [actionId, rpcMethod, mcp] of expectedBindings) {
      const spec = getActionSpec(actionId as ActionId);

      expect(spec.surfaces.rpc).toBe(true);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
      expect(spec.surfaces.mcp).toBe(mcp);
      expect(spec.surfaces.api).toBe(true);
    }
  });

  it('publishes filesystem Actions without stealing the incumbent machine-browser RPC namespace', () => {
    for (const [actionId, rpcMethod, aliases] of [
      ['daemon.filesystem.readFile', 'daemon.filesystem.readFile', [RPC_METHODS.READ_FILE]],
      ['daemon.filesystem.writeFile', 'daemon.filesystem.writeFile', [RPC_METHODS.WRITE_FILE]],
      // daemon.filesystem.listDirectory is the incumbent browseDirectory carrier.
      ['daemon.filesystem.listDirectory', RPC_METHODS.LIST_DIRECTORY, undefined],
      ['daemon.filesystem.getDirectoryTree', 'daemon.filesystem.getDirectoryTree', [RPC_METHODS.GET_DIRECTORY_TREE]],
    ] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.bindings?.rpcMethod).toBe(rpcMethod);
      expect(spec.bindings?.rpcMethodAliases).toEqual(aliases);
      expect(spec.surfaces).toMatchObject({ rpc: true, agent: true, mcp: true, cli: true, voice: true, api: true });
    }
  });

  it('provides input hints for every ActionSpec (single source of truth for elicitation)', () => {
    for (const spec of listActionSpecs()) {
      expect.soft(spec.inputHints, spec.id).toBeTruthy();
      expect.soft(Array.isArray(spec.inputHints?.fields), spec.id).toBe(true);
    }
  });

  it('validates ActionSpec inputHints when present', () => {
    expect(() =>
      ActionSpecSchema.parse({
        id: 'review.start',
        title: 'Start review',
        safety: 'safe',
        approval: { result: 'optional', flow: 'deferred' },
        placements: [],
        surfaces: {
          ui: true,
          voice: true,
          agent: false,
          mcp: true,
          cli: true,
          rpc: false,
          api: false,
          plugin: false,
        },
        bindings: { mcpToolName: 'review_start' },
        outputSchema: z.unknown(),
        inputSchema: z.strictObject({}),
        inputHints: {
          fields: [
            {
              path: 'engineIds',
              title: 'Engines',
              widget: 'not-a-widget',
            },
          ],
        },
      }),
    ).toThrow();
  });

  it('accepts disabled static options in input hints', () => {
    const parsed = ActionSpecSchema.parse({
      id: 'review.start',
      title: 'Start review',
      safety: 'safe',
      approval: { result: 'optional', flow: 'deferred' },
      placements: [],
      surfaces: {
        ui: true,
        voice: true,
        agent: false,
        mcp: true,
        cli: true,
        rpc: false,
        api: false,
        plugin: false,
      },
      bindings: { mcpToolName: 'review_start' },
      outputSchema: z.unknown(),
      inputSchema: z.strictObject({}),
      inputHints: {
        fields: [
          {
            path: 'engineId',
            title: 'Engine',
            widget: 'select',
            options: [
              { value: 'codex', label: 'Codex' },
              { value: 'legacy', label: 'Legacy', disabled: true },
            ],
          },
        ],
      },
    });

    expect(parsed.inputHints?.fields[0]?.options).toEqual([
      { value: 'codex', label: 'Codex' },
      { value: 'legacy', label: 'Legacy', disabled: true },
    ]);
  });

  it('accepts JSON object fields in input hints', () => {
    const parsed = ActionSpecSchema.parse({
      id: 'session.spawn_new',
      title: 'Create session',
      safety: 'safe',
      approval: { result: 'none' },
      placements: [],
      surfaces: {
        ui: true,
        voice: true,
        agent: true,
        mcp: true,
        cli: true,
        rpc: false,
        api: false,
        plugin: false,
      },
      bindings: { mcpToolName: 'session_spawn_new' },
      outputSchema: z.unknown(),
      inputSchema: z.looseObject({}),
      inputHints: {
        fields: [
          {
            path: 'sessionConfigOptionOverrides',
            title: 'Config option overrides',
            widget: 'json',
          },
        ],
      },
    });

    expect(parsed.inputHints?.fields[0]?.widget).toBe('json');
  });

  it('retains canonical dynamic option sources for non-select rich fields', () => {
    expect(ActionInputHintsSchema.parse({
      fields: [{
        path: 'sessionConfigOptionOverrides',
        title: 'Config option overrides',
        widget: 'json',
        optionsSourceId: 'agents.config_options.available',
      }],
    })).toMatchObject({
      fields: [{ optionsSourceId: 'agents.config_options.available' }],
    });
  });

  it('describes structured user-action answers through one JSON leaf field', () => {
    const fields = getActionSpec('session.user_action.answer').inputHints?.fields ?? [];

    expect(fields.find((field) => field.path === 'answers')).toMatchObject({
      widget: 'json',
    });
    expect(fields.some((field) => field.path.startsWith('answers.'))).toBe(false);
  });

  it('requires select/multiselect hints to declare options or optionsSourceId', () => {
    expect(() =>
      ActionSpecSchema.parse({
        id: 'review.start',
        title: 'Start review',
        safety: 'safe',
        approval: { result: 'optional', flow: 'deferred' },
        placements: [],
        surfaces: {
          ui: true,
          voice: true,
          agent: false,
          mcp: true,
          cli: true,
          rpc: false,
          api: false,
          plugin: false,
        },
        bindings: { mcpToolName: 'review_start' },
        outputSchema: z.unknown(),
        inputSchema: z.strictObject({}),
        inputHints: {
          fields: [
            {
              path: 'x',
              title: 'X',
              widget: 'select',
            },
          ],
        },
      }),
    ).toThrow();

    expect(() =>
      ActionSpecSchema.parse({
        id: 'review.start',
        title: 'Start review',
        safety: 'safe',
        approval: { result: 'optional', flow: 'deferred' },
        placements: [],
        surfaces: {
          ui: true,
          voice: true,
          agent: false,
          mcp: true,
          cli: true,
          rpc: false,
          api: false,
          plugin: false,
        },
        bindings: { mcpToolName: 'review_start' },
        outputSchema: z.unknown(),
        inputSchema: z.strictObject({}),
        inputHints: {
          fields: [
            {
              path: 'x',
              title: 'X',
              widget: 'multiselect',
            },
          ],
        },
      }),
    ).toThrow();
  });

  it('requires text_list hints to declare a listSeparator', () => {
    expect(() =>
      ActionSpecSchema.parse({
        id: 'review.start',
        title: 'Start review',
        safety: 'safe',
        approval: { result: 'optional', flow: 'deferred' },
        placements: [],
        surfaces: {
          ui: true,
          voice: true,
          agent: false,
          mcp: true,
          cli: true,
          rpc: false,
          api: false,
          plugin: false,
        },
        bindings: { mcpToolName: 'review_start' },
        outputSchema: z.unknown(),
        inputSchema: z.strictObject({}),
        inputHints: {
          fields: [
            {
              path: 'x',
              title: 'X',
              widget: 'text_list',
            },
          ],
        },
      }),
    ).toThrow();
  });

  it('provides input hints for intent start actions surfaced as drafts', () => {
    const plan = getActionSpec('subagents.plan.start');
    const delegate = getActionSpec('subagents.delegate.start');

    expect(plan.surfaces.ui).toBe(true);
    expect(delegate.surfaces.ui).toBe(true);

    const planFields = (plan as any).inputHints?.fields ?? null;
    const delegateFields = (delegate as any).inputHints?.fields ?? null;

    expect(Array.isArray(planFields)).toBe(true);
    expect(Array.isArray(delegateFields)).toBe(true);

    expect(planFields.map((f: any) => f.path)).toContain('backendTargetKeys');
    expect(planFields.map((f: any) => f.path)).toContain('instructions');
    expect(delegateFields.map((f: any) => f.path)).toContain('backendTargetKeys');
    expect(delegateFields.map((f: any) => f.path)).toContain('instructions');
    expect(planFields.find((f: any) => f.path === 'backendTargetKeys')?.maxSelections).toBe(1);
    expect(delegateFields.find((f: any) => f.path === 'backendTargetKeys')?.maxSelections).toBe(1);
    expect((getActionSpec('voice_agent.start') as any).inputHints?.fields?.find((f: any) => f.path === 'backendTargetKeys')?.maxSelections).toBe(1);
  });

  it('describes executable backendTargetKeys as Agent selection, not Provider selection or parallel capacity', () => {
    const plan = getActionSpec('subagents.plan.start');
    const delegate = getActionSpec('subagents.delegate.start');
    const voiceAgent = getActionSpec('voice_agent.start');
    expect(getActionSpec('agents.backends.list').description).toBe(
      'List available Agent backends for spawning sessions.',
    );

    const planText = [
      plan.inputHints?.description ?? '',
      ...(plan.inputHints?.fields ?? []).map((field) => field.description ?? ''),
    ].join(' ');
    const delegateText = [
      delegate.inputHints?.description ?? '',
      ...(delegate.inputHints?.fields ?? []).map((field) => field.description ?? ''),
    ].join(' ');
    const voiceText = [
      voiceAgent.inputHints?.description ?? '',
      ...(voiceAgent.inputHints?.fields ?? []).map((field) => field.description ?? ''),
    ].join(' ');

    for (const text of [planText, delegateText, voiceText]) {
      expect(text).toContain('Agent backend');
      expect(text.toLowerCase()).not.toContain('provider/backend');
      expect(text.toLowerCase()).not.toContain('provider choices');
      expect(text).not.toContain('Each backend runs as its own execution run');
    }
    // The list chooses who does the work, not how many helpers run: one Agent for each start.
    for (const spec of [plan, delegate, voiceAgent]) {
      expect(spec.inputHints?.fields.find((field) => field.path === 'backendTargetKeys')?.maxSelections).toBe(1);
    }
  });

  it('advertises and validates the canonical delegate permission modes at the tool boundary', () => {
    const spec = getActionSpec('subagents.delegate.start');
    const baseInput = {
      backendTargetKeys: ['agent:pi'],
      instructions: 'Do it.',
    };

    for (const [permissionMode, expected] of [
      ['read_only', 'read_only'],
      ['read-only', 'read_only'],
      ['default', 'default'],
      ['auto', 'workspace_write'],
      ['workspace_write', 'workspace_write'],
      ['safe-yolo', 'workspace_write'],
      ['acceptEdits', 'workspace_write'],
      ['bypassPermissions', 'yolo'],
      ['yolo', 'yolo'],
    ] as const) {
      const parsed = (spec.inputSchema as z.ZodMiniType).safeParse({ ...baseInput, permissionMode });
      expect(parsed.success, permissionMode).toBe(true);
      if (parsed.success) expect(parsed.data.permissionMode).toBe(expected);
    }

    const invalid = (spec.inputSchema as z.ZodMiniType).safeParse({
      ...baseInput,
      permissionMode: 'workspace_read',
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.path).toEqual(['permissionMode']);
      expect(invalid.error.issues[0]?.message).toContain('read_only');
    }

    const permissionModeHint = spec.inputHints?.fields.find((field) => field.path === 'permissionMode');
    expect(permissionModeHint?.description).toContain('read_only | default | auto | yolo');
  });

  it('projects canonical execution-run permission spellings through the same Action boundary', () => {
    const spec = getActionSpec('execution.run.start');
    const input = {
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
      instructions: 'Implement the requested change.',
      permissionMode: 'auto',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    };

    const actionParsed = spec.inputSchema.safeParse(input);
    expect(actionParsed.success).toBe(true);
    if (actionParsed.success) expect(actionParsed.data.permissionMode).toBe('workspace_write');

    const pluginParsed = PLUGIN_ACTION_INPUT_SCHEMAS['execution.run.start'].safeParse(input);
    expect(pluginParsed.success).toBe(true);
    if (pluginParsed.success) expect(pluginParsed.data.permissionMode).toBe('workspace_write');
  });

  it('advertises current session permission intent names while accepting compatible aliases', async () => {
    const spec = getActionSpec('session.permission_mode.set');
    expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true });
    expect(spec.requiredAuthority).toBe('account_automation');
    expect(spec.inputSchema.parse({ sessionId: 's1', permissionMode: 'default', applyTiming: 'immediate' }))
      .toMatchObject({ applyTiming: 'immediate' });
    expect(spec.inputSchema.safeParse({ sessionId: 's1', permissionMode: 'default', applyTiming: 'next_prompt' }).success).toBe(true);
    expect(spec.inputHints?.fields.find((field) => field.path === 'applyTiming')?.options?.map((option) => option.value))
      .toEqual(['immediate', 'next_prompt']);
    const cliInput = spec.cli?.inputSchema?.safeParse({ sessionId: 's1', permissionMode: 'read_only', applyTiming: 'immediate' });
    expect(cliInput?.success).toBe(true);
    if (cliInput?.success) expect(await spec.cli?.bindInput?.(cliInput.data, { actionId: spec.id, invocationId: 'timing-test' }))
      .toMatchObject({ applyTiming: 'immediate' });
    const cliDelayed = spec.cli?.inputSchema?.safeParse({ sessionId: 's1', permissionMode: 'read_only', applyTiming: 'next_prompt', clientId: 'client-a' });
    expect(cliDelayed?.success).toBe(true);
    if (cliDelayed?.success) expect(await spec.cli?.bindInput?.(cliDelayed.data, { actionId: spec.id, invocationId: 'timing-test' }))
      .toMatchObject({ applyTiming: 'next_prompt', clientId: 'client-a' });
    expect(spec.inputSchema.safeParse({ sessionId: 's1', permissionMode: 'default', applyTiming: 'eventually' }).success).toBe(false);

    expect(spec.description).toContain('read_only/default/auto/yolo');
    expect((spec.inputSchema as z.ZodMiniType).parse({
      sessionId: 'session-1',
      permissionMode: 'auto',
    })).toEqual({
      sessionId: 'session-1',
      permissionMode: 'safe-yolo',
    });
    expect((spec.inputSchema as z.ZodMiniType).parse({
      sessionId: 'session-1',
      permissionMode: 'workspace_write',
    }).permissionMode).toBe('safe-yolo');
    expect((spec.inputSchema as z.ZodMiniType).safeParse({
      sessionId: 'session-1',
      permissionMode: 'not-a-mode',
    }).success).toBe(false);
  });

  it('retains the raw subagent registry RPC bindings', () => {
    const expected = [
      'sessions.subagents.list',
      'sessions.subagents.get',
      'sessions.subagents.watch',
      'sessions.subagents.upsert',
      'sessions.subagents.updateStatus',
      'sessions.subagents.complete',
    ] as const;
    for (const id of expected) {
      const spec = getActionSpec(id);
      expect(spec.bindings?.rpcMethod).toBe(id);
      expect(spec.surfaces.rpc).toBe(true);
    }

    expect(getActionSpec('sessions.subagents.list').inputSchema.parse({
      parentSessionId: 'session-1',
      groupId: 'group-1',
    })).toEqual({
      parentSessionId: 'session-1',
      groupId: 'group-1',
    });
    expect(getActionSpec('sessions.subagents.upsert').inputSchema.parse({
      id: 'subagent-1',
      parentSessionId: 'session-1',
      origin: 'plugin',
      kind: 'custom',
    })).toMatchObject({
      id: 'subagent-1',
      parentSessionId: 'session-1',
      origin: 'plugin',
      kind: 'custom',
    });
  });

  it('defaults voice agent start to long-lived streaming', () => {
    const spec = getActionSpec('voice_agent.start');
    const parsed = (spec.inputSchema as any).parse({
      backendTargetKeys: ['agent:codex'],
      instructions: 'Voice.',
    });
    expect(parsed.runClass).toBe('long_lived');
    expect(parsed.ioMode).toBe('streaming');
  });

	  it('filters action specs by surfaced availability', () => {
	    expect(isActionSpecSurfacedOn(getActionSpec('session.mode.set'), 'voice')).toBe(true);
	    expect(isActionSpecSurfacedOn(getActionSpec('session.mode.set'), 'mcp')).toBe(true);
	    expect(listActionSpecsForSurface('mcp').some((spec) => spec.id === 'session.mode.set')).toBe(true);
	    expect(listActionSpecsForSurface('voice').some((spec) => spec.id === 'session.mode.set')).toBe(true);
	  });

  it('derives the voice prompt hot-path inventory from ActionSpec metadata', () => {
    const hotPathIds = listVoicePromptHotPathSpecs().map((spec) => spec.id);

    expect(hotPathIds).toContain('action.spec.search');
    expect(hotPathIds).toContain('session.mode.set');
    expect(hotPathIds).toContain('session.status.get');
    expect(hotPathIds).not.toContain('memory.get_window');
  });

  it('exposes core voice session controls as voice surfaces', () => {
    const all = listActionSpecs();
    const byVoiceToolName = new Map(
      all
        .filter((spec) => spec.surfaces.voice && Boolean(spec.bindings?.voiceClientToolName))
        .map((spec) => [spec.bindings!.voiceClientToolName!, spec] as const),
    );

    // Baseline expectations: these must exist so local voice and realtime voice can share one tool surface.
    expect(byVoiceToolName.has('sendSessionMessage')).toBe(true);
    // Voice can describe pending permissions, but the canonical approval UI is
    // the only authority that may answer them.
    expect(byVoiceToolName.has('processPermissionRequest')).toBe(false);
    expect(byVoiceToolName.has('answerUserActionRequest')).toBe(true);
    expect(byVoiceToolName.has('setPrimaryActionSession')).toBe(true);
    expect(byVoiceToolName.has('setTrackedSessions')).toBe(true);
    expect(byVoiceToolName.has('listSessions')).toBe(true);
    expect(byVoiceToolName.has('getSessionActivity')).toBe(true);
    expect(byVoiceToolName.has('getSessionTranscript')).toBe(true);
    // The Coordination Voice corridor keeps the deprecated reader reachable (actionSpecs.coordinationVoice.test.ts).
    expect(byVoiceToolName.has('getSessionRecentMessages')).toBe(true);
    expect(byVoiceToolName.has('teleportVoiceAgentToSessionRoot')).toBe(true);

    // Inventory + discovery tools (safe by default; may be gated by user settings in the UI).
    expect(byVoiceToolName.has('spawnSessionPicker')).toBe(false);
    expect(byVoiceToolName.has('listRecentPaths')).toBe(true);
    expect(byVoiceToolName.has('listMachines')).toBe(true);
    expect(byVoiceToolName.has('listServers')).toBe(true);
    expect(byVoiceToolName.has('listReviewEngines')).toBe(true);
    expect(byVoiceToolName.has('listAgentBackends')).toBe(true);
    expect(byVoiceToolName.has('listAgentModels')).toBe(true);
  });

  it('classifies every provider-reachable voice tool at the canonical ActionSpec owner', () => {
    const unclassified = listActionSpecs()
      .filter((spec) => spec.surfaces.voice && Boolean(spec.bindings?.voiceClientToolName))
      .filter((spec) => spec.sideEffectClass === undefined)
      .map((spec) => spec.id);

    expect(unclassified).toEqual([]);
  });

  it('derives Voice SDK safety solely from the Action side-effect class', () => {
    expectTypeOf(isVoiceSdkSafeActionSpec)
      .parameter(0)
      .toEqualTypeOf<Pick<ActionSpec, 'sideEffectClass'>>();
    expect(isVoiceSdkSafeActionSpec({ sideEffectClass: 'none' })).toBe(true);
    expect(isVoiceSdkSafeActionSpec({ sideEffectClass: 'read' })).toBe(true);
    expect(isVoiceSdkSafeActionSpec({ sideEffectClass: 'write' })).toBe(false);
    expect(isVoiceSdkSafeActionSpec({ sideEffectClass: 'external' })).toBe(false);
    expect(isVoiceSdkSafeActionSpec({ sideEffectClass: 'danger' })).toBe(false);
  });

  it('derives Voice prompt hot-path membership solely from prompting metadata', () => {
    expectTypeOf(isVoicePromptHotPathSpec)
      .parameter(0)
      .toEqualTypeOf<Pick<ActionSpec, 'prompting'>>();
    expect(isVoicePromptHotPathSpec({ prompting: { voiceHotPath: true } })).toBe(true);
    expect(isVoicePromptHotPathSpec({ prompting: { voiceHotPath: false } })).toBe(false);
  });

  it('keeps specialist launches and option schemas discoverable outside the Voice hot path', () => {
    const discoverableIds = new Set(listVoiceToolActionSpecs().map((spec) => spec.id));
    for (const id of [
      'subagents.plan.start',
      'subagents.delegate.start',
      'review.start',
      'action.options.resolve',
      'agents.models.list',
      'agents.config_options.list',
      'agents.session_modes.list',
    ] as const) {
      const spec = getActionSpec(id);
      expect(isVoicePromptHotPathSpec(spec)).toBe(false);
      expect(discoverableIds.has(id)).toBe(true);
    }
  });

  it.each([
    'subagents.plan.start', 'subagents.delegate.start', 'review.start',
  ] as const)('discovers the full Voice launch contract and decodes its executable binding for %s', (id) => {
    const found = searchSerializedActionSpecsForSurface({ surface: 'voice', query: id });
    expect(found.some(spec => spec.id === id)).toBe(true);
    const definition = getActionDefinitionForCatalogSurface({ surface: 'voice', id });
    expect(definition).not.toBeNull();
    const toolName = definition?.bindings?.voiceClientToolName;
    const example = definition?.examples?.voice?.argsExample;
    if (!toolName || !example) throw new Error(`Missing discoverable Voice launch contract: ${id}`);
    expect(definition?.inputSchema).toHaveProperty('properties');
    const action = { t: toolName, args: JSON.parse(example) };
    const inputSchema = resolveActionCatalogSurfaceProjection(getActionSpec(id), 'voice').inputSchema;
    expect(decodeVoiceAssistantActions([action]).actions).toEqual([{ t: toolName, args: inputSchema.parse(action.args) }]);
    expect(resolveActionCatalogSurfaceProjection(getActionSpec(id), 'voice').inputSchema.safeParse(action.args).success)
      .toBe(true);
  });

  // Public discovery permits absent examples; validate authored examples without inventing invocation facts.
  it.each(listActionSpecs().filter((spec) => spec.surfaces.voice && spec.examples?.voice?.argsExample !== undefined))('uses concrete schema-shaped authored voice args examples for $id', (spec) => {
    const placeholderFragments = ['...optional...', '"..."', 'allow|deny', '...|null'];

    const argsExample = spec.examples?.voice?.argsExample;
    expect(typeof argsExample).toBe('string');
    const exampleText = String(argsExample ?? '').trim();
    expect(exampleText.length).toBeGreaterThan(0);
    for (const fragment of placeholderFragments) {
      expect(exampleText).not.toContain(fragment);
    }

    const parsedJson = JSON.parse(exampleText);
    expect(resolveActionCatalogSurfaceProjection(spec, 'voice').inputSchema.safeParse(parsedJson).success).toBe(true);
  });
});
