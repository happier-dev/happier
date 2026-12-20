import { once } from 'node:events';
import { z } from 'zod/mini';
import { handleActionsCommand } from '@/cli/commands/actions';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

const Request = z.strictObject({
  token: z.string(),
  serverId: z.string(),
  homeId: z.string(),
  baseUrl: z.string(),
  artifactId: z.string(),
  enrollment: WorkflowTriggerAddRequestV1Schema,
});

const InvocationResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), kind: z.literal('actions_invoke'), data: z.unknown() }),
  z.object({ ok: z.literal(false), kind: z.literal('actions_invoke'), error: z.object({
    code: z.string(), failureCause: z.optional(z.object({ phase: z.string() })),
  }) }),
]);

async function invoke(serverId: string, actionId: string, input: unknown) {
  // This child owns stdout. Read the actual command envelope without publishing private content.
  let output = '';
  const write = process.stdout.write;
  process.stdout.write = (chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    callback?.();
    return true;
  };
  try {
    await handleActionsCommand([
      'invoke', actionId, '--input-json', JSON.stringify(input), '--yes', '--json', '--server-id', serverId,
    ]);
    const result = InvocationResult.parse(JSON.parse(output));
    return result.ok
      ? { ok: true as const, result: result.data }
      : { ok: false as const, errorCode: result.error.code, phase: result.error.failureCause?.phase };
  } finally {
    process.stdout.write = write;
  }
}

async function drive() {
  let stage = 'requester sign-in';
  try {
    const [raw] = await once(process, 'message');
    const { token, serverId, homeId, baseUrl, artifactId, enrollment } = Request.parse(raw);
    await seedTestServerProfile({ id: serverId, homeId, serverUrl: baseUrl });
    await writeStoredCredentialsForServerId(serverId, { token, encryption: null });
    stage = 'Trigger add';
    const added = await invoke(serverId, WORKFLOW_TRIGGER_ADD_ACTION_ID, enrollment);
    if (!added.ok) return { stage, errorCode: added.errorCode, phase: added.phase };
    const { automationId, revision } = WorkflowTriggerWriteResultV1Schema.parse(added.result).set;

    stage = 'Trigger profile update';
    const updated = await invoke(serverId, WORKFLOW_TRIGGER_UPDATE_ACTION_ID, {
      automationId, expectedRevision: revision, patch: { approvalProfileChoice: artifactId },
    });
    if (!updated.ok) return { stage, errorCode: updated.errorCode, phase: updated.phase };
    const savedContext = WorkflowTriggerWriteResultV1Schema.parse(updated.result).set.context;

    stage = 'Trigger Run Now';
    const started = await invoke(serverId, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, { automationId });
    if (!started.ok) return { stage, errorCode: started.errorCode, phase: started.phase };
    const runId = AutomationV3RunMutationResponseSchema.parse(started.result).workflowRun?.workflowRunId;
    if (!runId) return { stage, errorCode: 'missing_workflow_run' };

    stage = 'Workflow Run wait';
    const settled = await invoke(serverId, 'workflow.run.wait', { runId, timeoutSeconds: 60 });
    if (!settled.ok) return { stage, errorCode: settled.errorCode, phase: settled.phase };

    stage = 'Workflow invocation read';
    const listed = await invoke(serverId, 'workflow.run.invocations.list', { runId, includeContent: true });
    if (!listed.ok) return { stage, errorCode: listed.errorCode, phase: listed.phase };
    return { runId, savedContext, settled: settled.result, listed: listed.result };
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return { stage, errorCode: typeof code === 'string' && /^[a-z0-9_]{1,100}$/i.test(code) ? code
      : error instanceof Error ? error.name : 'unexpected_error' };
  }
}

const result = await drive();
await new Promise<void>((resolve, reject) => {
  if (!process.send) throw new Error('Requester fixture requires an IPC channel');
  process.send(result, error => { if (error) reject(error); else resolve(); });
});
process.disconnect?.();
