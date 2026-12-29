import { ArtifactCallerAccessV1Schema } from '../artifacts/artifactAccessV1.js';
import { ArtifactRevisionProvenanceV1Schema } from '../artifacts/artifactBinaryV1.js';
import { readArtifactSavedByV1, type ArtifactAuthorFactsV1 } from '../artifacts/artifactSavedByV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { readRecord } from '../inputs/inputRecords.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { readWorkflowRunMaterializationSourceV1, type WorkflowRunStartRequestV1 } from './actionsV1.js';
import { parseWorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from './workflowDefinitionV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionIdV1Schema } from './workflowIdsV1.js';

/** One saved Workflow as the guest's own device opened it, for a computer that can't open it. */
export const WorkflowRunSavedSourceV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: WorkflowDefinitionIdV1Schema,
  revision: WorkflowArtifactRevisionV1Schema,
  header: z.record(z.string(), StrictJsonValueSchema),
  body: z.string(),
  access: ArtifactCallerAccessV1Schema,
  provenance: z.optional(ArtifactRevisionProvenanceV1Schema),
}));
export type WorkflowRunSavedSourceV1 = Readonly<z.infer<typeof WorkflowRunSavedSourceV1Schema>>;

function readSavedWorkflowChildIds(definition: Parameters<typeof collectWorkflowLeavesV1>[0]): string[] {
  return collectWorkflowLeavesV1(definition).flatMap(leaf => {
    const ref = leaf.kind === 'workflow' ? parseWorkflowDefinitionRefV1(leaf.workflowRef) : null;
    return ref?.kind === 'artifact' ? [ref.artifactId] : [];
  });
}

/**
 * Reads the current Workflow graph and the original of an edited draft for authorship.
 * A missing current source is left to the materializer's usual refusal.
 */
export async function readWorkflowRunSavedSourcesV1(
  source: WorkflowRunStartRequestV1['source'],
  read: (artifactId: string) => Promise<Omit<WorkflowRunSavedSourceV1, 'header' | 'body'>
    & ArtifactAuthorFactsV1 & Readonly<{ header: Readonly<Record<string, unknown>>; body: unknown }> | null>,
  readerAccountId: string,
): Promise<WorkflowRunSavedSourceV1[]> {
  const sources = new Map<string, WorkflowRunSavedSourceV1>();
  const seen = new Set<string>();
  const pending: string[] = [];
  const readSaved = async (artifactId: string): Promise<string | undefined> => {
    if (seen.has(artifactId)) return;
    seen.add(artifactId);
    const artifact = await read(artifactId);
    if (!artifact || typeof artifact.body !== 'string') return;
    const { revision, header, body, access, provenance } = artifact;
    sources.set(artifactId, WorkflowRunSavedSourceV1Schema.parse({ artifactId, revision, header, body, access,
      // The other computer can't check this any more, so the note leaves here only as far as this device can vouch for it.
      ...(provenance && readArtifactSavedByV1(artifact, { accountId: readerAccountId, accountMode: artifact.readerAccountMode }) ? { provenance } : {}) }));
    return body;
  };
  const materializationSource = readWorkflowRunMaterializationSourceV1(source);
  if (materializationSource.kind === 'saved') pending.push(materializationSource.definitionId);
  if (materializationSource.kind === 'inline') {
    // The materializer says what is wrong with a Workflow that doesn't parse.
    const definition = WorkflowDefinitionV1Schema.safeParse(materializationSource.definition);
    if (definition.success) pending.push(...readSavedWorkflowChildIds(definition.data));
  }
  for (let artifactId = pending.shift(); artifactId !== undefined; artifactId = pending.shift()) {
    const body = await readSaved(artifactId);
    if (body === undefined) continue;
    let content: unknown;
    try { content = JSON.parse(body); } catch { continue; }
    const opened = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(content);
    if (opened.success) pending.push(...readSavedWorkflowChildIds(opened.data.definition));
  }
  if (source.kind === 'inline' && source.sourceArtifactId !== undefined) await readSaved(source.sourceArtifactId);
  return [...sources.values()];
}

/** Every Session named in the Workflows this start uses and in its input values. */
export function readWorkflowRunNamedSessionIdsV1(input: Readonly<{
  request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs'>;
  savedSources: readonly WorkflowRunSavedSourceV1[];
}>): string[] {
  const { inputs } = input.request;
  const source = readWorkflowRunMaterializationSourceV1(input.request.source);
  const originalId = source.kind === 'inline' ? source.sourceArtifactId : undefined;
  const saved: unknown[] = [];
  let original: unknown;
  const draft = source.kind === 'inline' && originalId !== undefined
    ? WorkflowDefinitionV1Schema.safeParse(source.definition) : undefined;
  let usesOriginal = draft?.success === true && originalId !== undefined
    && readSavedWorkflowChildIds(draft.data).includes(originalId);
  for (const { artifactId, body } of input.savedSources) {
    let content: unknown;
    try { content = JSON.parse(body); } catch { continue; }
    if (artifactId === originalId) {
      original = content;
      continue;
    }
    saved.push(content);
    if (originalId === undefined || usesOriginal) continue;
    const opened = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(content);
    usesOriginal = opened.success && readSavedWorkflowChildIds(opened.data.definition).includes(originalId);
  }
  return readNamedSessionIdsV1(inputs, [source, ...saved, ...(usesOriginal ? [original] : []), inputs]);
}

/** Every Session named in these Workflows, steps or values, with this start's input values. One an earlier step finds isn't known yet. */
export function readNamedSessionIdsV1(values: unknown, named: readonly unknown[]): string[] {
  const sessionIds = new Set<string>();
  const inputs = readRecord(values);
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const { kind, name } = readRecord(value);
    if (kind === 'input' && typeof name === 'string') visit(inputs[name]);
    for (const [key, child] of Object.entries(value)) {
      if (key === 'sessionId') {
        // A step names it directly, as a fixed value, or through an input of this start.
        const { kind, value: fixed, name } = readRecord(child);
        const named = kind === 'literal' ? fixed : kind === 'input' && typeof name === 'string' ? inputs[name] : child;
        if (typeof named === 'string' && named) sessionIds.add(named);
      }
      visit(child);
    }
  };
  visit(named);
  return [...sessionIds];
}
