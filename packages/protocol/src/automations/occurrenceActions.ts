import { z } from '../zodRuntimePolicy.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { AutomationV3RunMoveRequestSchema, AutomationV3RunMutationResponseSchema, AutomationV3RunReplyHandoffRedeliverRequestSchema, AutomationV3RunUndoSkipRequestSchema } from './automationApiV3.js';
import { AUTOMATION_OCCURRENCE_ACTION_IDS, type AutomationOccurrenceActionId } from './occurrenceActionIds.js';
export { AUTOMATION_OCCURRENCE_ACTION_IDS, type AutomationOccurrenceActionId } from './occurrenceActionIds.js';

export const AutomationOccurrenceActionIdSchema = lazyZodSchema(() => z.enum(AUTOMATION_OCCURRENCE_ACTION_IDS));
const run = lazyZodSchema(() => z.strictObject({ runId: z.string().check(z.trim(), z.minLength(1)) }));
const redeliver = lazyZodSchema(() => z.strictObject({ ...run.shape, ...AutomationV3RunReplyHandoffRedeliverRequestSchema.shape }));
const move = lazyZodSchema(() => z.strictObject({ ...run.shape, ...AutomationV3RunMoveRequestSchema.shape }));
const undoSkip = lazyZodSchema(() => z.strictObject({ ...run.shape, ...AutomationV3RunUndoSkipRequestSchema.shape }));
export const AutomationOccurrenceInputSchemas = {
  'automation.run.reply_handoff.retry': run,
  'automation.run.result.redeliver': redeliver,
  'automation.run.move': move,
  'automation.run.undo_skip': undoSkip,
} as const;
export const AutomationOccurrenceOutputSchemas = lazyDefinition(() => ({
  'automation.run.reply_handoff.retry': AutomationV3RunMutationResponseSchema,
  'automation.run.result.redeliver': AutomationV3RunMutationResponseSchema,
  'automation.run.move': AutomationV3RunMutationResponseSchema,
  'automation.run.undo_skip': AutomationV3RunMutationResponseSchema,
} as const));
export type AutomationOccurrenceInput = z.infer<typeof run> | z.infer<typeof redeliver> | z.infer<typeof move> | z.infer<typeof undoSkip>;

/** Existing V3 routes remain the only mutation writers. Home authority comes from the captured transport. */
export function automationOccurrenceRequest(actionId: AutomationOccurrenceActionId, raw: AutomationOccurrenceInput) {
  switch (actionId) {
    case 'automation.run.reply_handoff.retry': {
      const { runId } = AutomationOccurrenceInputSchemas[actionId].parse(raw);
      return { path: `/v3/automations/runs/${encodeURIComponent(runId)}/retry-reply-handoff`, body: undefined };
    }
    case 'automation.run.result.redeliver': {
      const { runId, ...body } = AutomationOccurrenceInputSchemas[actionId].parse(raw);
      return { path: `/v3/automations/runs/${encodeURIComponent(runId)}/deliver-result-again`, body };
    }
    case 'automation.run.move': {
      const { runId, ...body } = AutomationOccurrenceInputSchemas[actionId].parse(raw);
      return { path: `/v3/automations/runs/${encodeURIComponent(runId)}/move`, body };
    }
    case 'automation.run.undo_skip': {
      const { runId, ...body } = AutomationOccurrenceInputSchemas[actionId].parse(raw);
      return { path: `/v3/automations/runs/${encodeURIComponent(runId)}/undo-skip`, body };
    }
  }
}
