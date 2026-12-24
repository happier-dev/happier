import type { HomeAuthenticationOptionsV1 } from '@happier-dev/protocol/home/governance';

/**
 * The account types people can create while the owner has chosen none in Policies. `permittedAccountModes` is what
 * the owner could choose; the Home names one in `recommendedProvisioningMode` when only that one applies.
 */
export function readUnchosenAccountModes(options: HomeAuthenticationOptionsV1): readonly ('e2ee' | 'plain')[] {
    return options.recommendedProvisioningMode ? [options.recommendedProvisioningMode] : options.permittedAccountModes;
}
