import type { JsonValue, PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import {
  defineProtocolLiteral,
  defineProtocolArray,
  defineProtocolJsonValue,
  defineProtocolObject,
  defineProtocolUnion,
  TriageIdentifierV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import { ScmComparisonSourceProtocolSchema } from '@happier-dev/plugin-sdk/scm';
import {
  TriageConfiguredSourceInstanceV1Schema,
  TriageEntryLocatorV1Schema,
  TriageEntryRefV1Schema,
  TriageExactReadContentWithheldReasonV1Schema,
  TriageSourceInstanceIdV1Schema,
  TriageSourceFailureV1Schema,
  TriageTaskFieldChoicesV1Schema,
  TriageTaskFieldsV1Schema,
  TriageInvestigationDefaultsV1Schema,
  type TriageEntryRefV1,
  TriagePullRequestReviewRevisionV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { disconnectedSourceError, sourceResourceReadError, triageExactReadContentWithheldError } from '../sourceResourceFailure.js';
import { sameTriageEntryReference } from '../corpus/identity/components.js';
import { TriageProjectedObservationV1Schema } from './listEntriesProtocol.js';

const exactEntryInput = {
  v: defineProtocolLiteral(1),
  entryRef: TriageEntryRefV1Schema,
  sourceInstanceId: TriageSourceInstanceIdV1Schema,
  /** Private exact row address from source admission; never configuration authority. */
  sourceInstanceRowId: TriageIdentifierV1ProtocolSchema.optional(),
  lastKnownLocator: TriageEntryLocatorV1Schema.optional(),
  /** Exact edit recovery only; full field values never enter the list projection. */
  includeTaskFields: defineProtocolLiteral(true).optional(),
  /** The opened detail's field directories; never read for a list row. */
  includeTaskFieldChoices: defineProtocolLiteral(true).optional(),
};
export const TriageReadPullRequestStatusInputV1Schema = defineProtocolObject(exactEntryInput, { policy: 'closed' });
export const TriageReobserveEntryInputV1Schema = defineProtocolObject({
  ...exactEntryInput,
  /** A Session PR review requires an available observation with a comparison. */
  forSessionPullRequest: defineProtocolLiteral(true).optional(),
  includeComparisonSource: defineProtocolLiteral(true).optional(),
  /** The source authority retained by an admitted Event review starter. */
  configuredSource: TriageConfiguredSourceInstanceV1Schema.optional(),
  /** A link's title and state; a source that cannot answer less is read in full. */
  summaryOnly: defineProtocolLiteral(true).optional(),
  comparisonHeadSha: TriageIdentifierV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageReobserveEntryActionInputV1 = ReturnType<
  typeof TriageReobserveEntryInputV1Schema.parse
>;

export const TriageReobserveEntryResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('observed'),
    entryRef: TriageEntryRefV1Schema,
    observation: TriageProjectedObservationV1Schema,
    /** The instance admitted for the manual Session PR Review. */
    instance: TriageConfiguredSourceInstanceV1Schema.optional(),
    taskFields: TriageTaskFieldsV1Schema.optional(),
    taskFieldChoices: TriageTaskFieldChoicesV1Schema.optional(),
    investigationDefaults: TriageInvestigationDefaultsV1Schema.optional(),
    comparisonSource: ScmComparisonSourceProtocolSchema.optional(),
    comparisonRevision: TriagePullRequestReviewRevisionV1Schema.optional(),
    detailData: defineProtocolJsonValue().optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('present_content_withheld'),
    entryRef: TriageEntryRefV1Schema,
    reason: TriageExactReadContentWithheldReasonV1Schema,
  }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('unavailable'), failure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('rejected') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('invalidCaller') }, { policy: 'closed' }),
]);
export type TriageReobserveEntryActionResultV1 = ReturnType<
  typeof TriageReobserveEntryResultV1Schema.parse
>;

export const TriageReobserveDispatchInputV1Schema = defineProtocolUnion([
  TriageReobserveEntryInputV1Schema,
  defineProtocolObject({ v: defineProtocolLiteral(1), blockers: defineProtocolArray(TriageEntryRefV1Schema) }, { policy: 'closed' }),
]);
export type TriageReobserveDispatchInputV1 = ReturnType<typeof TriageReobserveDispatchInputV1Schema.parse>;

export const TriageReobserveDispatchResultV1Schema = defineProtocolUnion([
  TriageReobserveEntryResultV1Schema,
  defineProtocolObject({
    kind: defineProtocolLiteral('blocker_states'),
    states: defineProtocolArray(defineProtocolUnion([
      defineProtocolLiteral('open'), defineProtocolLiteral('closed'), defineProtocolLiteral(null),
    ])),
  }, { policy: 'closed' }),
]);
export type TriageReobserveDispatchResultV1 = ReturnType<typeof TriageReobserveDispatchResultV1Schema.parse>;

export const TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 = 'entries/reobserve-v1';

/** The existing exact Triage read, retaining a present observation for the selected connection. */
export async function readTriageExactEntryObservation(
  host: Readonly<{ executeAction(action: string, input: JsonValue, options?: PluginCancellationOptions): Promise<unknown> }>,
  entryRef: TriageEntryRefV1,
  source: Readonly<{ sourceInstanceId: string; sourceInstanceRowId?: string; lastKnownLocator?: ReturnType<typeof TriageEntryLocatorV1Schema.parse> }>,
  options?: PluginCancellationOptions & Readonly<{ includeTaskFields?: true; required?: true }>,
) {
  const result = TriageReobserveEntryResultV1Schema.parse(await host.executeAction(
    TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, {
      v: 1, entryRef, sourceInstanceId: source.sourceInstanceId,
      ...(source.sourceInstanceRowId ? { sourceInstanceRowId: source.sourceInstanceRowId } : {}),
      ...(source.lastKnownLocator ? { lastKnownLocator: source.lastKnownLocator } : {}),
      ...(options?.includeTaskFields ? { includeTaskFields: true } : {}),
    }, options,
  ));
  if (options?.required && result.kind === 'present_content_withheld') throw triageExactReadContentWithheldError(result.reason);
  const exact = result.kind === 'observed' && sameTriageEntryReference(result.entryRef, entryRef)
    && result.observation.sourceInstanceId === source.sourceInstanceId ? result : null;
  if (exact?.observation.outcome.kind !== 'present') {
    if (options?.required) {
      const failure = result.kind === 'unavailable' ? result.failure
        : exact?.observation.outcome.kind === 'unresolved' ? exact.observation.outcome.failure : undefined;
      throw failure ? sourceResourceReadError(failure) : disconnectedSourceError();
    }
    return null;
  }
  return {
    entryRef: exact.entryRef, ...exact.observation, outcome: exact.observation.outcome,
    ...(exact.taskFields === undefined ? {} : { taskFields: exact.taskFields }),
  };
}
