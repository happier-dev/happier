import { expect, it } from 'vitest';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec, listVoiceToolActionSpecs } from './actionSpecs.js';
import { hasInputDependentAgentApprovalDefaultV1, isAgentInitiatedApprovalRequiredByDefault, isApprovalRequiredByActionsSettings } from './actionApprovalPolicy.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { getActionDefinitionForCatalogSurface } from './actionCatalog.js';

it('describes the Work Session selection and accepts it instead of the origin selection', () => {
  const id = 'workflow.run.list';
  const spec = getActionSpec(id);
  const input = { workSessionId: 'lead-session', includeActiveWaits: true };
  expect(getActionDefinitionForCatalogSurface({ id, surface: 'agent' })?.inputSchema)
    .toHaveProperty('properties.workSessionId');
  expect(spec.inputSchema.safeParse(input).success).toBe(true);
  expect(spec.inputSchema.safeParse({ ...input, originSessionId: 'old-lead' }).success).toBe(false);
});

it('opens boundary Resume content only for automation or a private project restriction', () => {
  const input = { mode: 'boundary', runId: '11111111-1111-4111-8111-111111111111', expectedRevision: 2 };
  const demand = getActionSpec('workflow.run.resume').requesterAccountContentDemandForInput!;
  expect(demand(input, { surface: 'ui', authority: 'present_user' })).toBe(false);
  expect(demand(input, { surface: 'cli', authority: 'present_user', externalActionTarget: {
    kind: 'machine', machineId: 'machine-a' } })).toBe(false);
  expect(demand(input, { surface: 'cli', authority: 'present_user', externalActionTarget: {
    kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } })).toBe(true);
  expect(demand(input, { surface: 'agent', authority: 'account_automation' })).toBe(true);
  expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId: 'workflow.run.resume', input })).toBe(true);
  expect(demand({ mode: 'recover', runId: input.runId, expectedRevision: 2 }, { surface: 'ui', authority: 'present_user' })).toBe(true);
});

it('projects every workflow start through Voice with the ordinary start approval and strict input', () => {
  const spec = getActionSpec('workflow.run.start');
  expect(listVoiceToolActionSpecs().find(candidate => candidate.id === spec.id)).toBe(spec);
  expect(spec.bindings?.voiceClientToolName).toBe('workflow_run_start');
  expect(spec.safety).toBe('safe');
  expect(spec.approval).toEqual({ result: 'optional', flow: 'deferred' });
  expect(spec.surfaceBindings?.voice?.inputSchema.safeParse(JSON.parse(spec.examples!.voice!.argsExample!)).success).toBe(true);
});

it('admits a safe failure acknowledgement only with the observed failure identity', () => {
  const spec = getActionSpec('workflow.run.read_state.set');
  expect(spec.safety).toBe('safe');
  const observed = { runId: '11111111-1111-4111-8111-111111111111', revision: 2,
    failedAt: '2026-10-23T10:00:00.000Z' };
  expect(spec.inputSchema.safeParse(observed).success).toBe(true);
  expect(spec.inputSchema.safeParse({ runId: observed.runId, revision: 2 }).success).toBe(false);
  expect(spec.inputSchema.safeParse({ ...observed, ownerAccountId: 'caller-claimed-owner' }).success).toBe(false);
});

it('elicits each revision in the owner’s format rather than confusing definition, Run and invocation revisions', () => {
  // A repository update names the observed file digest instead of a saved revision.
  for (const [id, required] of [['workflow.definition.update', false], ['workflow.definition.edit', true]] as const) {
    expect(getActionSpec(id).inputHints?.fields.find(field => field.path === 'expectedRevision'))
      .toMatchObject({ widget: 'json', required });
  }
  expect(getActionSpec('workflow.run.pause').inputHints?.fields.find(field => field.path === 'expectedRevision'))
    .toMatchObject({ widget: 'number', required: true });
  expect(getActionSpec('workflow.run.invocations.publish_draft').inputHints?.fields.find(field => field.path === 'expectedContentRevision'))
    .toMatchObject({ widget: 'text', required: true });
});

it("asks by default before an Agent pauses or cancels a Run, before a connected assistant only where the person chose so, and never in the UI and CLI", () => {
  const emptySettings = ActionsSettingsV1Schema.parse({ v: 1 });
  const runId = "11111111-1111-4111-8111-111111111111";

  for (const actionId of ["workflow.run.pause", "workflow.run.cancel"] as const) {
    const waived = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ["agent", "mcp"] } });
    expect(isAgentInitiatedApprovalRequiredByDefault(actionId)).toBe(true);
    expect(isApprovalRequiredByActionsSettings(actionId, emptySettings, { surface: "agent", authority: "account_automation" })).toBe(true);
    expect(isApprovalRequiredByActionsSettings(actionId, emptySettings, { surface: "mcp", authority: "account_automation" })).toBe(false);
    const chosenAsk = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ["mcp"] } } });
    expect(isApprovalRequiredByActionsSettings(actionId, chosenAsk, { surface: "mcp", authority: "account_automation" })).toBe(true);
    expect(isApprovalRequiredByActionsSettings(actionId, waived, { surface: "agent", authority: "account_automation" })).toBe(false);
    expect(isApprovalRequiredByActionsSettings(actionId, waived, { surface: "mcp", authority: "account_automation" })).toBe(false);
    expect(isApprovalRequiredByActionsSettings(actionId, emptySettings, { surface: "ui", authority: "present_user" })).toBe(false);
    expect(isApprovalRequiredByActionsSettings(actionId, emptySettings, { surface: "cli", authority: "present_user" })).toBe(false);
  }

  const recoverInput = { mode: "recover" as const, runId, expectedRevision: 2, invocations: [] };
  const boundaryInput = { mode: "boundary" as const, runId, expectedRevision: 2 };
  const waivedResume = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { "workflow.run.resume": ["agent", "mcp"] } });
  expect(hasInputDependentAgentApprovalDefaultV1("workflow.run.resume", { surface: "agent" })).toBe(true);
  expect(hasInputDependentAgentApprovalDefaultV1("workflow.run.resume", { surface: "mcp" })).toBe(true);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", emptySettings, { surface: "agent", authority: "account_automation" }, undefined, undefined, recoverInput)).toBe(true);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", emptySettings, { surface: "mcp", authority: "account_automation" }, undefined, undefined, recoverInput)).toBe(true);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", waivedResume, { surface: "agent", authority: "account_automation" }, undefined, undefined, recoverInput)).toBe(false);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", waivedResume, { surface: "mcp", authority: "account_automation" }, undefined, undefined, recoverInput)).toBe(false);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", emptySettings, { surface: "agent", authority: "account_automation" }, undefined, undefined, boundaryInput)).toBe(false);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", emptySettings, { surface: "mcp", authority: "account_automation" }, undefined, undefined, boundaryInput)).toBe(false);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", emptySettings, { surface: "ui", authority: "present_user" }, undefined, undefined, recoverInput)).toBe(false);
  expect(isApprovalRequiredByActionsSettings("workflow.run.resume", emptySettings, { surface: "cli", authority: "present_user" }, undefined, undefined, recoverInput)).toBe(false);
});
