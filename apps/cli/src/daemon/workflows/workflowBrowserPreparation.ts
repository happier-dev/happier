import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { projectExternalActionBrowserSessionIdV1 } from '@happier-dev/protocol/actions/executor/browser';
import { BrowserRequestRulesV1Schema, hasSealedBrowserRequestOriginsV1, type BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowAcceptedSnapshotV1, WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { isTerminalWorkflowInvocationLifecycleV1, type WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { WorkflowCoordinatorInvocation } from './coordinator';
import { workflowCalledTestAncestors } from './executionSeed';

export function hasBrowserPreparation(owner: { materializedLeaves: readonly WorkflowMaterializedLeafV1[] }): boolean {
  return owner.materializedLeaves.some(leaf => leaf.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set);
}

export function readBrowserPreparationTarget(actionId: string, input: unknown): string | undefined {
  if (actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set || actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.read) return;
  return projectExternalActionBrowserSessionIdV1(actionId, input);
}

export type BrowserPreparationRow = Pick<WorkflowCoordinatorInvocation,
  'recordId' | 'path' | 'lifecycle' | 'sequence' | 'acceptedAtMs' | 'execution' | 'parentKey' | 'memberOrdinal'>;

export type BrowserPreparationRows = Readonly<{
  completed(): Promise<readonly BrowserPreparationRow[]> | readonly BrowserPreparationRow[];
  parent(key: string): Promise<BrowserPreparationRow | undefined> | BrowserPreparationRow | undefined;
  isCurrent(row: BrowserPreparationRow): Promise<boolean>;
}>;

/** Latest executed Set in the step's current Workflow ancestry. A later clear or pass-through Set supersedes it. */
export async function readExecutedBrowserPreparation(
  rows: BrowserPreparationRows,
  { definition, frozenChildren }: Pick<WorkflowAcceptedSnapshotV1, 'definition' | 'frozenChildren'>,
  stepPath: WorkflowInvocationPathV1,
  browserSessionId: string,
): Promise<{ recordId: string; rules: BrowserRequestRulesV1 | null } | undefined> {
  const testsOf = (path: WorkflowInvocationPathV1) => workflowCalledTestAncestors(path, definition, frozenChildren);
  const stepTests = testsOf(stepPath);
  let latest: { row: BrowserPreparationRow; rules: unknown } | undefined;
  for (const row of await rows.completed()) {
    const { execution } = row;
    if (execution?.kind !== 'action' || execution.actionId !== BROWSER_REQUEST_RULES_ACTION_IDS_V1.set
      || projectExternalActionBrowserSessionIdV1(execution.actionId, execution.input) !== browserSessionId) continue;
    if (latest && (row.sequence !== undefined && latest.row.sequence !== undefined
      ? BigInt(row.sequence) <= BigInt(latest.row.sequence) : row.acceptedAtMs < latest.row.acceptedAtMs)) continue;
    const tests = testsOf(row.path);
    if (tests.some(test => !stepTests.some(stepTest => sameStrictJsonValue(stepTest, test)))) continue;
    let ancestor: BrowserPreparationRow | undefined = row;
    while (ancestor && ancestor.path.blockId !== '$root') {
      const { path } = ancestor;
      if (!await rows.isCurrent(ancestor)
        || (isTerminalWorkflowInvocationLifecycleV1(ancestor.lifecycle) && tests.some(test => sameStrictJsonValue(path, test)))) break;
      ancestor = ancestor.parentKey ? await rows.parent(ancestor.parentKey) : undefined;
    }
    if (!ancestor || ancestor.path.blockId === '$root') latest = { row, rules: execution.input.rules };
  }
  if (!latest) return undefined;
  const rules = latest.rules === null ? null : BrowserRequestRulesV1Schema.parse(latest.rules);
  return { recordId: latest.row.recordId, rules: rules && hasSealedBrowserRequestOriginsV1(rules) ? rules : null };
}
