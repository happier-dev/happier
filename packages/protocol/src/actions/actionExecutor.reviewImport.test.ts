import { expect, it, vi } from 'vitest';

import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';
import { REVIEW_IMPORT_ACTION_ID_V1 } from './actionIds.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { getActionSpec, listUiActionSpecsForPlacement } from './actionSpecs.js';
import { ReviewRoundBindingV1Schema } from '../reviews/reviewArtifactV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { readActionSecretInputPaths } from './actionInputHintsRuntime.js';

const selectedMachine = { serverId: 'review-home', machineId: 'selected-machine' };
const standaloneImport = { engineId: 'deepsec', document: '{"findings":[]}', machine: selectedMachine };
const standaloneContext = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'review-home' } as const;

it('imports into requester-owned Review history using the Machine selected outside a Session', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const executor = createActionExecutor({
    reviewRecords: () => records,
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: selectedMachine.machineId }),
    reviewEnginesList: async input => {
      expect(input).toMatchObject({ machineId: selectedMachine.machineId, sessionId: null });
      return { items: [{ value: 'deepsec', label: 'DeepSec', enabled: true,
        capabilities: { structuredNarration: false, savedReviewImport: true } }] };
    },
    executionRunStart: async (sessionId, input, options) => {
      expect(sessionId).toBeNull();
      expect(options?.targetMachineId).toBe(selectedMachine.machineId);
      expect(options?.serverId).toBe(selectedMachine.serverId);
      const round = ReviewRoundBindingV1Schema.parse(readRecord(input.intentInput).reviewRound);
      expect(await records.read(round.reviewId)).toMatchObject({ requestedBy: { actorKind: 'person', accountId: 'requester' } });
      return { runId: 'saved-review-run', callId: 'saved-review-call', sidechainId: 'saved-review-call' };
    },
  });
  const spec = getActionSpec(REVIEW_IMPORT_ACTION_ID_V1);
  expect(spec.machineRuntimeDemandForInput?.(standaloneImport, standaloneContext)).toEqual({
    target: { kind: 'machine', machineId: selectedMachine.machineId }, serverId: selectedMachine.serverId,
  });
  expect(await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, standaloneImport, standaloneContext)).toMatchObject({
    ok: true, result: { results: [{ ok: true, result: { runId: 'saved-review-run' } }] },
  });
});

it.each([
  [{ ...standaloneContext, externalActionTarget: { kind: 'machine', machineId: 'mounted-machine' } } as const, 'target_mismatch'],
  [{ ...standaloneContext, serverId: 'different-home' }, 'server_target_mismatch'],
] as const)('refuses a Review import outside the admitted Machine or Home', async (context, errorCode) => {
  const inventory = vi.fn<NonNullable<ActionExecutorDeps['reviewEnginesList']>>(async () => ({ items: [] }));
  const executor = createActionExecutor({ reviewEnginesList: inventory });
  expect(await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, standaloneImport, context)).toMatchObject({
    ok: false, errorCode,
  });
  expect(inventory).not.toHaveBeenCalled();
});

it.each([
  { surface: 'cli', authority: 'present_user' },
  { surface: 'agent', authority: 'account_automation', defaultSessionId: 'requester-session',
    defaultSessionMachineId: selectedMachine.machineId,
    actionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } },
] as const)('refuses a foreign Home with the same Machine id before Review import on $surface', async caller => {
  const records = createInMemoryReviewRecordPortV1();
  const inventory = vi.fn<NonNullable<ActionExecutorDeps['reviewEnginesList']>>(async () => ({ items: [] }));
  const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => {
    throw new Error('A foreign Home must not start a Review Run');
  });
  const executor = createActionExecutor({ reviewRecords: () => records, reviewEnginesList: inventory, executionRunStart });
  const foreignMachine = { ...selectedMachine, serverId: 'foreign-home' };
  expect(await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { ...standaloneImport, machine: foreignMachine }, {
    ...standaloneContext, ...caller, externalActionTarget: { kind: 'machine', machineId: selectedMachine.machineId },
  })).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
  expect(inventory).not.toHaveBeenCalled();
  expect(executionRunStart).not.toHaveBeenCalled();
  expect(records.readTransportCounts()).toMatchObject({ creates: 0 });
});

it('refuses a saved Review import before starting a Run if the selected reviewer does not support imports', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const launch = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => {
    throw new Error('Review import must not invoke a reviewer that cannot decode its document');
  });
  const executor = createActionExecutor({ reviewRecords: () => records, executionRunStart: launch,
    reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex', enabled: true,
      capabilities: { structuredNarration: true } }] }),
  });
  const result = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: 'codex', document: '{"findings":[]}' }, {
    surface: 'cli', authority: 'present_user', executionRunTargetMachineId: 'machine-1',
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'review_import_unsupported' });
  expect(launch).not.toHaveBeenCalled();
});

it('preserves the selected reviewer refusal before creating a saved Review round', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const executor = createActionExecutor({
    reviewRecords: () => records,
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'review-machine' }),
    reviewEnginesList: async () => ({ items: [{ value: 'deepsec', label: 'DeepSec', disabled: true,
      unavailableCode: 'plugin_disabled', capabilities: { structuredNarration: false, savedReviewImport: true } }] }),
    executionRunStart: async () => { throw new Error('Unavailable reviewers cannot start a Run'); },
  });
  const result = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: 'deepsec', document: '{"findings":[]}' }, {
    surface: 'cli', authority: 'present_user', executionRunTargetMachineId: 'review-machine',
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'plugin_disabled' });
  expect(records.readTransportCounts()).toMatchObject({ creates: 0 });
});

