import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkflowRunObservationReservationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  reserved: z.boolean(),
  runId: z.string().check(z.minLength(1)),
}));

export const WORKFLOW_RUN_STORAGE_HTTP_PATH = '/v3/automations/runs/workflow-storage';

/**
 * The storage owner admits these reads and durable intents through ordinary
 * Account credentials. All other operations require the exact worker publisher;
 * unknown operations fail closed rather than acquiring Account authority.
 */
export function isWorkflowRunExecutorStorageOperationV1(operation: unknown): boolean {
  switch (operation) {
    case 'get':
    case 'read_state.set':
    case 'wait':
    case 'list':
    case 'summaries':
    case 'delivery.pull':
    case 'delivery.ack':
    case 'origin-input.withdrawn':
    case 'invocations.list':
    case 'invocations.get':
    case 'invocations.current':
    case 'invocations.publish_draft':
    case 'invocations.complete_review':
    case 'invocations.recover':
    case 'run-key.census':
    case 'run-key.commit':
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'delete':
      return false;
    default:
      return true;
  }
}
/** Storage operations sent by workflow owners and workers. */
export type WorkflowRunStorageOperation = Readonly<Record<string, unknown> & {
  operation:
    | 'admit' | 'accepted-snapshot.resolve' | 'initialize' | 'get' | 'wait' | 'pause' | 'resume' | 'cancel' | 'delete' | 'read_state.set' | 'list' | 'summaries' | 'recovery.list'
    | 'observation.reserve' | 'invocations.list' | 'invocations.admit' | 'invocations.get' | 'invocations.current' | 'invocations.fact'
    | 'invocations.publish_draft' | 'invocations.complete_review' | 'transition' | 'invocations.recover'
    | 'delivery.pull' | 'delivery.ack' | 'origin-input.withdrawn' | 'run-key.census' | 'run-key.commit';
}>;

