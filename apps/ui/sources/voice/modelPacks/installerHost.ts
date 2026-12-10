import * as NativeModelPackInstaller from './installer.native';

export function getOptionalNativeModelPackInstaller(): typeof NativeModelPackInstaller | null {
    return NativeModelPackInstaller;
}
