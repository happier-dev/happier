import {
  openTeamControllerArmedWorkflowGrantV1, useArmedWorkflowRunClaimV1, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { ArmedWorkflowRunFrozenInputsV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { bindHeldWorkflowRun, preserveStoredCredentialsHostContext, type StoredCredentials } from '@/persistence';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { openManagedControllerActionCodecV1 as openManagedControllerActionCodec, RestrictedWorkflowBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

import type { WorkflowRunSavedSourceV1 } from '@happier-dev/protocol/workflows/workflowRunSourcesV1';
import type { sealWorkflowStartEnvironmentsV1 as sealWorkflowStartEnvironments, WorkflowRunProviderSignInsV1, WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { PressedRestrictedWorkflowStart } from './runInstalledRestrictedWorkflowFirstStart';

type PressedWorkflowMaterial = Readonly<{
  birth?: RestrictedWorkflowBirthV1;
  signIns?: WorkflowRunSignInsV1;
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

type WorkflowCodecOpening = Omit<Parameters<typeof openManagedControllerActionCodec>[0], 'installationXWing'>
  & Readonly<{ loadInstallationXWingSeed: () => Promise<Uint8Array> }>;

async function openClaimedWorkflowCodec({ loadInstallationXWingSeed, ...opening }: WorkflowCodecOpening) {
  const [{ openManagedControllerActionCodecV1 }, { withInstallationXWingSeed }] = await Promise.all([
    import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1'),
    import('../externalActions/openInstalledControllerCodec'),
  ]);
  return await withInstallationXWingSeed(loadInstallationXWingSeed, installationXWing => {
    const opened = openManagedControllerActionCodecV1({ ...opening, includeInvocation: true, installationXWing });
    opened?.material.machineKey.fill(0);
    return opened;
  });
}

export async function openClaimedPlainWorkflowSignIns(input: WorkflowCodecOpening): Promise<WorkflowRunSignInsV1 | null> {
  const opened = await openClaimedWorkflowCodec(input);
  opened?.guestWorkKey?.fill(0);
  return opened?.backgroundStartMode === 'plain' ? opened.runSignIns ?? null : null;
}

export async function openClaimedRestrictedWorkflowBirth(input: WorkflowCodecOpening): Promise<RestrictedWorkflowBirthV1 | null> {
  const opened = await openClaimedWorkflowCodec(input);
  const birth = opened?.restrictedWorkflowBirth;
  const key = opened?.guestWorkKey;
  try {
    if (!birth) return null;
    const { guestWorkKey: _storedKey, ...runBirth } = birth.birth;
    return { ...birth, birth: { ...runBirth, ...(key ? { guestWorkKey: encodeBase64(key) } : {}) } };
  } finally {
    key?.fill(0);
  }
}

/** The installed credential stays scoped to the computer. Its claimed Run carries only the requester's Run material. */
export function bindPressedRestrictedStartToCredentials(credentials: StoredCredentials, runId: string,
  requesterAccountId: string, start: RestrictedWorkflowBirthV1 | null, providerSignIns?: WorkflowRunProviderSignInsV1,
  signIns?: WorkflowRunSignInsV1): StoredCredentials {
  const scoped = { token: credentials.token, encryption: null };
  const credentialsForRun = start ? bindHeldRunKey(scoped, { runId, requesterAccountId, birth: start.birth,
    accountXWingPublicKey: decodeBase64(start.accountXWingPublicKey),
    ...(start.stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk: start.stepApprovalAccountMlDsa65Pk } : {}),
    ...(start.sources ? { savedSources: start.sources } : {}),
    ...(start.replaySourceKey ? { replaySourceKey: start.replaySourceKey } : {}),
  }) : scoped;
  const environments = signIns?.startEnvironments;
  const roles = start ? undefined : signIns?.workflowRoles;
  const launchProfiles = !start && Array.isArray(environments)
    ? environments.flatMap(environment => environment.launchProfile ? [environment.launchProfile] : [])
    : [];
  return bindScopedWorkflowRun(credentialsForRun, { runId, requesterAccountId,
    ...(!start && providerSignIns ? { providerSignIns } : {}), ...(signIns ? { signIns } : {}),
    ...(launchProfiles.length ? { launchProfiles } : {}), ...(roles ? { roles } : {}) });
}

export function bindKeptStartToCredentials(credentials: StoredCredentials, runId: string, requesterAccountId: string,
  kept: NonNullable<PressedRestrictedWorkflowStart['kept']>,
  namedSessions?: NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['namedSessions']): StoredCredentials {
  const scoped = { token: credentials.token, encryption: null };
  if (kept.mode === 'e2ee') return bindScopedWorkflowRun(
    bindRestrictedStartToCredentials(scoped, runId, kept.start, namedSessions, requesterAccountId), { runId, requesterAccountId });
  const { signIns, launchFacts, roles, approvalProfiles, launchProfiles, jobPresetWorkSettings } = kept;
  return bindScopedWorkflowRun(scoped, { runId, requesterAccountId, signIns, launchFacts, roles, approvalProfiles, launchProfiles, jobPresetWorkSettings });
}

function bindScopedWorkflowRun(credentials: StoredCredentials, scope: NonNullable<StoredCredentials['pressedWorkflowRun']>): StoredCredentials {
  return Object.defineProperty(credentials, 'pressedWorkflowRun', { value: Object.freeze(scope), enumerable: false });
}

/** A saved launch environment gets the Run's scope before a Session reads it. */
export async function sealKeptRunStartEnvironments(signIns: WorkflowRunSignInsV1 | undefined, installationXWingSeed: Uint8Array,
  scope: Parameters<typeof sealWorkflowStartEnvironments>[0]['scope'],
  randomBytes: (length: number) => Uint8Array): Promise<WorkflowRunSignInsV1 | undefined> {
  if (!signIns || !Array.isArray(signIns.startEnvironments)) return signIns;
  const [{ createXWingDraft11Recipient }, { sealWorkflowStartEnvironmentsV1 }] = await Promise.all([
    import('@happier-dev/protocol/crypto/xWingDraft11'),
    import('@happier-dev/protocol/workflows/workflowRunSignInsV1'),
  ]);
  const recipient = await createXWingDraft11Recipient(installationXWingSeed);
  try {
    return { ...signIns, startEnvironments: await sealWorkflowStartEnvironmentsV1({ environments: signIns.startEnvironments,
      scope, recipientXWingPublicKey: recipient.publicKey, randomBytes }) };
  } finally { recipient.secretKey.fill(0); }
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
  installationSecretKey: Uint8Array;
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
    installationSecretKey: input.installationSecretKey, installationXWingSeed: input.installationXWingSeed,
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
  start: Pick<RestrictedWorkflowFirstStart, 'runDataKey' | 'recipientKeyEnvelopes' | 'ownerWriteRecipient' | 'launchFacts' | 'roles' | 'signIns' | 'brokerRefresh' | 'launchProfiles' | 'jobPresetWorkSettings' | 'approvalProfiles' | 'stepApprovalAccountMlDsa65Pk'>,
  namedSessions?: NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['namedSessions'],
  requesterAccountId?: string,
): StoredCredentials {
  const owner = start.recipientKeyEnvelopes[0];
  if (!owner) throw rearmRequired();
  const { codingPromptBehaviorV1, ...launchFacts } = start.launchFacts;
  return bindHeldRunKey(credentials, { runId, requesterAccountId, accountXWingPublicKey: decodeBase64(start.ownerWriteRecipient.publicKey),
    ...(start.stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk: start.stepApprovalAccountMlDsa65Pk } : {}), birth: {
    runDataKey: encodeBase64(start.runDataKey), dataEncryptionKey: owner.encryptedDataKey, launchFacts,
    ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}),
    ...(start.roles ? { roles: start.roles } : {}),
    ...(start.launchProfiles ? { launchProfiles: start.launchProfiles } : {}),
    ...(start.jobPresetWorkSettings ? { jobPresetWorkSettings: start.jobPresetWorkSettings } : {}),
    ...(start.approvalProfiles ? { approvalProfiles: start.approvalProfiles } : {}),
    ...(start.brokerRefresh ? { brokerRefresh: start.brokerRefresh } : {}),
    ...(start.signIns ? { signIns: start.signIns } : {}), ...(namedSessions ? { namedSessions } : {}) } });
}
