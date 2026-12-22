import { ScmDiffSummaryModelOutputSchema, normalizeScmDiffSummaryModelOutput } from '@happier-dev/protocol/scm/diffSummary';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { normalizePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { buildClosedNativeOutputSchema } from '@/agent/executionRuns/profiles/shared/nativeOutputSchema';
import type { ScmDiffSummaryModelOutput } from '@happier-dev/protocol';

import { parseTrailingJsonObject } from '@/agent/executionRuns/profiles/shared/parseTrailingJsonObject';
import { redactTranscriptSecretsExcept } from '@/api/session/client/transport/transcriptSecretRedaction';

export type DiffSummaryModelOutput = ScmDiffSummaryModelOutput;

let portableOutputSchema: PluginJsonSchemaV2 | undefined;
function readPortableOutputSchema() {
  return portableOutputSchema ??= normalizePluginJsonSchema(zodSchemaToJsonSchemaObject(ScmDiffSummaryModelOutputSchema, { target: 'draft-7' }));
}

let nativeOutputSchema: PluginJsonSchemaV2 | undefined;
export function buildNativeDiffSummaryOutputSchema() {
  return nativeOutputSchema ??= buildClosedNativeOutputSchema(readPortableOutputSchema());
}

/** Decode the native null marker only at optional fields in the model's actual contract. */
function omitOptionalModelNulls(value: unknown, schema: PluginJsonSchemaV2): unknown {
  if (Array.isArray(value) && schema.items && !Array.isArray(schema.items)) {
    const itemSchema = schema.items;
    return value.map(item => omitOptionalModelNulls(item, itemSchema));
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !schema.properties) return value;
  const fields = schema.properties;
  return Object.fromEntries(Object.entries(value).flatMap(([key, field]) => {
    const fieldSchema = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!fieldSchema) return [[key, field]];
    if (field === null && !schema.required?.includes(key)) return [];
    return [[key, omitOptionalModelNulls(field, fieldSchema)]];
  }));
}

export function parseDiffSummaryModelOutput(
  rawText: string,
  context?: Parameters<typeof normalizeScmDiffSummaryModelOutput>[1],
  targetedWalkthroughBase?: Pick<NonNullable<ScmDiffSummaryModelOutput['walkthrough']>, 'title' | 'intro'>,
): DiffSummaryModelOutput | null {
  // The shared Run-output reader tolerates the prose or code fence a model puts around its JSON.
  // The strict protocol schema below remains the contract.
  let parsed = parseTrailingJsonObject(rawText);
  // A selected-stop turn owns only its stops. The saved owner supplies the unchanged reading fields
  // before the same strict schema admits the output; explicit malformed fields still fail.
  if (targetedWalkthroughBase && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const walkthrough = 'walkthrough' in parsed ? parsed.walkthrough
      : 'stops' in parsed && Array.isArray(parsed.stops) ? parsed : undefined;
    if (walkthrough && typeof walkthrough === 'object' && !Array.isArray(walkthrough)) {
      parsed = { ...('walkthrough' in parsed ? parsed : {}),
        walkthrough: { title: targetedWalkthroughBase.title, intro: targetedWalkthroughBase.intro, ...walkthrough } };
    }
  }

  let result = ScmDiffSummaryModelOutputSchema.safeParse(parsed);
  if (!result.success) {
    result = ScmDiffSummaryModelOutputSchema.safeParse(omitOptionalModelNulls(parsed, readPortableOutputSchema()));
  }
  if (!result.success) return null;
  try {
    return redactDiffSummaryProse(context ? normalizeScmDiffSummaryModelOutput(result.data, context) : result.data);
  } catch { return null; }
}

/**
 * Masks the model's prose after the exact output was validated against the comparison. Stop, group
 * and change references, caption anchors and finding identities stay exact for their readers.
 */
function redactDiffSummaryProse(model: DiffSummaryModelOutput): DiffSummaryModelOutput {
  const { walkthrough, commitPlan, reviewExplanations } = model;
  return {
    ...redactTranscriptSecretsExcept(model, ['walkthrough', 'commitPlan', 'reviewExplanations']),
    ...(walkthrough ? { walkthrough: {
      ...redactTranscriptSecretsExcept(walkthrough, ['stops', 'otherChangeRefs']),
      stops: walkthrough.stops.map(stop => ({
        ...redactTranscriptSecretsExcept(stop, ['id', 'changeRefs', 'importance', 'captions', 'findingRefs', 'reviewExplanations']),
        ...(stop.captions ? { captions: stop.captions.map(caption =>
          redactTranscriptSecretsExcept(caption, ['changeRef', 'side', 'startLine', 'endLine'])) } : {}),
        ...(stop.reviewExplanations ? { reviewExplanations: stop.reviewExplanations.map(explanation =>
          redactTranscriptSecretsExcept(explanation, ['findingRefs', 'provenance'])) } : {}),
      })),
    } } : {}),
    ...(commitPlan ? { commitPlan: { ...commitPlan, groups: commitPlan.groups.map(group =>
      redactTranscriptSecretsExcept(group, ['id', 'changeRefs'])) } } : {}),
    ...(reviewExplanations ? { reviewExplanations: reviewExplanations.map(explanation =>
      redactTranscriptSecretsExcept(explanation, ['stopId'])) } : {}),
  };
}
