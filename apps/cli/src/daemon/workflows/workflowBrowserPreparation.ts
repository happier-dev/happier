import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { projectExternalActionBrowserSessionIdV1 } from '@happier-dev/protocol/actions/executor/browser';
import { BrowserRequestRulesV1Schema, hasBrowserRequestRulesV1, mergeBrowserRequestRulesV1, type BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { bindBrowserSurfaceSessionIdToAccountV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import type { WorkflowAcceptedSnapshotV1, WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { createWorkflowAuthoredOccurrenceLocatorV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { isTerminalWorkflowInvocationLifecycleV1, type WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWrappedWorkflowSuiteTestV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';

import type { WorkflowCoordinatorInvocation } from './coordinator';
import { workflowCallOwnsBrowser } from './executionSeed';

export function hasBrowserPreparation(owner: { materializedLeaves: readonly WorkflowMaterializedLeafV1[] }): boolean {
  return owner.materializedLeaves.some(leaf => leaf.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set);
}

export function readBrowserPreparationTarget(actionId: string, input: unknown): string | undefined {
  if (actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set || actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.read) return;
  return projectExternalActionBrowserSessionIdV1(actionId, input);
}

export function workflowBrowserSessionId(invocationId: string, accountId?: string) {
  return bindBrowserSurfaceSessionIdToAccountV1(`browser_surface:workflow:${invocationId}`, accountId);
}

type AutomaticBrowser = NonNullable<NonNullable<ActionExecutorContext['browserRequestRulesRun']>['automaticBrowser']>;
const recordingBrowsers = new Map<string, Readonly<{ runId: string; accountId: string; browser: AutomaticBrowser }>>();

/** The test owns this Browser until settlement, including an Open executed by its approval. */
export function retainWorkflowRecordingBrowser(sessionId: string, runId: string, accountId: string, browser: AutomaticBrowser) {
  const scope = { runId, accountId, browser };
  recordingBrowsers.set(sessionId, scope);
  return () => {
    if (recordingBrowsers.get(sessionId) === scope) recordingBrowsers.delete(sessionId);
  };
}

export function readApprovedWorkflowRecordingBrowser(context: ActionExecutorContext, browserSessionId: string, commandId: string) {
  const origin = context.approvedActionReplay?.origin;
  if (origin?.caller.kind !== 'workflowRun' || context.actionRequestId !== commandId) return undefined;
  const scope = recordingBrowsers.get(browserSessionId);
  return scope?.runId === origin.caller.runId && scope.accountId === origin.accountId ? scope.browser : undefined;
}

export type BrowserPreparationRow = Pick<WorkflowCoordinatorInvocation,
  'recordId' | 'path' | 'lifecycle' | 'sequence' | 'acceptedAtMs' | 'execution' | 'parentKey' | 'memberOrdinal'>;

export type BrowserPreparationRows = Readonly<{
  completed(): Promise<readonly BrowserPreparationRow[]> | readonly BrowserPreparationRow[];
  parent(key: string): Promise<BrowserPreparationRow | undefined> | BrowserPreparationRow | undefined;
  isCurrent(row: BrowserPreparationRow): Promise<boolean>;
}>;

type Preparation = Readonly<{ recordId: string; browserSessionId: string; rules: BrowserRequestRulesV1 | null }>;
type PreparedRules = Preparation & { rules: BrowserRequestRulesV1 };
type BrowserPreparationScope = {
  parent?: BrowserPreparationScope;
  inherited?: Preparation;
  suite?: Preparation;
  byBrowser: Map<string, Preparation>;
};

/** An admitted frame snapshots its parent's exported suite policy. Its own
 * Sets update only this frame, including a before-each wrapper's local Sets. */
export function createWorkflowBrowserPreparations(
  { definition, frozenChildren }: Pick<WorkflowAcceptedSnapshotV1, 'definition' | 'frozenChildren'>,
) {
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(definition, frozenChildren);
  const scopes = new Map<string, BrowserPreparationScope>();
  const root: BrowserPreparationScope = { byBrowser: new Map() };
  function enter(key: string, parent: BrowserPreparationScope): BrowserPreparationScope {
    const existing = scopes.get(key);
    if (existing) return existing;
    const frame = { parent, inherited: parent.suite ?? parent.inherited, byBrowser: new Map<string, Preparation>() };
    scopes.set(key, frame);
    return frame;
  }
  function isSuiteSetupSet(path: WorkflowInvocationPathV1) {
    let authored = locate(path);
    if (authored?.definition.purpose !== 'suite' || authored.block.kind !== 'action'
      || Object.hasOwn(authored.block.input, 'browserSessionId')) return false;
    while (authored && !authored.inCleanup && authored.definition.purpose === 'suite') {
      if (authored.block.kind === 'group' && authored.block.purpose === 'setup') return true;
      authored = locate(authored.parent);
    }
    return false;
  }
  function record(scope: BrowserPreparationScope, row: BrowserPreparationRow, restored = false) {
    const { execution } = row;
    if (execution?.kind !== 'action' || execution.actionId !== BROWSER_REQUEST_RULES_ACTION_IDS_V1.set) return;
    const browserSessionId = projectExternalActionBrowserSessionIdV1(execution.actionId, execution.input);
    if (!browserSessionId) return;
    let own = execution.input.rules === null ? null : BrowserRequestRulesV1Schema.parse(execution.input.rules);
    if (restored && own) {
      own = { ...own, services: own.services.map(({ record: _record, ...service }) => service) };
    }
    const inherited = scope.inherited?.rules;
    const rules = inherited ? mergeBrowserRequestRulesV1(inherited, own) : own;
    const preparation = { recordId: row.recordId, browserSessionId, rules };
    scope.byBrowser.set(browserSessionId, preparation);
    if (isSuiteSetupSet(row.path)) scope.suite = preparation;
  }
  function ownScope(path: WorkflowInvocationPathV1) {
    const authored = locate(path);
    if (!authored) return false;
    const { block, definition: owner } = authored;
    return block.kind === 'workflow'
      ? (frozenChildren[block.workflowRef]?.purpose === 'suite'
        || workflowCallOwnsBrowser(owner.purpose, frozenChildren[block.workflowRef]?.purpose))
      : block.kind === 'group' && readWrappedWorkflowSuiteTestV1(block, owner.purpose) !== undefined;
  }
  async function restore(rows: BrowserPreparationRows) {
    const preparedRows = (await rows.completed()).filter(row =>
      row.execution?.kind === 'action' && row.execution.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set);
    preparedRows.sort((a, b) => a.sequence !== undefined && b.sequence !== undefined
      ? (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0)
      : a.acceptedAtMs - b.acceptedAtMs);
    for (const row of preparedRows) {
      if (!await rows.isCurrent(row)) continue;
      const owners: string[] = [];
      let active = true;
      for (let key = row.parentKey; key;) {
        const parent = await rows.parent(key);
        if (!parent || parent.path.blockId === '$root') break;
        if (!await rows.isCurrent(parent)) { active = false; break; }
        if (ownScope(parent.path)) {
          if (isTerminalWorkflowInvocationLifecycleV1(parent.lifecycle)) { active = false; break; }
          owners.unshift(key);
        }
        key = parent.parentKey;
      }
      if (active) record(owners.reduce((scope, key) => enter(key, scope), root), row, true);
    }
  }
  async function scopeOf(rows: BrowserPreparationRows, parentKey?: string) {
    const owners: string[] = [];
    for (let key = parentKey; key;) {
      const row = await rows.parent(key);
      if (!row || row.path.blockId === '$root') break;
      if (ownScope(row.path)) owners.unshift(key);
      key = row.parentKey;
    }
    return owners.reduce((scope, key) => enter(key, scope), root);
  }
  return { root, enter, record, restore, scopeOf };
}

export function inheritedBrowserPreparation(scope: BrowserPreparationScope): PreparedRules | undefined {
  const inherited = scope.inherited;
  return inherited?.rules ? { ...inherited, rules: inherited.rules } : undefined;
}

export function selectBrowserPreparation(scope: BrowserPreparationScope, browserSessionId: string): Preparation | undefined {
  const direct = scope.byBrowser.get(browserSessionId);
  if (direct) return direct;
  // A named Browser cannot bypass the policy carried into this frame.
  if (scope.inherited) return scope.inherited;
  return scope.parent && selectBrowserPreparation(scope.parent, browserSessionId);
}

export function requiresBrowserPreparation(preparation: Preparation | undefined): preparation is PreparedRules {
  return !!preparation?.rules && hasBrowserRequestRulesV1(preparation.rules);
}

export async function readExecutedBrowserPreparation(
  rows: BrowserPreparationRows,
  accepted: Pick<WorkflowAcceptedSnapshotV1, 'definition' | 'frozenChildren'>,
  parentKey: string | undefined,
  browserSessionId: string,
) {
  const preparations = createWorkflowBrowserPreparations(accepted);
  await preparations.restore(rows);
  return selectBrowserPreparation(await preparations.scopeOf(rows, parentKey), browserSessionId);
}
