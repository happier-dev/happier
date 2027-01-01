import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1, WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowRunAcceptedContextV1, WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type {
  ServerAccountScope,
  ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';

import {
  readWorkflowEditorDraftSeed,
  storeWorkflowEditorDraftSeed,
} from './workflowEditorDraftSeed';

/**
 * "Debug in editor" (Plan D `UD4`): a failed Run's step, opened in the workflow it came from as the place to
 * re-run from. The seed names the exact source occurrence and attempt the re-run starts at and what the Run
 * accepted (its inputs and placement), so "Re-run from here" asks the Run admission owner for exactly that cut.
 * It admits nothing and grants nothing: the server re-checks source read and destination use at the start.
 *
 * Like the other editor seeds it travels through the temporary store, so the route carries only an opaque id.
 */
export type WorkflowDebugOccurrence = Readonly<{
  fromOccurrencePath: WorkflowInvocationPathV1;
  sourceAttemptId: string;
}>;

export type WorkflowDebugRunSeed = WorkflowDebugOccurrence & Readonly<{
  sourceRunId: string;
  originSessionId?: string;
  /** The saved workflow the Run came from; the editor shows the debug context only for that workflow. */
  definitionId: string;
  sourceStructure: Readonly<{
    definition: WorkflowDefinitionV1;
    frozenChildren: WorkflowRunAcceptedContextV1['frozenChildren'];
  }>;
  /** The failed step's name as the Run showed it. */
  stepLabel: string;
  /** The source of a failed child step, taken from this Run's accepted child definition. */
  childSourceRef?: string;
  inputs:
    | WorkflowRunAcceptedContextV1['inputs']
    | Readonly<Record<string, JsonValue>>;
  project: WorkflowProjectTargetV1;
  executionTarget: WorkflowRunAcceptedContextV1['executionTarget'];
  testStep?: WorkflowRunGetResultV1['testStep'];
}>;

const WORKFLOW_DEBUG_RUN_SEED_KIND =
  'happier.workflow-debug-run-seed.v1' as const;

/** Returns the opaque route parameter for a debugged Run. */
export function storeWorkflowDebugRunSeed(
  seed: WorkflowDebugRunSeed,
  accountLifetime?: ServerAccountScopeLifetime | null,
): string {
  return storeWorkflowEditorDraftSeed(
    WORKFLOW_DEBUG_RUN_SEED_KIND,
    seed,
    accountLifetime,
  );
}

/** Reads without consuming: a debugged Run stays the editor's context for as long as the route names it. */
export function readWorkflowDebugRunSeed(
  dataId: string,
  scope?: ServerAccountScope | null,
): WorkflowDebugRunSeed | null {
  return readWorkflowEditorDraftSeed(
    WORKFLOW_DEBUG_RUN_SEED_KIND,
    dataId,
    scope,
  );
}
