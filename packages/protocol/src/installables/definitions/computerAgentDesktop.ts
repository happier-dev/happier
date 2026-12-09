import { InstallableDependencyDescriptorSchema } from '../descriptor.js';
export const COMPUTER_AGENT_DESKTOP_INSTALLABLE_KEY = 'computer-agent-desktop';
export const COMPUTER_AGENT_DESKTOP_DEP_ID = 'dep.computer-agent-desktop';

// Retain the complete vendor archive with its macOS helper and Linux clipboard owner.
function asset(target: string, executableSubpath = 'agent-desktop') {
  return { assetName: `agent-desktop-v{version}-${target}.tar.gz`, executableSubpath };
}

export const COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR = InstallableDependencyDescriptorSchema.parse({
  id: COMPUTER_AGENT_DESKTOP_INSTALLABLE_KEY,
  key: COMPUTER_AGENT_DESKTOP_INSTALLABLE_KEY,
  kind: 'dep', version: '1', capabilityId: COMPUTER_AGENT_DESKTOP_DEP_ID,
  display: { name: 'Agent Desktop' },
  description: 'Native desktop accessibility, screen capture and computer input driver.',
  source: { kind: 'github_release_archive', repo: 'vercel-labs/agent-desktop', checksumAssetName: 'checksums.txt', assetsByPlatform: {
    'darwin-arm64': asset('aarch64-apple-darwin'),
    'darwin-x64': asset('x86_64-apple-darwin'),
    'linux-arm64': asset('aarch64-unknown-linux-gnu'),
    'linux-x64': asset('x86_64-unknown-linux-gnu'),
    'win32-arm64': asset('aarch64-pc-windows-msvc', 'agent-desktop.exe'),
    'win32-x64': asset('x86_64-pc-windows-msvc', 'agent-desktop.exe'),
  } },
  binary: { commands: ['agent-desktop'], systemFirst: false, managedFallback: true },
  defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'off' },
  consent: { install: 'required', update: 'required' },
});
