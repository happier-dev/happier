import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StoredJsonContentEnvelopeSchema, type StoredJsonContentEnvelope } from '../storage/storedJsonContentEnvelope.js';
import { BinaryBlobReferenceV1Schema } from '../storage/binaryBlobV1.js';
import { z } from '../zodRuntimePolicy.js';
import { DiscussionCanvasBuildPictureFieldsV1Schema } from '../discussions/content.js';

const positiveInteger = () => z.number().check(z.int(), z.positive());

export const ArtifactDesignBuildPictureV1Schema = lazyZodSchema(() => z.extend(BinaryBlobReferenceV1Schema, {
  width: positiveInteger(),
  height: positiveInteger(),
}));

/** The resource owner can enumerate picture references during an Account mode switch. */
export const ArtifactDesignBuildPictureReferencesV1Schema = lazyZodSchema(() => z.object({
  views: z.array(z.object({
    reference: z.optional(z.object(BinaryBlobReferenceV1Schema.shape)),
    built: z.optional(z.object(BinaryBlobReferenceV1Schema.shape)),
  })),
}));

export const ArtifactDesignBuildNumberV1Schema = lazyZodSchema(positiveInteger);
const decisionVersion = () => z.number().check(z.int(), z.nonnegative());

const decisionId = () => z.string().check(z.minLength(1));
const drawingCoordinate = () => z.number().check(z.minimum(0), z.maximum(1));
const recordAddress = { sessionId: decisionId(), at: decisionVersion() };

export const DesignBuildRepairV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('repair'), ...recordAddress, observationId: decisionId() }),
  z.strictObject({ kind: z.literal('repair'), ...recordAddress, drawing: z.strictObject({
    viewId: z.optional(decisionId()),
    strokes: DiscussionCanvasBuildPictureFieldsV1Schema.shape.strokes,
    place: z.strictObject({ x: drawingCoordinate(), y: drawingCoordinate(), width: drawingCoordinate(), height: drawingCoordinate() }),
    words: z.string().check(z.minLength(1)),
  }) }),
]));
export type DesignBuildRepairV1 = z.output<typeof DesignBuildRepairV1Schema>;

export const DesignBuildChangeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('change'), ...recordAddress, observationId: decisionId(), inputId: decisionId(),
}));
export type DesignBuildChangeV1 = z.output<typeof DesignBuildChangeV1Schema>;

export const DesignBuildFailedLookV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('failedLook'), ...recordAddress,
  title: z.string().check(z.minLength(1)),
  reason: z.string().check(z.minLength(1)),
  viewIds: z.array(decisionId()),
  targets: z.optional(z.strictObject({
    selection: StrictJsonValueSchema,
    views: z.array(z.strictObject({
      id: decisionId(), frameId: decisionId(), viewportId: decisionId(), modeId: decisionId(), state: z.optional(z.string()),
    })).check(z.minLength(1)),
  })),
}));
export type DesignBuildFailedLookV1 = z.output<typeof DesignBuildFailedLookV1Schema>;

export const DesignBuildDecisionsV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  decisions: z.record(decisionId(), z.enum(['accepted', 'reopened'])),
  repairs: z.optional(z.array(z.union([DesignBuildRepairV1Schema, DesignBuildChangeV1Schema]))),
  failedLook: z.optional(DesignBuildFailedLookV1Schema),
}));
export type DesignBuildDecisionsV1 = z.output<typeof DesignBuildDecisionsV1Schema>;

const decisionHistory = () => z.strictObject({
  incomplete: z.boolean(),
  earlier: z.array(z.strictObject({
    number: ArtifactDesignBuildNumberV1Schema,
    manifest: StoredJsonContentEnvelopeSchema,
    decisions: StoredJsonContentEnvelopeSchema,
  })),
});

export const ArtifactDesignBuildDecisionWriteV1Schema = lazyZodSchema(() => z.strictObject({
  expectedVersion: decisionVersion(),
  decisions: StoredJsonContentEnvelopeSchema,
}));

