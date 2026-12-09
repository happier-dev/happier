import { InstallableDependencyDescriptorSchema } from '../descriptor.js';
export const COMPUTER_CUA_DRIVER_INSTALLABLE_KEY = 'computer-cua-driver';
export const COMPUTER_CUA_DRIVER_DEP_ID = 'dep.computer-cua-driver';

// Companion libraries are retained; optional perception models are not installed.
function asset(name: string, executableSubpath = 'cua-driver') {
  return { assetName: `cua-driver-rs-{version}-${name}`, executableSubpath };
}

const mac = asset('darwin-universal-binary.tar.gz');
export const COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR = InstallableDependencyDescriptorSchema.parse({
  id: COMPUTER_CUA_DRIVER_INSTALLABLE_KEY,
  key: COMPUTER_CUA_DRIVER_INSTALLABLE_KEY,
  kind: 'dep', version: '1', capabilityId: COMPUTER_CUA_DRIVER_DEP_ID,
  display: { name: 'Native computer driver' },
  description: 'Native screen capture and computer input driver.',
  source: { kind: 'github_release_archive', repo: 'trycua/cua', tagPrefix: 'cua-driver-rs-v', checksumAssetName: 'checksums.txt', assetsByPlatform: {
    'darwin-x64': mac, 'darwin-arm64': mac,
    'linux-x64': asset('linux-x86_64-binary.tar.gz'),
    'linux-arm64': asset('linux-arm64-binary.tar.gz'),
    'win32-x64': asset('windows-x86_64-binary.zip', 'cua-driver.exe'),
    'win32-arm64': asset('windows-arm64-binary.zip', 'cua-driver.exe'),
  } },
  binary: { commands: ['cua-driver'], systemFirst: false, managedFallback: true },
  defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'off' },
  consent: { install: 'required', update: 'required' },
});
