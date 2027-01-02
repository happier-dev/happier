import { isRecord } from '@happier-dev/protocol/common/records';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { normalizeBrowserAutomationLocator } from '@happier-dev/protocol/browser/automation/locators';
import { BrowserCheckOutcomeV1Schema, BrowserCheckPayloadV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WorkspaceAddressV1Schema, type WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import {
  describeActionResultFields, describeApprovalActionFields, readApprovalChoiceLabels, type ApprovalActionFieldRow,
} from '@/components/approvals/approvalFieldValues';
import { readProjectScriptName } from '@/components/projects/projectSetup/projectScriptPresentation';
import type { TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { describeSessionInputHeldCause } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import {
  holdsNestedRecord, isKnownWorkflowResult, readWorkflowNestedValueLines, readWorkflowValueText, type WorkflowResultReadingRow,
} from './workflowResultReading';

/** What a check expected of the page and what the page showed, in words. */
export type WorkflowCheckReading = Readonly<{ met: boolean; expected: string; observed: string }>;

/**
 * What a built-in Action step was given and what came of it, split once for every step kind: what a person reads,
 * and the producer's own ids, counters and records as the reference lines of its Technical details.
 */
export type WorkflowActionStepReading = Readonly<{
  check: WorkflowCheckReading | null;
  /** The readable part of the result, absent when it says nothing a person reads. */
  result: JsonValue | undefined;
  inputRows: readonly WorkflowResultReadingRow[];
  technicalLines: readonly TechnicalDetailsLine[];
}>;

type ValueRow = Extract<ApprovalActionFieldRow, { kind: 'value' }>;

/** The page's side of a check whose expectation isn't about one value: the matcher's own closed set of answers. */
const OBSERVED_WITHOUT_VALUE: Readonly<Record<string, 'missing' | 'hidden' | 'protectedField'>> = {
  'no matching element': 'missing', 'no visible matching element': 'hidden', 'protected element': 'protectedField',
};

function readCheck(input: unknown, result: unknown): WorkflowCheckReading | null {
  const outcome = isRecord(result) ? BrowserCheckOutcomeV1Schema.safeParse(result.check) : null;
  if (!outcome?.success) return null;
  const { met, observed } = outcome.data;
  const payload = BrowserCheckPayloadV1Schema.safeParse(isRecord(input) ? input.payload : undefined);
  if (!payload.success) return outcome.data;
  const { expect } = payload.data;
  const locator = normalizeBrowserAutomationLocator(payload.data);
  const name = locator?.strategy === 'text' ? locator.text : locator?.strategy === 'role' ? locator.name : undefined;
  const visibility = (visible: boolean) => name
    ? t(visible ? 'workflowSuites.check.namedVisible' : 'workflowSuites.check.namedHidden', { name })
    : t(visible ? 'workflowSuites.check.visible' : 'workflowSuites.check.hidden');
  const missing = OBSERVED_WITHOUT_VALUE[observed];
  const shown = (words: string) => missing ? t(`workflowSuites.check.${missing}`) : words;
  const written = shown(observed.trim() === '' ? t('workflowSuites.check.empty') : observed);
  switch (expect.kind) {
    case 'visible':
    case 'hidden': return { met, expected: visibility(expect.kind === 'visible'), observed: shown(visibility(observed === 'visible')) };
    case 'count': return { met, expected: t('workflowSuites.check.found', { count: expect.value }),
      observed: /^\d+$/.test(observed) ? t('workflowSuites.check.found', { count: Number(observed) }) : written };
    case 'checked': {
      const ticked = (value: boolean) => t(value ? 'workflowSuites.check.ticked' : 'workflowSuites.check.notTicked');
      return { met, expected: ticked(expect.value), observed: observed === 'true' || observed === 'false' ? ticked(observed === 'true') : written };
    }
    case 'text': return { met, observed: written,
      expected: t(expect.match === 'equals' ? 'workflowSuites.check.textIs' : 'workflowSuites.check.textContains', { value: expect.value }) };
    case 'url': return { met, observed: written,
      expected: t(expect.match === 'equals' ? 'workflowSuites.check.addressIs' : 'workflowSuites.check.addressContains', { value: expect.value }) };
    case 'value': return { met, observed: written, expected: t('workflowSuites.check.fieldHolds', { value: expect.value }) };
  }
}

/**
 * Where the message a step sent stands, in words: the step ends once the message is handed over, answered or not.
 * `null` for a reply, a note or any other receipt, which keep their own reading.
 */
function readSentMessage(input: unknown, result: unknown): string | null {
  const receipt = SessionMessageSendResultV1Schema.safeParse(result).data;
  if (receipt?.status === 'held') {
    const cause = receipt.failureCause;
    return describeSessionInputHeldCause(cause && 'errorCode' in cause ? cause.errorCode : undefined);
  }
  if (receipt?.status !== 'accepted' && receipt?.status !== 'alreadyAccepted') return null;
  return isRecord(input) && (input.reply === 'wait' || input.kind === 'notice') ? null : t('workflows.run.messageHandedOver');
}

/** A field's words where its Action's owner reads it as words; `null` where only its exact value is left to show. */
function readRowText(row: ValueRow): string | null {
  // An id whose name isn't known here is a reference, not an answer.
  if (row.technical || row.reference) return null;
  if (row.valueFormat === 'boolean') return t(row.value === 'true' ? 'common.yes' : 'common.no');
  if (row.selectedOptions) return readApprovalChoiceLabels(row);
  if (!row.entries) return row.value;
  if (row.entries.some(entry => entry.depth > 0 || entry.reference)) return null;
  const members = row.entries.filter(entry => !entry.technical && entry.value !== null);
  return members.length === 0 ? null
    : members.map(entry => /^\d+$/.test(entry.label) ? readApprovalChoiceLabels({ value: entry.value!, selectedOptions: entry.selectedOptions })
      : `${entry.label}: ${readApprovalChoiceLabels({ value: entry.value!, selectedOptions: entry.selectedOptions })}`).join(' · ');
}

const rowLines = (side: string, row: ValueRow, source: unknown): readonly TechnicalDetailsLine[] => {
  const value = isRecord(source) ? source[row.path] as JsonValue | undefined : undefined;
  return value !== undefined && value !== null && typeof value === 'object'
    ? readWorkflowNestedValueLines(value, [row.title]).map(line => ({ ...line, key: `${side}:${row.path}:${line.key}` }))
    : [{ key: `${side}:${row.path}`, label: row.title, value: row.value || readWorkflowValueText(null) }];
};

/** `null` for a step that is no built-in Action, or whose input its owner can't read: it keeps the plain reading. */
export function readWorkflowActionStep(params: Readonly<{
  execution: WorkflowProgressEnvelopeV1['execution'] | undefined;
  result: JsonValue | undefined;
  /** What the Account calls a checkout; without it, one reads as its folder. */
  nameCheckout?: (address: WorkspaceAddressV1) => string;
  /** What the app this step works on is called, or the word for why it has no name to show. */
  appName?: string | null;
}>): WorkflowActionStepReading | null {
  const { execution, result } = params;
  if (execution?.kind !== 'action' || findActionSpec(execution.actionId) === undefined) return null;
  const { actionId, input } = execution;
  const given = describeApprovalActionFields({ actionId, actionArgs: input, status: 'executed' });
  if (given.unrepresentable || given.rows.some(row => row.kind !== 'value')) return null;
  const check = readCheck(input, result);
  const sent = actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 ? readSentMessage(input, result) : null;
  const inputRows: WorkflowResultReadingRow[] = [];
  const technicalLines: TechnicalDetailsLine[] = [];

  let readable = result;
  if (isRecord(result) && !isKnownWorkflowResult(result as JsonValue)) {
    const kept: Record<string, JsonValue> = {};
    for (const row of describeActionResultFields({ actionId, actionArgs: input, result })?.rows ?? []) {
      if (row.kind !== 'value' || (row.path === 'check' && check !== null)) continue;
      const value = result[row.path] as JsonValue;
      if (sent !== null || row.technical || row.reference || holdsNestedRecord(value)) technicalLines.push(...rowLines('result', row, result));
      else kept[row.path] = value;
    }
    readable = sent ?? (Object.keys(kept).length === 0 ? undefined : kept);
  }
  for (const row of given.rows) {
    if (row.kind !== 'value' || row.valueFormat === 'confidential') continue;
    const script = actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1 && row.path === 'selection' && isRecord(input)
      ? readProjectScriptName(input.selection) : null;
    const checkout = isRecord(input) ? WorkspaceAddressV1Schema.safeParse(input[row.path]).data : undefined;
    const app = row.path === 'environmentId';
    const text = app ? params.appName ?? null : script ?? (checkout ? params.nameCheckout?.(checkout) ?? checkout.rootPath : readRowText(row));
    // A checkout's exact address and an app's id stay beside the name.
    if (text === null || checkout || app) technicalLines.push(...rowLines('input', row, input));
    // The check's own words already say what the step was given.
    if (text !== null && check === null) inputRows.push({ key: row.path, text,
      label: app ? t('workflows.triggers.card.subjectKinds.app.label') : row.title });
  }
  return { check, result: readable, inputRows, technicalLines };
}