it('presents the saved review document as several lines while keeping it a confidential operand', () => {
  const spec = getActionSpec(REVIEW_IMPORT_ACTION_ID_V1);
  expect(spec.inputHints?.fields.find(field => field.path === 'document')).toMatchObject({ widget: 'secret', multiline: true });
  expect(readActionSecretInputPaths(spec, { engineId: 'deepsec', document: '{\n  "findings": []\n}' })).toContain('document');
  expect(readActionSecretInputPaths(spec, {}, { includeInactive: true })).toContain('document');
});

it('opens an ordinary requester-owned Review round for the imported result', async () => {
  const records = createInMemoryReviewRecordPortV1();
  // A pasted saved review spans several lines; the owner receives it whole and observers never see it.
  const document = '{\n  "findings": [],\n  "private_marker": "An unpublished repository review"\n}';
  const observations: unknown[] = [];
  const executor = createActionExecutor({
    reviewRecords: () => records,
    observeActionExecution: event => { observations.push(event); },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'review-machine' }),
    reviewEnginesList: async () => ({ items: [{ value: 'deepsec', label: 'DeepSec', enabled: true,
      capabilities: { structuredNarration: false, savedReviewImport: true } }] }),
    executionRunStart: async (sessionId, input, options) => {
      expect(sessionId).toBeNull();
      expect(options?.targetMachineId).toBe('review-machine');
      expect(input).toMatchObject({ intent: 'review', retentionPolicy: 'ephemeral',
        intentInput: { savedReviewDocument: document } });
      const round = ReviewRoundBindingV1Schema.parse(readRecord(input.intentInput).reviewRound);
      expect(await records.read(round.reviewId)).toMatchObject({
        requestedBy: { actorKind: 'person', accountId: 'requester' },
        rounds: [{ ordinal: round.roundOrdinal, state: 'running' }],
      });
      return { runId: 'saved-review-run', callId: 'saved-review-call', sidechainId: 'saved-review-call' };
    },
  });
  const result = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: 'deepsec', document }, {
    surface: 'cli', authority: 'present_user', runtimeAccountId: 'requester', executionRunTargetMachineId: 'review-machine',
  });
  expect(result).toMatchObject({
    ok: true, result: { results: [{ ok: true, result: { runId: 'saved-review-run' } }] },
  });
  expect(observations).toContainEqual(expect.objectContaining({ actionId: REVIEW_IMPORT_ACTION_ID_V1,
    input: { engineId: 'deepsec' } }));
  expect(JSON.stringify(observations)).not.toContain('An unpublished repository review');
});

it('offers the Reviewer choice from the selected Machine, only for engines that can import a saved result', async () => {
  const inventory = vi.fn<NonNullable<ActionExecutorDeps['reviewEnginesList']>>(async ({ requireNativeStartReadiness }) => ({ items: [
    { value: 'deepsec', label: 'DeepSec', ...(requireNativeStartReadiness === false ? { enabled: true }
      : { enabled: false, readiness: 'notInstalled', unavailableCode: 'notInstalled' }),
      capabilities: { structuredNarration: false, savedReviewImport: true } },
    { value: 'roborev', label: 'RoboRev', enabled: false, unavailableCode: 'account_disabled',
      capabilities: { structuredNarration: false, savedReviewImport: true } },
    { value: 'coderabbit', label: 'CodeRabbit', enabled: true, capabilities: { structuredNarration: false } },
    { value: 'clawpatch', label: 'Clawpatch', enabled: true, capabilities: { structuredNarration: false } },
  ] }));
  const executor = createActionExecutor({ reviewEnginesList: inventory });
  const resolved = await executor.execute('action.options.resolve', {
    actionId: REVIEW_IMPORT_ACTION_ID_V1, fieldPath: 'engineId', machine: selectedMachine,
  }, standaloneContext);
  expect(resolved).toMatchObject({ ok: true });
  expect(resolved.ok && readRecord(resolved.result).options).toEqual([
    { value: 'deepsec', label: 'DeepSec' },
    { value: 'roborev', label: 'RoboRev', disabled: true },
  ]);
  expect(inventory.mock.calls[0]?.[0]).toEqual({ sessionId: null, machineId: selectedMachine.machineId,
    requireNativeStartReadiness: false, includeNarrationCapabilities: false });
  // Without a Machine the choice waits on it instead of reporting a failed read.
  inventory.mockClear();
  expect(await executor.execute('action.options.resolve', { actionId: REVIEW_IMPORT_ACTION_ID_V1, fieldPath: 'engineId' },
    standaloneContext)).toMatchObject({ ok: false, errorCode: 'missing_option_dependency',
    details: { requiredDraftPath: 'machine' } });
  expect(inventory).not.toHaveBeenCalled();
});

it('is a command a person finds in the command palette, beside starting a review', () => {
  const ids = listUiActionSpecsForPlacement('command_palette').map(spec => spec.id);
  expect(ids).toContain(REVIEW_IMPORT_ACTION_ID_V1);
});
