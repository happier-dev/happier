import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { AUTOMATION_OCCURRENCE_ACTION_IDS, AutomationOccurrenceInputSchemas, AutomationOccurrenceOutputSchemas } from '../../automations/occurrenceActions.js';

const titles = {
  'automation.run.reply_handoff.retry': 'Retry Automation reply handoff',
  'automation.run.result.redeliver': 'Deliver Automation result again',
  'automation.run.move': 'Move Automation occurrence',
} as const;
const descriptions = {
  'automation.run.reply_handoff.retry': 'Requeue the blocked reply handoff using its existing frozen delivery identity.',
  'automation.run.result.redeliver': 'Send the accepted result to the same conversation as a new delivery, for the exact Run revision reviewed.',
  'automation.run.move': 'Move the reviewed queued occurrence to another computer.',
} as const;
function createAutomationOccurrenceActionSpecs() {
  return AUTOMATION_OCCURRENCE_ACTION_IDS.map(id => ({
  id, title: titles[id],
  description: descriptions[id],
  approval: { result: 'optional', flow: 'deferred' },
  approvalPolicy: { uiConfirmation: 'policy' },
  safety: 'danger', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', placements: [],
  surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
  toolExposure: { mcp: 'discoverable_only' },
  bindings: { mcpToolName: id.replaceAll('.', '_') },
  cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
  inputSchema: AutomationOccurrenceInputSchemas[id], outputSchema: AutomationOccurrenceOutputSchemas[id],
  inputHints: {
    description: id === 'automation.run.move' ? descriptions[id] : id === 'automation.run.result.redeliver'
      ? 'Send the accepted Automation result to the same conversation as a new delivery.'
      : 'Retry handing off a blocked Automation reply using its existing delivery record.',
    fields: [{ path: 'runId', title: 'Occurrence Run ID', widget: 'text', required: true },
    ...(id !== 'automation.run.reply_handoff.retry'
      ? [{ path: 'expectedRevision', title: 'Reviewed Run revision', widget: 'number' as const, required: true }] : []),
    ...(id === 'automation.run.move' ? [{ path: 'machineId', title: 'Destination computer ID', widget: 'text' as const, required: true }] : [])] },
} satisfies PreNormalizedActionSpec));
}

export const AUTOMATION_OCCURRENCE_ACTION_SPECS: ReturnType<typeof createAutomationOccurrenceActionSpecs> = lazyActionSpecArray(createAutomationOccurrenceActionSpecs);
