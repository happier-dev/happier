import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';

/**
 * Whether the person at this terminal can answer the question of an Action that can't be undone. A paired CLI and a
 * limited token can't: their request stays with the App.
 */
export function answersOwnTerminalQuestion(spec: Pick<ActionSpec, 'irreversible'>, token: string): boolean {
  if (spec.irreversible !== true) return false;
  const signIn = readAuthTokenProvenance(decodeJwtPayload(token), { allowLegacyHome: true })?.provenance;
  return signIn?.kind === 'account' && signIn.authority === 'present_user';
}

/** The name of a secret or computer, from the lists this person can read. Other targets read as they were typed. */
export async function readApprovalTargetName(reference: ApprovalActionReference,
  execute: (actionId: 'secrets.list' | 'machines.list', input: Readonly<Record<string, never>>) => Promise<ActionExecuteResult>,
): Promise<string | undefined> {
  if (reference.kind !== 'savedSecret' && reference.kind !== 'machine') return;
  const secret = reference.kind === 'savedSecret';
  const listed = await execute(secret ? 'secrets.list' : 'machines.list', {});
  if (!listed.ok) return;
  const entries = readRecord(listed.result)[secret ? 'secrets' : 'items'];
  const found = Array.isArray(entries) ? entries.map(readRecord).find(entry =>
    secret ? formatSharedSavedSecretRefV1(String(entry.secretId)) === reference.id : entry.machineId === reference.id) : undefined;
  const name = secret ? found?.name : found?.label;
  return typeof name === 'string' && name.trim() ? name : undefined;
}
