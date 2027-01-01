import type { Message } from '@happier-dev/session-core/messages';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
  ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1,
} from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ReturnedCheckV1Schema } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import type { TranscriptRowShellItem } from '@/components/sessions/transcript/measurement/transcriptRowShellSignature';
import { readApprovalResultReceipt } from '../references/approvalResultInput';
import { isRecord, readHappierActionCallId, readHappierActionCallInput, readHappierActionToolResultCandidates } from '../references/happierActionToolResult';

/** What an answer made, named the way a helper's report names it. */
export type AnswerResult = Extract<WorkerDeliverableReferenceV1, { kind: 'artifact' }>;

const SAVING_ACTION_IDS = [ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1] as const;
type SavingActionId = typeof SAVING_ACTION_IDS[number];
const isSavingActionId = (id: string | null): id is SavingActionId => SAVING_ACTION_IDS.some(saving => saving === id);

type SavedVersion = Pick<AnswerResult, 'artifactId' | 'bodyVersion'>;
type SaveDetails = Omit<AnswerResult, keyof SavedVersion>;
/** A new entry, or a revision of an existing one, saved directly or sent for approval. */
type SavedByCall = Readonly<{ made: boolean }> & (
  Readonly<{ result: AnswerResult }> |
  Readonly<{ approvalId: string; actionId: SavingActionId; details: SaveDetails }>
);
type ApprovedSave = Readonly<{ actionId: SavingActionId; version: SavedVersion }>;
type ApprovalSaveEntry = readonly [string, ApprovedSave];

function readSavedVersion(actionId: SavingActionId, output: unknown): SavedVersion | null {
  const saved = ArtifactActionOutputSchemasV1[actionId].safeParse(output);
  return saved.success ? { artifactId: saved.data.artifactId, bodyVersion: saved.data.revision.bodyVersion } : null;
}

function readApprovalSave(message: Message, ownerAccountId: string | undefined): ApprovalSaveEntry | null {
  if (message.kind !== 'user-text') return null;
  const receipt = readApprovalResultReceipt(message, () => null, ownerAccountId);
  const output = receipt?.actionResult;
  if (!receipt || !output || !isSavingActionId(output.actionId)) return null;
  const version = readSavedVersion(output.actionId, output.result);
  return version ? [receipt.artifactId, { actionId: output.actionId, version }] : null;
}

export function readAnswerApprovalSaves(messages: readonly Message[], ownerAccountId: string | undefined): ReadonlyMap<string, ApprovedSave> {
  const approvals = new Map<string, ApprovedSave>();
  for (const message of messages) {
    const saved = readApprovalSave(message, ownerAccountId);
    if (saved) approvals.set(...saved);
  }
  return approvals;
}

function resolveSave(save: SavedByCall, approvals: ReadonlyMap<string, ApprovedSave>): AnswerResult | null {
  if ('result' in save) return save.result;
  const approved = approvals.get(save.approvalId);
  return approved?.actionId === save.actionId ? { ...save.details, ...approved.version } : null;
}

const words = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

function readSaved(message: Extract<Message, { kind: 'tool-call' }>, actionId: SavingActionId): SavedByCall | null {
  const { tool } = message;
  const input = readHappierActionCallInput(tool.name, tool.input);
  const said = isRecord(input) ? isRecord(input.header) ? input.header : input : {};
  const title = words(said.title);
  const mime = words(said.mime);
  const sourcePath = isRecord(input) && actionId === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 ? words(input.path) : undefined;
  const checks = isRecord(input) && Array.isArray(input.checks)
    ? input.checks.flatMap(check => ReturnedCheckV1Schema.safeParse(check).data ?? []) : [];
  const made = actionId !== ARTIFACT_UPDATE_ACTION_ID_V1;
  const details: SaveDetails = {
    kind: 'artifact',
    ...(title ? { title } : {}), ...(mime ? { mime } : {}), ...(sourcePath ? { sourcePath } : {}),
    // Always named, so what was checked on an earlier version never stands beside a later one.
    checks,
  };
  for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
    const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
    const version = readSavedVersion(actionId, output);
    if (version) return { made, result: { ...details, ...version } };
    const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(output);
    if (pending.data?.actionId === actionId) return { made, approvalId: pending.data.artifactId, actionId, details };
  }
  return null;
}

/** What a step saved, with what the helpers inside it saved. `settled`: nothing more can come from it. */
type StepSaves = { saves: SavedByCall[]; settled: boolean };

function readStep(message: Message, into: StepSaves): void {
  if (message.kind !== 'tool-call') return;
  const { tool } = message;
  const actionId = readHappierActionCallId(tool.name, tool.input);
  const saved = isSavingActionId(actionId) && tool.state === 'completed' ? readSaved(message, actionId) : null;
  if (saved) into.saves.push(saved);
  else if (tool.state === 'running' || (isSavingActionId(actionId) && tool.state !== 'error')) into.settled = false;
  for (const child of message.children) readStep(child, into);
}

/** Every entry one step saved, itself and through the helpers inside it, in the version it gave. */
export function readSavedResults(message: Message, approvals: ReadonlyMap<string, ApprovedSave>): readonly AnswerResult[] {
  const read: StepSaves = { saves: [], settled: true };
  readStep(message, read);
  return read.saves.flatMap(save => resolveSave(save, approvals) ?? []);
}

