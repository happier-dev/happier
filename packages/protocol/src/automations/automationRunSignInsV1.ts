import type { AutomationArmingResourceV1 } from '../deployments/machineSecretGrantV1.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1 } from '../deployments/machineSecretGrantV1.js';
import type { QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { z } from '../zodRuntimePolicy.js';
import { RunProviderKeyV1Schema, WorkflowRunSignInsV1Schema, type WorkflowRunSignInsV1 } from '../workflows/workflowRunSignInsV1.js';
import { automationRunGrantXWingContextV1, type MachineAutomationRunSecretGrantV1 } from './automationApiV3.js';

/** What the Home hands to the computer that holds a Run: the accounts and Provider keys its saved start only names. */
export type HandedOverRunSignInsV1 = Pick<WorkflowRunSignInsV1, 'accounts' | 'providerKeys'>;

type RunGrantScope = Omit<MachineAutomationRunSecretGrantV1, 'v' | 'sealedContent'>;

/** The person's own accounts a saved start names for its steps. Unlike a pinned resource, each is read as it is when the Run is due. */
export function listArmedRunSignInAccountsV1(scope: Readonly<{ accountId: string; resources: readonly AutomationArmingResourceV1[] }>): QualifiedConnectedAccountRef[] {
  return scope.resources.flatMap(resource => resource.kind === 'connectedService' && resource.credentialRevision === undefined
    && !resource.brokerPin && !resource.teamCredentialResource && resource.ownerAccountId === scope.accountId ? [resource.ref] : []);
}

/** The person's own Provider keys a saved start names for its steps, read when the Run is due like those accounts. */
export function listArmedRunProviderKeysV1(scope: Readonly<{ accountId: string; resources: readonly AutomationArmingResourceV1[] }>):
  Readonly<{ resourceId: string; ref: string }>[] {
  return scope.resources.flatMap(resource => resource.kind === 'savedSecret' && resource.resourceRevision === undefined
    && resource.ownerAccountId === scope.accountId ? [{ resourceId: resource.resourceId, ref: formatSharedSavedSecretRefV1(resource.resourceId) }] : []);
}

/** The Run's own identity, kept apart from the box that holds its start. */
function signInsContext(grant: RunGrantScope): Uint8Array {
  return new Uint8Array([...new TextEncoder().encode('sign-ins\0'), ...automationRunGrantXWingContextV1(grant)]);
}

/**
 * The accounts and keys the Home hands to the computer that holds this Run, readable only there. Without keys the box
 * holds the plain list of accounts that a computer from before the keys reads. It can't read the other form, and stops.
 */
export async function sealAutomationRunSignInsV1(input: Readonly<{
  signIns: HandedOverRunSignInsV1;
  grant: RunGrantScope;
  recipientXWingPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
  const plaintext = new TextEncoder().encode(JSON.stringify(input.signIns.providerKeys?.length ? input.signIns : input.signIns.accounts));
  try {
    return await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey: input.recipientXWingPublicKey,
      context: signInsContext(input.grant), randomBytes: input.randomBytes });
  } finally {
    plaintext.fill(0);
  }
}

export async function openAutomationRunSignInsV1(input: Readonly<{
  sealedSignIns: string;
  grant: RunGrantScope;
  recipientXWingSeed: Uint8Array;
}>): Promise<HandedOverRunSignInsV1 | null> {
  const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: input.sealedSignIns,
    recipientXWingSeed: input.recipientXWingSeed, context: signInsContext(input.grant) });
  if (!plaintext) return null;
  try {
    const opened: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    const { accounts } = WorkflowRunSignInsV1Schema.shape;
    return Array.isArray(opened) ? { accounts: accounts.parse(opened) }
      : z.strictObject({ accounts, providerKeys: z.array(RunProviderKeyV1Schema) }).parse(opened);
  } catch {
    return null;
  } finally {
    plaintext.fill(0);
  }
}
