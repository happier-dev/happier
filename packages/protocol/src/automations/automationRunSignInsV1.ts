import type { AutomationArmingResourceV1 } from '../deployments/machineSecretGrantV1.js';
import { openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1 } from '../deployments/machineSecretGrantV1.js';
import type { QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { WorkflowRunSignInsV1Schema, type WorkflowRunSignInsV1 } from '../workflows/workflowRunSignInsV1.js';
import { automationRunGrantXWingContextV1, type MachineAutomationRunSecretGrantV1 } from './automationApiV3.js';

type RunGrantScope = Omit<MachineAutomationRunSecretGrantV1, 'v' | 'sealedContent'>;

/** The person's own accounts a saved start names for its steps. Unlike a pinned resource, each is read as it is when the Run is due. */
export function listArmedRunSignInAccountsV1(scope: Readonly<{ accountId: string; resources: readonly AutomationArmingResourceV1[] }>): QualifiedConnectedAccountRef[] {
  return scope.resources.flatMap(resource => resource.kind === 'connectedService' && resource.credentialRevision === undefined
    && !resource.teamCredentialResource && resource.ownerAccountId === scope.accountId ? [resource.ref] : []);
}

/** The Run's own identity, kept apart from the box that holds its start. */
function signInsContext(grant: RunGrantScope): Uint8Array {
  return new Uint8Array([...new TextEncoder().encode('sign-ins\0'), ...automationRunGrantXWingContextV1(grant)]);
}

/** The accounts the Home hands to the computer that holds this Run, readable only there. */
export async function sealAutomationRunSignInsV1(input: Readonly<{
  accounts: WorkflowRunSignInsV1['accounts'];
  grant: RunGrantScope;
  recipientXWingPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
  const plaintext = new TextEncoder().encode(JSON.stringify(input.accounts));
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
}>): Promise<WorkflowRunSignInsV1['accounts'] | null> {
  const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: input.sealedSignIns,
    recipientXWingSeed: input.recipientXWingSeed, context: signInsContext(input.grant) });
  if (!plaintext) return null;
  try {
    return WorkflowRunSignInsV1Schema.shape.accounts.parse(JSON.parse(new TextDecoder().decode(plaintext)));
  } catch {
    return null;
  } finally {
    plaintext.fill(0);
  }
}
