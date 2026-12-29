import { deriveRunStartChoicesReceiptKeyV1 } from '../../crypto/keyDerivation.js';
import { decryptSecretStringV1, encryptSecretStringV1 } from '../../crypto/settingsSecretStringsV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { RunStartEnvironmentSelectorV1Schema } from '../../workflows/workflowRunSignInsV1.js';
import { deriveExecutionRunIdFromActionRequestId } from './runPrimitives.js';
import { ReviewReviewerChangeV1Schema, type ReviewEngineReviewerSelectionV1 } from '../../reviews/reviewStart.js';
import { z } from '../../zodRuntimePolicy.js';

const choiceSchema = lazyZodSchema(() => z.strictObject({
  selector: RunStartEnvironmentSelectorV1Schema,
  sources: z.record(z.string(), z.nullable(z.string())),
}));

export type RunStartChoiceV1 = z.infer<typeof choiceSchema>;
const reviewChoiceSchema = lazyZodSchema(() => z.object({
  reviewId: z.string().check(z.minLength(1)),
}));
const reviewerChoiceSchema = lazyZodSchema(() => z.strictObject({ reviewer: ReviewReviewerChangeV1Schema }));
const choicesSchema = lazyZodSchema(() => z.array(z.union([choiceSchema, reviewChoiceSchema, reviewerChoiceSchema])));
type ReceiptChoice = z.infer<typeof choicesSchema>[number];
type ReceiptScope = Parameters<typeof deriveRunStartChoicesReceiptKeyV1>[1];

export function sealRunStartChoicesReceiptV1(
  contentRoot: Uint8Array,
  scope: ReceiptScope,
  choices: readonly ReceiptChoice[],
  randomBytes: (length: number) => Uint8Array,
): string {
  const key = deriveRunStartChoicesReceiptKeyV1(contentRoot, scope);
  try {
    return encryptSecretStringV1(JSON.stringify(choices), key, randomBytes).c;
  } finally {
    key.fill(0);
  }
}

export function sealReviewRunnerChoiceV1(
  contentRoot: Uint8Array,
  admission: Omit<ReceiptScope, 'runId'> & Readonly<{ requestId: string }>,
  reviewer: ReviewEngineReviewerSelectionV1,
  randomBytes: (length: number) => Uint8Array,
): string {
  return sealRunStartChoicesReceiptV1(contentRoot,
    { ...admission, runId: deriveExecutionRunIdFromActionRequestId(admission.requestId) },
    [{ reviewer }], randomBytes);
}

export function openRunStartChoicesReceiptV1(
  contentRoot: Uint8Array,
  scope: ReceiptScope,
  receipt: string,
): ReceiptChoice[] | null {
  const key = deriveRunStartChoicesReceiptKeyV1(contentRoot, scope);
  try {
    const opened = decryptSecretStringV1({ t: 'enc-v1', c: receipt }, key);
    return opened === null ? null : choicesSchema.safeParse(JSON.parse(opened)).data ?? null;
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}