const storedBuild = {
  number: ArtifactDesignBuildNumberV1Schema,
  createdAt: z.number().check(z.int(), z.nonnegative()),
  bytes: z.number().check(z.int(), z.nonnegative()),
};

export const ArtifactDesignBuildSummariesV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  builds: z.array(z.strictObject(storedBuild)),
  newestBuildNumber: z.optional(z.nullable(ArtifactDesignBuildNumberV1Schema)),
})));
export type ArtifactDesignBuildSummaryV1 = z.infer<typeof ArtifactDesignBuildSummariesV1Schema>['builds'][number];

export const ArtifactDesignBuildStoredV1Schema = lazyZodSchema(() => z.strictObject({
  ...storedBuild, manifest: StoredJsonContentEnvelopeSchema,
  decisionSnapshot: z.optional(z.strictObject({
    version: decisionVersion(),
    decisions: z.optional(StoredJsonContentEnvelopeSchema),
  })),
  decisionHistory: z.optional(decisionHistory()),
  laterBuilds: z.optional(z.strictObject({
    incomplete: z.boolean(),
    entries: z.array(z.strictObject({
      number: ArtifactDesignBuildNumberV1Schema,
      createdAt: storedBuild.createdAt,
      manifest: StoredJsonContentEnvelopeSchema,
    })),
  })),
}));
export const ArtifactDesignBuildStoredV1AnswerSchema: typeof ArtifactDesignBuildStoredV1Schema =
  createAnswerReadSchema(ArtifactDesignBuildStoredV1Schema);
export type ArtifactDesignBuildStoredV1 = z.infer<typeof ArtifactDesignBuildStoredV1Schema>;
export const ArtifactDesignBuildListV1Schema = lazyZodSchema(() => z.strictObject({
  builds: z.array(ArtifactDesignBuildStoredV1Schema),
}));
export const ArtifactDesignBuildListV1AnswerSchema: typeof ArtifactDesignBuildListV1Schema =
  createAnswerReadSchema(ArtifactDesignBuildListV1Schema);
export const ArtifactDesignBuildNumberResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  number: ArtifactDesignBuildNumberV1Schema,
})));

/** Open the decision projection independently in each client using the admitted Artifact codec. */
export async function openArtifactDesignBuildDecisionData(
  { decisionSnapshot, decisionHistory, laterBuilds }: Pick<ArtifactDesignBuildStoredV1, 'decisionSnapshot' | 'decisionHistory' | 'laterBuilds'>,
  tryOpen: (content: StoredJsonContentEnvelope) => unknown | Promise<unknown>,
) {
  const opened = decisionSnapshot?.decisions && await tryOpen(decisionSnapshot.decisions);
  const snapshot = decisionSnapshot && (!decisionSnapshot.decisions || opened !== undefined)
    ? { version: decisionSnapshot.version, ...(opened === undefined ? {} : { decisions: opened }) }
    : undefined;
  if (!decisionHistory) return snapshot ? { decisionSnapshot: snapshot } : {};

  const earlier = [];
  let { incomplete } = decisionHistory;
  for (const entry of decisionHistory.earlier) {
    const manifest = await tryOpen(entry.manifest);
    const decisions = await tryOpen(entry.decisions);
    if (manifest === undefined || decisions === undefined) incomplete = true;
    else earlier.push({ number: entry.number, manifest, decisions });
  }
  const later = [];
  let laterIncomplete = laterBuilds?.incomplete ?? false;
  for (const entry of laterBuilds?.entries ?? []) {
    const manifest = await tryOpen(entry.manifest);
    if (manifest === undefined) laterIncomplete = true;
    else later.push({ ...entry, manifest });
  }
  return {
    ...(snapshot ? { decisionSnapshot: snapshot } : {}),
    decisionHistory: { earlier, incomplete },
    ...(laterBuilds ? { laterBuilds: { entries: later, incomplete: laterIncomplete } } : {}),
  };
}
