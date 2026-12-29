import { MACHINE_PRESET_PREPARE_ACTION_ID_V1, type MachinePresetActionInputV1 } from '../machines/managed/machinePresetActionsV1.js';
import type { BillingCapabilitiesV1 } from '../machines/managed/providerFactsV1.js';
import type { MachineProvisionerContributionV1, MachineProvisionerSelectionProjectionV1 } from '../plugins/contributions/machineProvisioners.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import type { ExternalActionExecutionAuthorizationV1 } from './externalActionApi.js';

/** Private facts from the admitted Fresh placement and its selected provisioner. */
export type UnattendedPresetPreparationEvidenceV1 = Readonly<{
  accountId: string;
  installationId: string;
  input: MachinePresetActionInputV1<typeof MACHINE_PRESET_PREPARE_ACTION_ID_V1>;
}> & (Readonly<{ savedRebuildConsent: true }> | Readonly<{
  savedRebuildConsent?: undefined;
  provisionerBilling: BillingCapabilitiesV1;
  selectedBilling?: BillingCapabilitiesV1;
  placement: NonNullable<MachineProvisionerContributionV1['sessionPlacement']>['kind'] | null;
  prices: readonly Pick<MachineProvisionerSelectionProjectionV1['prices'][number], 'amount'>[];
}>);

export type UnattendedPresetPreparationPolicyV1 = Readonly<{
  kind: 'unattended_local_preset_preparation' | 'interactive_approval_required' | 'stale_preparation_admission';
}>;

// The originating and receiving installation are the same daemon. Bind its live
// Fresh placement to the exact Home-issued child token for this delivery.
const deliveries = new Map<string, UnattendedPresetPreparationEvidenceV1>();

export async function withUnattendedPresetPreparationDeliveryV1<T>(
  authorization: ExternalActionExecutionAuthorizationV1,
  evidence: UnattendedPresetPreparationEvidenceV1,
  deliver: () => Promise<T>,
): Promise<T> {
  const { token } = authorization;
  deliveries.set(token, evidence);
  try {
    return await deliver();
  } finally {
    if (deliveries.get(token) === evidence) deliveries.delete(token);
  }
}

function isZeroPrice({ amount }: { amount: string }): boolean {
  return /^-?0+(?:\.0+)?$/u.test(amount);
}

function isLocalUnbilled(billing: BillingCapabilitiesV1): boolean {
  return billing.location === 'local' && billing.stoppedBilling === 'not-billed'
    && (billing.storageCharges?.every(isZeroPrice) ?? true);
}

export function readUnattendedPresetPreparationEvidenceV1(
  authorization: ExternalActionExecutionAuthorizationV1 | undefined,
): UnattendedPresetPreparationEvidenceV1 | undefined {
  return authorization && deliveries.get(authorization.token);
}

export function resolveUnattendedPresetPreparationPolicyV1(
  authorization: ExternalActionExecutionAuthorizationV1 | undefined,
  evidence: UnattendedPresetPreparationEvidenceV1,
  input: unknown,
  interactiveApprovalRequired: boolean,
): UnattendedPresetPreparationPolicyV1 {
  const binding = authorization?.binding;
  if (!binding || binding.actionId !== MACHINE_PRESET_PREPARE_ACTION_ID_V1
    || binding.accountId !== evidence.accountId || binding.installationId !== evidence.installationId
    || binding.serverIdentityId !== evidence.input.homeId || binding.machineId !== evidence.input.machineId
    || !sameStrictJsonValue(binding.presetPreparationAdmission, evidence.input)
    || !sameStrictJsonValue(input, evidence.input)) {
    return { kind: 'stale_preparation_admission' };
  }
  if (interactiveApprovalRequired || (!evidence.savedRebuildConsent && (evidence.placement !== 'controller-local'
    || !isLocalUnbilled(evidence.provisionerBilling) || (evidence.selectedBilling && !isLocalUnbilled(evidence.selectedBilling))
    || !evidence.prices.every(isZeroPrice)))) {
    return { kind: 'interactive_approval_required' };
  }
  return { kind: 'unattended_local_preset_preparation' };
}
