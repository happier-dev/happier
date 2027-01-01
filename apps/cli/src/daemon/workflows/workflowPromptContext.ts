import { renderDiscussionContextBlockV1, renderSessionInputContextPromptV1, type DiscussionPromptAuthorV1, type DiscussionPromptContextEntryV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows';
import { WORKFLOW_DISCUSSION_ROUND_PROJECT_ACTION_ID_V1 } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { normalizeDiscussionForwardedGuestDisplayNameV1, readDiscussionForwardedGuestFromMessageV1 } from '@happier-dev/protocol/discussions/content';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './workflowValues';

export type WorkflowPromptContext = {
  author: DiscussionPromptAuthorV1;
  reference: WorkflowValueReference;
  token?: string;
  source?: WorkflowJsonValue;
  value: WorkflowJsonValue;
  incomplete?: true;
};

type WorkflowPromptResultProducer = Readonly<{
  author: DiscussionPromptAuthorV1;
  source: WorkflowJsonValue;
  actionId?: string;
}>;

export type WorkflowPromptResultSource = WorkflowPromptResultProducer & Readonly<{
  entries?: readonly (WorkflowPromptResultProducer & Readonly<{ value: WorkflowJsonValue }>)[];
}>;

function projectDiscussionMessages(
  { reference, token }: Readonly<{ reference: WorkflowValueReference; token?: string }>,
  value: WorkflowJsonValue | undefined,
): WorkflowPromptContext[] | undefined {
  if (!isWorkflowJsonObject(value) || !Array.isArray(value.messages) || !isWorkflowJsonObject(value.discussion)) return undefined;
  const { discussion, messages, throughSeq } = value;
  return messages.map(message => {
    const row = isWorkflowJsonObject(message) ? message : {};
    const producer = isWorkflowJsonObject(row.producerV1) ? row.producerV1 : undefined;
    const guest = readDiscussionForwardedGuestFromMessageV1(row);
    const guestName = guest ? normalizeDiscussionForwardedGuestDisplayNameV1(guest.name) : null;
    const author: DiscussionPromptAuthorV1 = guest
      ? { kind: 'person', displayName: guestName === null ? 'Unverified guest' : `${guestName} (unverified guest)` }
      : producer?.kind === 'public_share_guest' ? { kind: 'person', displayName: 'Public link guest' } : {
        kind: producer ? 'agent_session' : 'person',
        ...(typeof row.authorAccountId === 'string' ? { accountId: row.authorAccountId } : {}),
        ...(typeof producer?.sessionId === 'string' ? { sessionId: producer.sessionId } : {}),
      };
    return { reference, ...(token ? { token } : {}), author,
      source: { discussion, messageId: row.id ?? null, throughSeq: throughSeq ?? null, readAction: 'discussion.read' },
      value: message };
  });
}

/** Source identities remain descriptive; reads still pass through their authorized Actions. */
export function projectWorkflowPromptContext(input: Readonly<{
  token?: string; reference: WorkflowValueReference; value: WorkflowJsonValue;
  resultSource?: WorkflowPromptResultSource;
}>): WorkflowPromptContext[] {
  const { reference, value } = input;
  // The declared PR input is opaque forge data, even if its JSON happens to
  // resemble a Discussion or workflow result. Preserve the exact selected value.
  if (reference.kind === 'input' && reference.name === 'prUpdate') {
    return [{ reference, ...(input.token ? { token: input.token } : {}), value,
      author: { kind: 'person', displayName: 'Workflow input' } }];
  }
  if (reference.kind === 'result' && reference.path.length === 0 && input.resultSource?.entries) {
    return input.resultSource.entries.flatMap(({ value, ...resultSource }) =>
      projectWorkflowPromptContext({ reference, value, resultSource }));
  }
  const projectValue = (value: WorkflowJsonValue): WorkflowPromptContext => ({
    reference, ...(input.token ? { token: input.token } : {}), value,
    author: input.resultSource?.author ?? (reference.kind === 'result'
      ? { kind: 'agent_session', displayName: `Workflow result: ${reference.producer.blockId}` }
      : { kind: 'person', displayName: 'Workflow input' }),
    ...(input.resultSource ? { source: input.resultSource.source } : {}),
  });
  const round = reference.kind === 'result' && input.resultSource?.actionId === WORKFLOW_DISCUSSION_ROUND_PROJECT_ACTION_ID_V1;
  if (round && reference.path.length === 0 && isWorkflowJsonObject(value) && Array.isArray(value.outcomeReferences)) {
    const { outcomeReferences, context, nextParticipants: _nextParticipants, ...summary } = value;
    return [
      projectValue(summary),
      ...(projectDiscussionMessages(input, context) ?? []),
      ...outcomeReferences.map(outcome => {
        const row = isWorkflowJsonObject(outcome) ? outcome : {};
        const participant = isWorkflowJsonObject(row.participant) ? row.participant : {};
        const session = isWorkflowJsonObject(participant.session) ? participant.session : {};
        const { participant: _participant, ...content } = row;
        return { reference, author: { kind: participant.kind === 'model' ? 'model' as const : 'agent_session' as const,
          ...(typeof session.sessionId === 'string' ? { sessionId: session.sessionId } : {}),
          ...(typeof row.executionSessionId === 'string' ? { sessionId: row.executionSessionId } : {}) },
          source: { runId: row.runId ?? null, invocation: { recordId: row.invocationRecordId ?? null }, readAction: 'workflow.run.invocations.get' },
          value: content };
      }),
    ];
  }
  if (reference.kind === 'discussion_context' || (round && reference.path.length === 1 && reference.path[0] === 'context')) {
    return projectDiscussionMessages(input, value) ?? [projectValue(value)];
  }
  return [projectValue(value)];
}

function serializeWorkflowPromptContextEntry({ author, value, ...metadata }: WorkflowPromptContext): DiscussionPromptContextEntryV1[] {
  // Reference provenance describes the content; it is not the value the Agent is asked to use.
  return [{ kind: 'host_reference_metadata', text: JSON.stringify(metadata) },
    { author, text: typeof value === 'string' ? value : JSON.stringify(value) }];
}

export function renderWorkflowPromptContext(entries: readonly WorkflowPromptContext[]): string {
  const forgeEntries: WorkflowPromptContext[] = [];
  const discussionEntries: WorkflowPromptContext[] = [];
  for (const entry of entries) {
    (entry.reference.kind === 'input' && entry.reference.name === 'prUpdate' ? forgeEntries : discussionEntries).push(entry);
  }
  if (forgeEntries.length > 0) {
    return renderSessionInputContextPromptV1({
      transformedUserText: '',
      discussionContext: discussionEntries.flatMap(serializeWorkflowPromptContextEntry),
      forgeEvidence: { v: 1, items: forgeEntries.map(entry => ({
        source: { kind: 'pullRequest', label: 'Pull request workflow input' },
        author: { kind: 'unknown' },
        text: typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value),
      })) },
    });
  }
  return renderDiscussionContextBlockV1(entries.flatMap(serializeWorkflowPromptContextEntry));
}

