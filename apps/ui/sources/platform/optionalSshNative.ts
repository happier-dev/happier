import * as SshNativeModule from '@happier-dev/ssh-native';
import type {
    NativeSshAvailability,
    NativeSshModule,
    NativeSshStdoutEvent,
} from '@happier-dev/ssh-native';

export function getOptionalSshNativePackage(): typeof SshNativeModule | null {
    return SshNativeModule;
}

export function getOptionalNativeSshAvailability(
    options?: Parameters<typeof SshNativeModule.getNativeSshAvailability>[0],
): NativeSshAvailability {
    return SshNativeModule.getNativeSshAvailability(options);
}

export function getOptionalHappierSshNativeModuleSafe(): NativeSshModule | null {
    return SshNativeModule.getOptionalHappierSshNativeModule();
}

export function normalizeOptionalNativeSshStdoutEvent(event: unknown): NativeSshStdoutEvent | null {
    return SshNativeModule.normalizeNativeSshStdoutEvent(event);
}
