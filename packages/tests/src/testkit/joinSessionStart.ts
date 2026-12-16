import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionOperationGetV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ProjectDaemonFixture } from './daemon/projectDaemon';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

/** The person publishes the Session's keys on the Machine's accepted receipt, then joins the start's result. */
export async function joinSessionStart(person: Readonly<{ executeAsPerson(actionId: ActionId, input: unknown): ReturnType<Person['executeAsPerson']> }>, serverId: string, started: Awaited<ReturnType<Person['executeAsPerson']>>) {
  const receipt = started.ok ? SessionSpawnNewActionResultV1Schema.safeParse(started.result) : undefined;
  if (!receipt?.success || receipt.data.type !== 'pending' || !receipt.data.operation) return started;
  const observed = await person.executeAsPerson('action.operations.get', { ...receipt.data.operation, serverId, waitForTerminal: true });
  if (!observed.ok) return observed;
  const found = ActionOperationGetV1ResponseSchema.parse(observed.result);
  if (found.kind !== 'found') throw new Error(`The accepted start has no operation: ${JSON.stringify(found)}`);
  return readActionOperationTerminalResultV1(found.operation) ?? observed;
}
