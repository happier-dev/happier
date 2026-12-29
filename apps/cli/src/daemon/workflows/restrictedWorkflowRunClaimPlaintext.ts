import {
  openTeamControllerArmedWorkflowGrantV1, useArmedWorkflowRunClaimV1, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { ArmedWorkflowRunFrozenInputsV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { bindHeldWorkflowRun, preserveStoredCredentialsHostContext, type StoredCredentials } from '@/persistence';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { openManagedControllerActionCodecV1, RestrictedWorkflowBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

import type { WorkflowRunSavedSourceV1 } from '@happier-dev/protocol/workflows/workflowRunSourcesV1';
import type { WorkflowRunProviderSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

type PressedWorkflowMaterial = Readonly<{
  birth?: RestrictedWorkflowBirthV1;
  sources?: readonly WorkflowRunSavedSourceV1[];
}>;
const admittedWorkflowMaterial = new WeakMap<ExternalActionExecutionAuthorizationV1, PressedWorkflowMaterial>();

export function retainPressedWorkflowMaterial(
  authorization: ExternalActionExecutionAuthorizationV1, material: PressedWorkflowMaterial,
): void {
  admittedWorkflowMaterial.set(authorization, material);
}

export function readPressedWorkflowMaterial(authorization: ExternalActionExecutionAuthorizationV1 | undefined): PressedWorkflowMaterial | undefined {
  return authorization && admittedWorkflowMaterial.get(authorization);
}

export async function openClaimedRestrictedWorkflowBirth(input: Omit<Parameters<typeof openManagedControllerActionCodecV1>[0], 'installationXWing'>
  & Readonly<{ loadInstallationXWingSeed: () => Promise<Uint8Array> }>): Promise<RestrictedWorkflowBirthV1 | null> {
  const [{ openManagedControllerActionCodecV1 }, { withInstallationXWingSeed }] = await Promise.all([
    import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1'),
    import('../externalActions/openInstalledControllerCodec'),
  ]);
  const { loadInstallationXWingSeed, ...opening } = input;
  return await withInstallationXWingSeed(loadInstallationXWingSeed, installationXWing => {
    const opened = openManagedControllerActionCodecV1({ ...opening, includeInvocation: true, installationXWing });
    opened?.material.machineKey.fill(0);
    const birth = opened?.restrictedWorkflowBirth;
    const key = opened?.guestWorkKey;
    try {
      if (!birth) return null;
      const { guestWorkKey: _storedKey, ...runBirth } = birth.birth;
      return { ...birth, birth: { ...runBirth, ...(key ? { guestWorkKey: encodeBase64(key) } : {}) } };
    } finally {
      key?.fill(0);
    }
  });
}

/** The installed credential stays scoped to the computer. Its claimed Run carries only the requester's Run material. */
export function bindPressedRestrictedStartToCredentials(credentials: StoredCredentials, runId: string,
  requesterAccountId: string, start: RestrictedWorkflowBirthV1 | null, providerSignIns?: WorkflowRunProviderSignInsV1): StoredCredentials {
  const scoped = { token: credentials.token, encryption: null };
  const credentialsForRun = start ? bindHeldRunKey(scoped, { runId, requesterAccountId, birth: start.birth,
    accountXWingPublicKey: decodeBase64(start.accountXWingPublicKey),
    ...(start.stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk: start.stepApprovalAccountMlDsa65Pk } : {}),
    ...(start.sources ? { savedSources: start.sources } : {}),
    ...(start.replaySourceKey ? { replaySourceKey: start.replaySourceKey } : {}),
  }) : scoped;
  return Object.defineProperty(credentialsForRun, 'pressedWorkflowRun', {
    value: Object.freeze({ runId, requesterAccountId, ...(!start && providerSignIns ? { providerSignIns } : {}) }), enumerable: false,
  });
}

function rearmRequired(): Error {
  return Object.assign(new Error('automation_rearm_required'), { code: 'automation_rearm_required' });
}

type ArmOpening = Parameters<typeof openTeamControllerArmedWorkflowGrantV1>[0];

/** Prepare the same scoped first start using only the admitted arm and this computer's installation keys. */
export async function useTeamArmedWorkflowFirstStart<T>(input: Readonly<{
  frozenInputs: ArmedWorkflowRunFrozenInputsV1;
  teamController: Pick<ArmOpening, 'presetId' | 'installation' | 'requesterBinding'>;
  grant: ArmOpening['grant'];
  installationEd25519SecretKey: Uint8Array;
  installationXWingSeed: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
  use: (start: RestrictedWorkflowFirstStart,
    arm: Parameters<ArmOpening['use']>[0]) => Promise<T>;
}>): Promise<T | null> {
  const { grant, frozenInputs, teamController, signal } = input;
  const { runId, automationRunId, triggerOccurrence, triggerEvidenceEnvelope, accountCurrentness } = frozenInputs;
  if (runId !== automationRunId || accountCurrentness.mode !== 'e2ee'
    || (triggerOccurrence === undefined) !== (triggerEvidenceEnvelope === null)
    || (triggerOccurrence === undefined && frozenInputs.triggerDefinitionEnvelope !== null)) return null;
  let envelope: unknown;
  if (triggerEvidenceEnvelope !== null) {
    try { envelope = JSON.parse(triggerEvidenceEnvelope); } catch { return null; }
  }
  signal?.throwIfAborted();
  return await openTeamControllerArmedWorkflowGrantV1({ ...teamController, grant,
    installationEd25519SecretKey: input.installationEd25519SecretKey, installationXWingSeed: input.installationXWingSeed,
    ...(triggerOccurrence ? { trigger: { envelope, occurrence: triggerOccurrence } } : {}),
    use: async arm => {
      const { material, trigger } = arm;
      signal?.throwIfAborted();
      return await useArmedWorkflowRunClaimV1({ material, runId, accountCurrentness, trigger, randomBytes: input.randomBytes,
        use: async claim => {
          signal?.throwIfAborted();
          return await input.use(claim, arm);
        } });
    },
  });
}

/** One Run's key and the public key it answers to, beside a sign-in that stays otherwise unchanged. */
export function bindHeldRunKey(credentials: StoredCredentials, { accountXWingPublicKey, ...run }: Parameters<typeof bindHeldWorkflowRun>[1]
  & Readonly<{ accountXWingPublicKey: Uint8Array }>): StoredCredentials {
  return bindHeldWorkflowRun(preserveStoredCredentialsHostContext(credentials, { ...credentials, accountXWingPublicKey }), run);
}

/** The computer's own sign-in plus the Run key and the person's public key its sealed start brought, exactly as a guest's Run is held. */
export function bindRestrictedStartToCredentials(credentials: StoredCredentials, runId: string,
  start: Pick<RestrictedWorkflowFirstStart, 'runDataKey' | 'recipientKeyEnvelopes' | 'ownerWriteRecipient' | 'launchFacts' | 'roles' | 'signIns' | 'launchProfiles' | 'approvalProfiles' | 'stepApprovalAccountMlDsa65Pk'>,
  namedSessions?: NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['namedSessions'],
): StoredCredentials {
  const owner = start.recipientKeyEnvelopes[0];
  if (!owner) throw rearmRequired();
  return bindHeldRunKey(credentials, { runId, accountXWingPublicKey: decodeBase64(start.ownerWriteRecipient.publicKey),
    ...(start.stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk: start.stepApprovalAccountMlDsa65Pk } : {}), birth: {
    runDataKey: encodeBase64(start.runDataKey), dataEncryptionKey: owner.encryptedDataKey, launchFacts: start.launchFacts,
    ...(start.roles ? { roles: start.roles } : {}),
    ...(start.launchProfiles ? { launchProfiles: start.launchProfiles } : {}),
    ...(start.approvalProfiles ? { approvalProfiles: start.approvalProfiles } : {}),
    ...(start.signIns ? { signIns: start.signIns } : {}), ...(namedSessions ? { namedSessions } : {}) } });
}
