import type * as SshNativeModule from '@happier-dev/ssh-native';
import type {
    NativeSshAvailability,
    NativeSshModule,
    NativeSshStdoutEvent,
} from '@happier-dev/ssh-native';

export function getOptionalSshNativePackage(): typeof SshNativeModule | null {
    return null;
}

export function getOptionalNativeSshAvailability(
    _options?: Parameters<typeof SshNativeModule.getNativeSshAvailability>[0],
): NativeSshAvailability {
    return {
        available: false,
        reason: 'unsupported-platform',
    };
}

export function getOptionalHappierSshNativeModuleSafe(): NativeSshModule | null {
    return null;
}

export function normalizeOptionalNativeSshStdoutEvent(_event: unknown): NativeSshStdoutEvent | null {
    return null;
}
