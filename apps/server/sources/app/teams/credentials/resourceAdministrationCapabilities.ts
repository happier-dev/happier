import { TeamCredentialResourceAdministrationCapabilitiesV1Schema, type TeamCredentialDeliveryPolicyV1, type TeamCredentialResourceAdministrationCapabilitiesV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';

type AdministrationCapabilityInput = Readonly<{
    resource: Readonly<{
        enabled: boolean;
        sourceKind?: TeamCredentialSourceBindingV1['kind'];
        deliveryPolicy: TeamCredentialDeliveryPolicyV1;
    }>;
    isSourceCustodian: boolean;
    isQualifiedTeamManager: boolean;
    isQualifiedTeamMember: boolean;
    isAccountCustodian?: boolean;
    readsOwnExternalApiKeys?: boolean;
}>;

/**
 * The one operation-specific administration projector consumed by both Team
 * administration and source-detail administration reads.
 *
 * Mutation leaves remain authoritative and repeat their currentness checks;
 * this projection is the truthful, least-privilege UI/API description of the
 * same roles, never an admission token.
 */
export function projectTeamCredentialResourceAdministrationCapabilities(
    input: AdministrationCapabilityInput,
): TeamCredentialResourceAdministrationCapabilitiesV1 {
    const manager = input.isQualifiedTeamManager || input.isAccountCustodian === true;
    const mayActAsCustodian = input.isQualifiedTeamMember || input.isAccountCustodian === true;
    const custodian = input.isSourceCustodian;
    return TeamCredentialResourceAdministrationCapabilitiesV1Schema.parse({
        manageAudience: manager,
        managePolicy: manager,
        manageLimits: manager,
        // Retargeting and widening are current custodian consent; withdrawal
        // stays with the source custodian after leaving the Team.
        updateBrokerPlacement: custodian && mayActAsCustodian && input.resource.sourceKind !== 'saved_secret',
        updateDeliveryPolicy: custodian,
        narrowDisclosure: custodian && input.resource.deliveryPolicy.preferredAllowedModes.some(route => route !== 'brokered'),
        widenDisclosure: custodian
            && mayActAsCustodian
            && !input.resource.deliveryPolicy.preferredAllowedModes.includes('direct'),
        refreshDirectMaterial: custodian
            && mayActAsCustodian
            && input.resource.enabled
            && input.resource.deliveryPolicy.preferredAllowedModes.includes('direct'),
        disable: input.resource.enabled && (manager || custodian),
        enable: !input.resource.enabled && manager,
        delete: manager || custodian,
        ...(input.readsOwnExternalApiKeys ? { readOwnExternalApiKeys: true } : {}),
    });
}
