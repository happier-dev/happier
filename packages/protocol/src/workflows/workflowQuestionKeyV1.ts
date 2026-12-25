import { approvalArtifactBodyMatchesHeaderV1 } from '../approvals/approvalArtifactHeaderV1.js';
import type { ArtifactBodyV1 } from '../artifacts/artifactBinaryV1.js';
import { encodeBase64 } from '../crypto/base64.js';
import { deriveWorkflowQuestionDataKeyV1, deriveWorkflowRunQuestionKeyV1 } from '../crypto/keyDerivation.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

type Header = Readonly<Record<string, unknown>>;
/** The part of a stored request that names the Run that asked. */
type AskingRun = Readonly<{ v: number; executionOriginV1?: Readonly<{ caller?: Readonly<{ kind?: string; runId?: string }> }> }>;

/** The Run on another person's computer that asks, written in the question's own sealed header. */
const WorkflowQuestionRunV1Schema = lazyZodSchema(() => z.object({ homeId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)) }));
export type WorkflowQuestionRunV1 = z.infer<typeof WorkflowQuestionRunV1Schema>;

export const nameWorkflowQuestionRunV1 = <H extends Header>(header: H, workflowQuestion: WorkflowQuestionRunV1) => ({ ...header, workflowQuestion });

/** An answer or a later state of the question still names its Run. */
export function keepWorkflowQuestionRunV1<H extends Header>(previous: Header, next: H): H {
  const { workflowQuestion } = previous;
  return workflowQuestion === undefined ? next : { ...next, workflowQuestion };
}

/**
 * Everybody can seal something to a person's public key. A question of their Run on another person's computer therefore
 * counts only with the key their own devices derive for exactly this question. Every other item passes.
 */
export function isWorkflowQuestionConfirmedV1(input: Readonly<{
  /** The Account's current content root. Without it nothing can be confirmed. */
  contentRoot: Uint8Array | null;
  artifactId: string;
  header: Header;
  body?: ArtifactBodyV1 | null;
  dataKey: Uint8Array;
}>): boolean {
  if (input.header.workflowQuestion === undefined) return true;
  const run = WorkflowQuestionRunV1Schema.safeParse(input.header.workflowQuestion);
  if (!run.success || !input.contentRoot) return false;
  const request: AskingRun | undefined = approvalArtifactBodyMatchesHeaderV1(input.header, input.body)?.request;
  const caller = request?.executionOriginV1?.caller;
  if (request && !(caller?.kind === 'workflowRun' && caller.runId === run.data.runId)) return false;
  const runKey = deriveWorkflowRunQuestionKeyV1(input.contentRoot, run.data);
  const expected = deriveWorkflowQuestionDataKeyV1(runKey, input.artifactId);
  try {
    return encodeBase64(expected) === encodeBase64(input.dataKey);
  } finally {
    runKey.fill(0);
    expected.fill(0);
  }
}
