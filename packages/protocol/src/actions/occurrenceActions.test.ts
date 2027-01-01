import { describe, expect, it } from 'vitest';
import { getActionSpec } from './actionSpecs.js';
import { ActionIdSchema } from './actionIds.js';
import { automationOccurrenceRequest } from '../automations/occurrenceActions.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { buildApprovalPreviewSummary } from './executor/approvalPreparation.js';

describe('Automation occurrence Actions', () => {
  it.each(['automation.run.reply_handoff.retry', 'automation.run.result.redeliver'])('%s is an Account mutation available to every ordinary caller', id => {
    const spec = getActionSpec(ActionIdSchema.parse(id));
    expect(spec.executionPlacement).toBe('account');
    expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true });
    expect(spec.inputSchema.safeParse({ runId: 'run-1', ...(id.endsWith('redeliver') ? { expectedRevision: 7 } : {}) }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ runId: 'run-1', unexpectedAuthority: true }).success).toBe(false);
    expect(spec.cli?.commands?.length).toBeGreaterThan(0);
  });

  it('sends one destination from the occurrence Action to the move route', () => {
    const actionId = 'automation.run.move';
    const occurrence = { runId: 'run-1', expectedRevision: 7 };
    const presetTarget = { homeId: 'home-1', presetId: 'cloud-1' };
    const { inputSchema } = getActionSpec(actionId);
    expect(automationOccurrenceRequest(actionId, { ...occurrence, presetTarget })).toEqual({
      path: '/v3/automations/runs/run-1/move',
      body: { expectedRevision: 7, presetTarget },
    });
    expect(automationOccurrenceRequest(actionId, { ...occurrence, machineId: 'shop' }).body).toEqual({
      expectedRevision: 7, machineId: 'shop',
    });
    expect(inputSchema.safeParse({ ...occurrence, machineId: 'shop', presetTarget }).success).toBe(false);
    expect(inputSchema.safeParse(occurrence).success).toBe(false);
  });

  it('discloses a possible cloud start and the exact named-preset reference on the move approval', () => {
    const actionId = 'automation.run.move';
    const spec = getActionSpec(actionId);
    const occurrence = { runId: 'run-1', expectedRevision: 7 };
    const actionArgs = { ...occurrence, presetTarget: { homeId: 'home-1', presetId: 'cloud-1' } };
    expect(buildApprovalPreviewSummary(spec, actionArgs)).toMatch(/may start a cloud computer/i);
    const review = describeApprovalActionFields({ actionId, actionArgs });
    expect(review.rows).toContainEqual(expect.objectContaining({
      kind: 'value', path: 'presetTarget.presetId', reference: { kind: 'machinePreset', id: 'cloud-1', homeId: 'home-1' },
    }));
    expect(buildApprovalPreviewSummary(spec, { ...occurrence, machineId: 'shop' })).not.toMatch(/cloud computer/i);
  });

  it('exposes one revision-fenced Run cancel Action for queued and started Runs', () => {
    expect(ActionIdSchema.safeParse('automation.run.cancel').success).toBe(false);
    const spec = getActionSpec('workflow.run.cancel');
    expect(spec.inputSchema.safeParse({ runId: 'run-1', expectedRevision: 7 }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ runId: 'run-1' }).success).toBe(false);
  });
});
