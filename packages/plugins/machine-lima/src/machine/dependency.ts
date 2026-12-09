// Preserve the archive root so limactl can find its
// adjacent share/lima guest agents and templates. QEMU stays a separate tool.
export const limaArchiveSource = {
  kind: 'githubReleaseArchive', installId: 'dep.lima', repo: 'lima-vm/lima', checksumAssetName: 'SHA256SUMS',
  assetsByPlatform: {
    'darwin-arm64': {
      assetName: 'lima-{version}-Darwin-arm64.tar.gz', executableSubpath: 'bin/limactl',
    },
    'darwin-x64': {
      assetName: 'lima-{version}-Darwin-x86_64.tar.gz', executableSubpath: 'bin/limactl',
    },
    'linux-arm64': {
      assetName: 'lima-{version}-Linux-aarch64.tar.gz', executableSubpath: 'bin/limactl',
    },
    'linux-x64': {
      assetName: 'lima-{version}-Linux-x86_64.tar.gz', executableSubpath: 'bin/limactl',
    },
  },
} as const;
