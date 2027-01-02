import {
  AutomationEventAdmitDefinitionSelectorV1Schema,
  type AutomationEventAdmitDefinitionSelectorV1,
} from './automationEventAdmissionSelectorV1.js';

import {
  defineProtocolLiteral,
  defineProtocolObject,
  defineProtocolUnion,
} from '../plugins/actions/protocolComposableSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

import { AutomationIdV1Schema } from './automationIdV1.js';
import { AutomationSourceSelectorIdV1ProtocolSchema } from './automationEventJsonBoundsV1.js';
import {
  AutomationTriggerIdProtocolSchema,
  AutomationTriggerRevisionProtocolSchema,
} from './automationTriggerIdentity.js';

export const HOME_AUTOMATION_HISTORY_GAP_RESET_PATH_V1 = '/v3/automations/triggers/history-gap-reset';

/**
 * One canonical strict Action declaration contract. Its executable Zod
 * counterpart retains the incumbent branded identity projections below.
 */
const PluginEventAutomationHistoryGapResetActionInputV1Contract = defineProtocolObject({
  automationId: AutomationIdV1Schema,
  triggerId: AutomationTriggerIdProtocolSchema,
  triggerRevision: AutomationTriggerRevisionProtocolSchema,
  sourceSelectorId: AutomationSourceSelectorIdV1ProtocolSchema,
}, { policy: 'closed' });

/** One canonical strict Action outcome contract. */
const PluginEventAutomationHistoryGapResetActionResultV1Contract = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('baselined') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('noHistoryGap') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('stale') }, { policy: 'closed' }),
]);

/**
 * Host-filled input for an Event source's exact, current history-gap recovery
 * Action. Provider configuration and checkpoint state intentionally remain
 * outside the Action surface.
 */
export const PluginEventAutomationHistoryGapResetActionInputV1Schema =
  AutomationEventAdmitDefinitionSelectorV1Schema;
export type PluginEventAutomationHistoryGapResetActionInputV1 = AutomationEventAdmitDefinitionSelectorV1;

/** A recovery either changed the current gap or observed a safe no-op. */
export const PluginEventAutomationHistoryGapResetActionResultV1Schema =
  asProtocolZod(PluginEventAutomationHistoryGapResetActionResultV1Contract);
export type PluginEventAutomationHistoryGapResetActionResultV1 = ReturnType<
  typeof PluginEventAutomationHistoryGapResetActionResultV1Schema.parse
>;

/**
 * Exact Action declaration schemas. Manifest ingestion compares these through
 * the canonical JSON comparison owner before the cold catalog can bind them.
 */
export const PluginEventAutomationHistoryGapResetActionInputV1JsonSchema =
  /* @__PURE__ */ (() => PluginEventAutomationHistoryGapResetActionInputV1Contract.jsonSchema)();

export const PluginEventAutomationHistoryGapResetActionResultV1JsonSchema =
  /* @__PURE__ */ (() => PluginEventAutomationHistoryGapResetActionResultV1Contract.jsonSchema)();
