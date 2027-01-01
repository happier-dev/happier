import { phrase } from './approvalPhrase.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { AUTOMATION_OCCURRENCE_ACTION_IDS, AutomationOccurrenceInputSchemas, AutomationOccurrenceOutputSchemas } from '../../automations/occurrenceActions.js';

const titles = {
  'automation.run.reply_handoff.retry': 'Retry Automation reply handoff',
  'automation.run.result.redeliver': 'Deliver Automation result again',
  'automation.run.move': 'Move Automation occurrence',
  'automation.run.undo_skip': 'Undo a skipped Automation date',
} as const;
const descriptions = {
  'automation.run.reply_handoff.retry': 'Requeue the blocked reply handoff using its existing frozen delivery identity.',
  'automation.run.result.redeliver': 'Send the accepted result to the same conversation as a new delivery, for the exact Run revision reviewed.',
  'automation.run.move': 'Move the reviewed queued occurrence to another computer.',
  'automation.run.undo_skip': 'Queue the same skipped date on its assigned computer if it was never taken.',
} as const;
function createAutomationOccurrenceActionSpecs() {
  return AUTOMATION_OCCURRENCE_ACTION_IDS.map(id => ({
  id, title: titles[id],
  description: descriptions[id],
  approval: { result: 'optional', flow: 'deferred' },
  approvalPolicy: { uiConfirmation: 'policy' },
  ...(id === 'automation.run.move' ? { approvalPresentation: {
    summary: (input, context) => {
      const move = AutomationOccurrenceInputSchemas['automation.run.move'].safeParse(input).data;
      if (!move) return null;
      return 'presetTarget' in move
        ? phrase(context, 'Run this scheduled date in the cloud, only this time. It may start a cloud computer, which can cost money.')
        : phrase(context, 'Run this scheduled date on another computer, only this time.');
    },
    referenceForField: (path, _value, input) => {
      const move = AutomationOccurrenceInputSchemas['automation.run.move'].safeParse(input).data;
      if (!move) return undefined;
      if (path === 'presetTarget.presetId' && 'presetTarget' in move) {
        return { kind: 'machinePreset', id: move.presetTarget.presetId, homeId: move.presetTarget.homeId };
      }
      if (path === 'machineId' && 'machineId' in move) {
        return { kind: 'machine', id: move.machineId, unavailableWithoutName: true };
      }
      return undefined;
    },
  } } satisfies Pick<PreNormalizedActionSpec, 'approvalPresentation'> : {}),
  safety: 'danger', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', placements: [],
  surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
  toolExposure: { mcp: 'discoverable_only' },
  bindings: { mcpToolName: id.replaceAll('.', '_') },
  cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
  inputSchema: AutomationOccurrenceInputSchemas[id], outputSchema: AutomationOccurrenceOutputSchemas[id],
  inputHints: {
    description: descriptions[id],
    fields: [{ path: 'runId', title: 'Occurrence Run ID', widget: 'text', required: true },
    ...(id !== 'automation.run.reply_handoff.retry'
      ? [{ path: 'expectedRevision', title: 'Reviewed Run revision', widget: 'number' as const, required: true }] : []),
    ...(id === 'automation.run.move' ? [
      { path: 'machineId', title: 'Destination computer ID', widget: 'text' as const, required: false },
      { path: 'presetTarget.homeId', title: 'Home of the cloud computer', widget: 'text' as const, required: false },
      { path: 'presetTarget.presetId', title: 'Cloud computer', widget: 'text' as const, required: false },
    ] : [])] },
} satisfies PreNormalizedActionSpec));
}

export const AUTOMATION_OCCURRENCE_ACTION_SPECS: ReturnType<typeof createAutomationOccurrenceActionSpecs> = lazyActionSpecArray(createAutomationOccurrenceActionSpecs);
