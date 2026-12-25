import type { ActionExecuteResult } from '@happier-dev/protocol';
import { ActionOperationGetV1ResponseSchema, ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { SessionAcceptedWorkspaceV2Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

type Execute = (actionId: 'session.status.get' | 'projects.inspect' | 'action.operations.list' | 'action.operations.get',
  input: unknown, signal?: AbortSignal) => Promise<ActionExecuteResult>;

/** What a typed command prints on stderr while the repository's setup commands wait for the person. */
export function printProjectSetupApprovalNotice(code: string, startedInSession = false): void {
  console.error(startedInSession
    ? `Setup approval required (${code}). Open the Session in Happier and approve the setup to continue.`
    : `Setup approval required (${code}). Approve setup in Happier to continue.`);
}

/** A Run's start returns before its launch meets the setup, so its Project says whether the setup is approved.
 * Only the launch knows that the person skipped it in this Session, so the text doesn't claim that the Run waits. */
export async function printRunProjectSetupApprovalNotice(execute: Execute, sessionId: string): Promise<void> {
  try {
    const status = await execute('session.status.get', { sessionId, includeAcceptedWorkspace: true });
    if (!status.ok) return;
    const accepted = SessionAcceptedWorkspaceV2Schema.safeParse(readRecord(status.result).acceptedWorkspace);
    if (!accepted.success) return;
    const inspected = await execute('projects.inspect', { workspace: accepted.data.checkout, read: { kind: 'setup' }, reviewSetupConsent: true });
    const definition = inspected.ok ? ProjectDefinitionInspectOutputSchema.safeParse(inspected.result) : null;
    const consent = definition?.success ? definition.data.setupConsent : undefined;
    if (consent?.kind === 'required') {
      console.error(`Nobody has approved this folder's setup (${consent.code}). If the Session asks about it, answer there so the Run can start.`);
    }
  } catch {
    // The Run started. Its Session shows the same question.
  }
}

/** A Session's start stays open while its setup waits. The change that announces the Session also announces its operation. */
export async function withSessionStartSetupNotice<T>(input: Readonly<{
  execute: Execute; token: string; serverId: string; machineId: string; requestId: string;
}>, start: () => Promise<T>): Promise<T> {
  const { observeAccountChanges } = await import('@/api/observeAccountChanges');
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const address = { serverId: input.serverId, machineId: input.machineId };
  let found = false;
  let changed = false;
  let reading = false;
  const read = async () => {
    const listed = await input.execute(ACTION_OPERATION_LIST_ACTION_ID_V1, { ...address,
      requestIdentity: { actionId: 'session.spawn_new', requestId: input.requestId } }, signal);
    const operation = listed.ok ? ActionOperationListV1ResponseSchema.safeParse(listed.result).data?.items[0] : undefined;
    if (!operation || signal.aborted) return;
    found = true;
    const held = await input.execute(ACTION_OPERATION_GET_ACTION_ID_V1, { ...address, operationId: operation.operationId,
      waitForTerminal: true, includeSetupReview: true }, signal);
    const current = held.ok ? ActionOperationGetV1ResponseSchema.safeParse(held.result).data : undefined;
    if (!signal.aborted && current?.kind === 'found' && current.operation.setupReview) {
      printProjectSetupApprovalNotice(current.operation.setupReview.code, true);
    }
  };
  const observation = observeAccountChanges({ token: input.token }, {
    onChange: () => {
      changed = true;
      if (reading) return;
      reading = true;
      void (async () => {
        while (changed && !found && !signal.aborted) {
          changed = false;
          // A lost read says nothing about the start, which reports its own outcome.
          await read().catch(() => undefined);
        }
        reading = false;
      })();
    },
    onError: () => undefined,
  });
  try {
    return await start();
  } finally {
    lifetime.abort();
    await observation.dispose();
  }
}