type SavingStep = Readonly<{ messageId: string; seq: number | null; saves: readonly SavedByCall[] }>;
/** `calls`: the steps that can still save something. A source keeps its identity while it is unchanged, so its other rows are read once. */
type ItemSaves = Readonly<{
  ownerAccountId: string | undefined; prompt: boolean; calls: readonly string[]; steps: readonly SavingStep[]; approvals?: readonly ApprovalSaveEntry[];
}>;
const savesByItem = new WeakMap<object, ItemSaves>();

function readItem(item: TranscriptRowShellItem, getMessageById: (messageId: string) => Message | null, ownerAccountId: string | undefined): ItemSaves {
  const key = item.kind === 'turn' ? item.turn : item;
  const cached = savesByItem.get(key);
  const known = cached?.ownerAccountId === ownerAccountId ? cached : undefined;
  if (known?.calls.length === 0) return known;
  let prompt = known?.prompt ?? item.kind === 'turn';
  let missing = false;
  let settled = true;
  let approvals: ApprovalSaveEntry[] | undefined;
  const calls: string[] = [];
  const steps: SavingStep[] = [];
  for (const messageId of known?.calls ?? messageIdsOf(item)) {
    const message = getMessageById(messageId);
    if (!message) { missing = true; continue; }
    if (message.kind === 'user-text') {
      prompt = true;
      const approved = readApprovalSave(message, ownerAccountId);
      if (approved) (approvals ??= []).push(approved);
    }
    if (message.kind !== 'tool-call') continue;
    calls.push(messageId);
    const read: StepSaves = { saves: [], settled: true };
    readStep(message, read);
    settled &&= read.settled;
    if (read.saves.length > 0) steps.push({ messageId, seq: message.seq ?? null, saves: read.saves });
  }
  const saves = { ownerAccountId, prompt, calls: settled ? [] : calls, steps, approvals: approvals ?? known?.approvals };
  if (!missing) savesByItem.set(key, saves);
  return saves;
}

function messageIdsOf(item: TranscriptRowShellItem): readonly string[] {
  switch (item.kind) {
    case 'message': return [item.messageId];
    case 'tool-calls-group':
    case 'tool-group-header':
    case 'tool-group-footer': return item.toolMessageIds;
    case 'transcript-plan-step': return item.memberMessageIds;
    case 'turn': return [
      ...(item.turn.userMessageId ? [item.turn.userMessageId] : []),
      ...item.turn.content.flatMap(content => content.kind === 'message' ? [content.messageId] : content.toolMessageIds),
    ];
    default: return [];
  }
}

type Answer = { id: string; lastMessageId: string; seq: number | null; results: Map<string, AnswerResult> };

/**
 * Stands what one answer made on one sheet: after the step that made the last of it, whether that step is shown,
 * folded or hidden, and so above the words that close the answer. A newer version saved in the same answer takes the
 * older one's place. An entry an earlier answer made keeps its own sheet and the version that answer gave.
 * Returns `rows` itself when no answer made anything.
 */
export function placeAnswerResults(params: Readonly<{
  /** The conversation before its steps were folded or hidden. */
  items: readonly TranscriptRowShellItem[];
  rows: readonly TranscriptRowShellItem[];
  getMessageById: (messageId: string) => Message | null;
  ownerAccountId?: string;
}>): readonly TranscriptRowShellItem[] {
  const { items, rows, getMessageById } = params;
  const answers: Answer[] = [];
  let open: Answer | null = null;
  const approvals = new Map<string, ApprovedSave>();
  const itemSaves = items.map(item => {
    const saved = readItem(item, getMessageById, params.ownerAccountId);
    if (saved.approvals) for (const entry of saved.approvals) approvals.set(...entry);
    return saved;
  });
  for (const { prompt, steps } of itemSaves) {
    if (prompt) open = null;
    for (const { messageId, seq, saves } of steps) {
      for (const save of saves) {
        const result = resolveSave(save, approvals);
        if (!result) continue;
        const earlier: AnswerResult | undefined = open?.results.get(result.artifactId);
        if (!save.made && !earlier) continue;
        if (!open) answers.push(open = { id: messageId, lastMessageId: messageId, seq, results: new Map() });
        open.lastMessageId = messageId;
        open.seq = seq;
        open.results.set(result.artifactId, { ...earlier, ...result });
      }
    }
  }
  if (answers.length === 0) return rows;

  const places = new Map<string, number>();
  let place = 0;
  for (const item of items) for (const messageId of messageIdsOf(item)) places.set(messageId, place += 1);
  const after = new Map<number, Answer[]>();
  let next = 0;
  let last = -1;
  const settleBefore = (from: number) => {
    while (next < answers.length && places.get(answers[next]!.lastMessageId)! < from) {
      if (last >= 0) after.set(last, [...(after.get(last) ?? []), answers[next]!]);
      next += 1;
    }
  };
  rows.forEach((row, index) => {
    const first = row.kind === 'tool-group-tool' ? row.toolMessageId : row.kind === 'tool-group-expand' ? row.toolMessageIds[0] : messageIdsOf(row)[0];
    const from = first === undefined ? undefined : places.get(first);
    if (from === undefined) return;
    settleBefore(from);
    last = index;
  });
  settleBefore(Number.POSITIVE_INFINITY);
  return rows.flatMap((row, index) => [row, ...(after.get(index) ?? []).map((answer): TranscriptRowShellItem => ({
    kind: 'transcript-marker', id: `transcript-marker:results:${answer.id}`,
    marker: { type: 'results', results: [...answer.results.values()], ...(answer === answers.at(-1) ? { newest: true } : {}) },
    ...(answer.seq === null ? {} : { windowAnchorSeq: answer.seq }),
  }))]);
}
