export const CUA_CLI_ARCHIVE_SOURCE = {
    kind: 'githubReleaseArchive', installId: 'dep.cua-cli', repo: 'trycua/cua',
    tagPrefix: 'cua-sdk-v', checksumAssetName: 'checksums.txt',
    assetsByPlatform: {
        'darwin-arm64': { assetName: 'cua-cli-{version}-darwin-arm64.tar.gz', executableSubpath: 'cua' },
        'darwin-x64': { assetName: 'cua-cli-{version}-darwin-x64.tar.gz', executableSubpath: 'cua' },
        'linux-arm64': { assetName: 'cua-cli-{version}-linux-arm64.tar.gz', executableSubpath: 'cua' },
        'linux-x64': { assetName: 'cua-cli-{version}-linux-x64.tar.gz', executableSubpath: 'cua' },
        'win32-arm64': { assetName: 'cua-cli-{version}-windows-arm64.zip', executableSubpath: 'cua.exe' },
        'win32-x64': { assetName: 'cua-cli-{version}-windows-x64.zip', executableSubpath: 'cua.exe' },
    },
} as const;