const preservesPromptResult = ({ reference }: WorkflowPromptContext) =>
  reference.kind === 'result' && reference.preserveInPrompt === true;

/** Reduce only the prompt projection. Exact values and source custody remain at their existing owners. */
export function compactWorkflowPromptContext(
  entries: WorkflowPromptContext[], render: () => string, rendered: string, maxChars?: number,
): string | null {
  let bytes = Buffer.byteLength(rendered, 'utf8');
  let chars = maxChars === undefined ? 0 : rendered.trim().length;
  const fits = () => bytes <= MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES && (maxChars === undefined || chars <= maxChars);
  const measure = (entry: WorkflowPromptContext) => {
    const text = renderWorkflowPromptContext([entry]);
    return { bytes: Buffer.byteLength(text, 'utf8'), chars: text.length };
  };
  // Preserve the original question/request and the newest Discussion item. Older
  // messages become source references before any individual body is shortened.
  const discussionEntries = entries.filter(entry => isWorkflowJsonObject(entry.source) && entry.source.readAction === 'discussion.read');
  const older = discussionEntries.slice(0, -1).filter(entry => !entry.incomplete && !preservesPromptResult(entry));
  if (older.length > 0) {
    for (const entry of older) {
      // The canonical writer frames entries independently, so this delta is
      // exact. Marking a tiny value incomplete can grow it: keep authored order
      // and stop at the first fit instead of assuming monotonic prefix sizes.
      const original = measure(entry);
      entry.value = null;
      entry.incomplete = true;
      const next = measure(entry);
      bytes += next.bytes - original.bytes;
      chars += next.chars - original.chars;
      if (fits()) break;
    }
    return render();
  }
  // Session context has a typed value and an indivisible goal. Its owner drops
  // oldest turns; if that cannot fit, materialization must refuse unchanged.
  const candidates = entries
    .filter(entry => entry.reference.kind !== 'session_context'
      && !preservesPromptResult(entry)
      && !(entry.reference.kind === 'input'
        && (entry.reference.name === 'question' || entry.reference.name === 'request'))
      && entry.value !== null)
    .map(entry => {
      const text = typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value);
      return { entry, text, size: measure(entry) };
    })
    .filter(candidate => candidate.text.length > 1);
  if (candidates.length === 0) return null;
  // Repeated halving is logarithmic and uses the containing materialization
  // allowance; this introduces no second budget or per-source limit. Track the
  // exact per-entry rendered byte delta incrementally so multi-entry compaction
  // converges in one pass instead of re-rendering the entire prompt per halving.
  let compacted = false;
  while (!fits()) {
    let largest = candidates[0]!;
    for (let i = 1; i < candidates.length; i += 1) {
      if (candidates[i]!.text.length > largest.text.length) largest = candidates[i]!;
    }
    if (largest.text.length <= 1) break;
    const nextText = largest.text.slice(-Math.floor(largest.text.length / 2));
    largest.entry.value = nextText;
    largest.entry.incomplete = true;
    largest.text = nextText;
    const next = measure(largest.entry);
    bytes += next.bytes - largest.size.bytes;
    chars += next.chars - largest.size.chars;
    largest.size = next;
    compacted = true;
  }
  return compacted ? render() : null;
}
