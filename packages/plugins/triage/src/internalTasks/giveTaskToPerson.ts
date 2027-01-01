import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';

import { triageTaskWriteInvocationFailureV1 } from '../actions/taskWriteFailure.js';
import { internalTaskWriteFailureV1 } from './source.js';

type TaskWriteFailure = Exclude<TriageTaskWriteResultV1, { kind: 'applied' }>;

export type TaskPersonAssignment = Readonly<{
  scope: PluginActionInputById['tasks.internal.share']['scope'];
  address: Pick<PluginActionInputById['tasks.internal.share'], 'taskId' | 'ownerAccountId'>;
  personId: string;
  fields?: NonNullable<PluginActionInputById['tasks.internal.edit']['fields']>;
  expectedVersion?: number;
  share: boolean;
  shareFailure?: TaskWriteFailure | null;
  recover?: boolean;
}>;
type TaskPersonActions = Readonly<{
  read(input: PluginActionInputById['tasks.internal.read'], signal: AbortSignal): Promise<PluginActionResultById['tasks.internal.read']>;
  share(input: PluginActionInputById['tasks.internal.share'], signal: AbortSignal): Promise<PluginActionResultById['tasks.internal.share']>;
  edit(input: PluginActionInputById['tasks.internal.edit'], signal: AbortSignal): Promise<PluginActionResultById['tasks.internal.edit']>;
}>;

/** Give the Task to its Responsible person, asking and granting access when the recipient is someone else. */
export async function giveTaskToPerson(host: TaskPersonActions, assignment: TaskPersonAssignment, signal: AbortSignal) {
  const { address, personId } = assignment;
  const toSelf = personId === assignment.scope.accountId;
  let { expectedVersion } = assignment;
  let shareFailure = assignment.shareFailure ?? null;
  let grantApplied = false;
  // A lost edit response can only be resolved by an exact read before another edit.
  if (assignment.recover) {
    const read = await host.read(address, signal).catch(error => ({ failure: triageTaskWriteInvocationFailureV1(error) }));
    if ('failure' in read) return { failure: read.failure, expectedVersion, shareFailure, grantApplied };
    if (signal.aborted) return { expectedVersion, shareFailure, grantApplied };
    if (read.status !== 'applied') {
      const failure: TaskWriteFailure = read.status === 'refused' || read.status === 'failed' || read.status === 'unavailable'
        ? internalTaskWriteFailureV1(read) : { kind: 'uncertain' };
      return { failure, expectedVersion, shareFailure, grantApplied };
    }
    expectedVersion = read.todo.version;
    const alreadyGiven = toSelf
      ? assignment.fields === undefined && read.todo.owner === personId
      : read.todo.ask?.to === personId && read.todo.ask.by === assignment.scope.accountId
        && (read.todo.owner === personId || read.todo.ask.answer === 'not_now');
    if (alreadyGiven) return { edited: read, expectedVersion, shareFailure, grantApplied };
  }
  if (assignment.share && !toSelf) {
    try {
      const grant = await host.share({ scope: assignment.scope, ...address,
        principal: { kind: 'account', accountId: personId }, accessLevel: 'edit' }, signal);
      if (grant.status === 'applied') {
        expectedVersion = grant.todo.version ?? expectedVersion;
        shareFailure = null;
        grantApplied = true;
      } else shareFailure = internalTaskWriteFailureV1(grant);
    } catch (error) {
      shareFailure = triageTaskWriteInvocationFailureV1(error);
    }
  }
  if (signal.aborted) return { expectedVersion, shareFailure, grantApplied };
  try {
    const edited = await host.edit({
      ...address, fields: { ...assignment.fields, owner: personId },
      ...(toSelf ? {} : { ask: { ask: personId } }),
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
    }, signal);
    return { edited, expectedVersion, shareFailure, grantApplied };
  } catch (error) {
    return { failure: triageTaskWriteInvocationFailureV1(error), expectedVersion, shareFailure, grantApplied };
  }
}
