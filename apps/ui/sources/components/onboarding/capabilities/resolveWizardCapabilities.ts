import { getOptionalNativeSshAvailability } from '@/platform/optionalSshNative';

import { isWebMobileHost } from '@/utils/platform/webMobileHeuristics';
import type { WizardPlatform } from '../state/wizardTypes';
import { resolveSetupSurfacePolicy } from '@/sync/domains/server/setup/setupSurfacePolicy';

export type WizardCapabilities = Readonly<{
    allowRemoteSshRelayChoice: boolean;
    allowNativeSshMachineSetup: boolean;
    thisComputerLabelVariant: 'this' | 'your';
}>;

export function resolveWizardCapabilities(params: Readonly<{
    platform: WizardPlatform;
    isDesktopShell: boolean;
}>): WizardCapabilities {
    const platform = params.platform;
    const setupPolicy = resolveSetupSurfacePolicy();
    const nativeSshAvailability = platform === 'native'
        ? getOptionalNativeSshAvailability()
        : null;
    return {
        allowRemoteSshRelayChoice:
            platform === 'desktop'
            && params.isDesktopShell
            && setupPolicy.relay.allowRemoteSshRelayHost,
        allowNativeSshMachineSetup:
            platform === 'native'
            && setupPolicy.machine.allowRemoteSshMachineSetup
            && nativeSshAvailability?.available === true,
        // A phone never hosts the Home, in the app or in its browser: the command runs on another machine.
        thisComputerLabelVariant: platform === 'native' || (platform === 'web' && isWebMobileHost()) ? 'your' : 'this',
    };
}
