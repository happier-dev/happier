import {
    FIRST_PARTY_INSTALL_HOME_ENV_KEY,
    getFirstPartyComponentCatalogEntry,
    resolveFirstPartyComponentPublicReleaseVariant,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';

const cliComponent = getFirstPartyComponentCatalogEntry('happier-cli');
const managedCliSuffixes = PUBLIC_RELEASE_RING_IDS.map(channel => {
    const { installRootName } = resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel });
    return { channel, suffix: `/${installRootName}/current/${cliComponent.binaryRelativePath}` };
});

export function readManagedGuestCliInstallLocation(binaryPath: string) {
    const match = managedCliSuffixes.find(({ suffix }) => binaryPath.endsWith(suffix));
    if (!match) return undefined;
    const installHome = binaryPath.slice(0, -match.suffix.length);
    return installHome ? { channel: match.channel, installHome } : undefined;
}

/** Start the private worker inside the admitted workspace parent on the POSIX guest. */
export function resolveManagedWorkspaceEffectLaunch(input: Readonly<{
    root: string;
    binaryPath: string;
    createParent?: boolean;
}>): Readonly<{ argv: readonly string[]; releaseChannel?: (typeof PUBLIC_RELEASE_RING_IDS)[number] }> {
    // The prepared-image supplier retains the installed binary path, which can
    // live outside the bootstrap user's home. Scope only this worker to that
    // installation. The worker still verifies custody of its executing root.
    const location = input.binaryPath.startsWith('/') ? readManagedGuestCliInstallLocation(input.binaryPath) : undefined;
    const enterWorkspace = (input.createParent ? 'mkdir -p -- "$1" && ' : '') + 'cd "$1" && ';
    const invoke = 'exec "$2" workspace-effect';
    return location
        ? { argv: ['sh', '-c', enterWorkspace + `${FIRST_PARTY_INSTALL_HOME_ENV_KEY}="$3" ${invoke}`,
            'workspace-sync', input.root, input.binaryPath, location.installHome], releaseChannel: location.channel }
        : { argv: ['sh', '-c', enterWorkspace + invoke, 'workspace-sync', input.root, input.binaryPath] };
}
