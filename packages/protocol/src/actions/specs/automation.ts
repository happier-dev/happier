import type { PreNormalizedActionSpec } from './definition.js';
import { AutomationConversationActionInputSchemasV1, AutomationConversationActionOutputSchemasV1, type AutomationConversationActionIdV1, AutomationEventActionInputSchemasV1, AutomationEventActionOutputSchemasV1, type AutomationEventActionIdV1 } from '../../automations/automationActionSpecsV1.js';
import { AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1 } from '../actionIds.js';
import { AUTOMATION_PREFERRED_SLOT_PATH_V1, AutomationPreferredSlotRequestV1Schema,
  AutomationSchedulePreviewResultSchema } from '../../automations/automationSchedule.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { homeDomainActionRow } from './homeDomainRow.js';

export const AUTOMATION_PREFERRED_SLOT_ACTION_SPECS = lazyActionSpecArray(() => [{
  ...homeDomainActionRow({
    id: AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1,
    title: 'Find a preferred Automation slot',
    description: 'Resolve a preferred local time using the saved Automation schedule rules.',
    safety: 'safe', sideEffectClass: 'read', approval: { result: 'none' },
    path: AUTOMATION_PREFERRED_SLOT_PATH_V1,
    inputSchema: AutomationPreferredSlotRequestV1Schema, outputSchema: AutomationSchedulePreviewResultSchema,
  }),
  surfaces: { ui: false, voice: false, agent: false, mcp: false, cli: false, rpc: false },
}] as const satisfies readonly PreNormalizedActionSpec[]);

export const AUTOMATION_EVENT_ACTION_TITLES: Readonly<Record<AutomationEventActionIdV1, string>> = Object.freeze({
  'automation.event.sources.list': 'List Automation Event sources',
  'automation.event.admit': 'Admit Automation Event occurrence',
  'automation.event.source.status.report': 'Report Automation Event source status',
});

export function createAutomationEventActionSpec(actionId: AutomationEventActionIdV1): PreNormalizedActionSpec {
  const readOnly = actionId === 'automation.event.sources.list';
  return {
    id: actionId, executionPlacement: 'account', approval: { result: 'none' },
    title: AUTOMATION_EVENT_ACTION_TITLES[actionId],
    description: 'Read or update Event Automation state through the canonical Automation owner.',
    // Occurrences inherit the persisted trigger's approval; source telemetry
    // records that admitted runtime's health. Explicit Action policy still applies.
    safety: 'safe',
    placements: [],
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: false,
    },
    returnsContent: 'none',
    sideEffectClass: readOnly ? 'read' : 'write', changesAccount: false,
    outputSchema: AutomationEventActionOutputSchemasV1[actionId],
    inputSchema: AutomationEventActionInputSchemasV1[actionId],
    inputHints: { fields: [] },
  };
}

export const AUTOMATION_CONVERSATION_ACTION_TITLES: Readonly<
  Record<AutomationConversationActionIdV1, string>
> = Object.freeze({
  'automation.conversation.targets.list': 'List Automation conversation targets',
  'automation.conversation.target.verify': 'Verify Automation conversation target',
  'automation.conversation.admit': 'Admit Automation conversation occurrence',
});

export function createAutomationConversationActionSpec(
  actionId: AutomationConversationActionIdV1,
): PreNormalizedActionSpec {
  const readOnly = actionId === 'automation.conversation.targets.list'
    || actionId === 'automation.conversation.target.verify';
  const description = actionId === 'automation.conversation.targets.list'
    ? 'List current selectable Automation conversation targets through the canonical Automation owner.'
    : readOnly
      ? 'Verify an Automation conversation target through the canonical Automation owner.'
      : 'Admit a conversation occurrence through the canonical Automation owner.';
  return {
    id: actionId, executionPlacement: 'account', approval: { result: 'none' },
    title: AUTOMATION_CONVERSATION_ACTION_TITLES[actionId],
    description,
    // The persisted conversation trigger owns approval, not each occurrence.
    safety: 'safe',
    placements: [],
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: false,
    },
    sideEffectClass: readOnly ? 'read' : 'write', changesAccount: !readOnly && actionId !== 'automation.conversation.admit',
    outputSchema: AutomationConversationActionOutputSchemasV1[actionId],
    inputSchema: AutomationConversationActionInputSchemasV1[actionId],
    inputHints: { fields: [] },
  };
}
