import {
    FIRST_PARTY_INSTALL_HOME_ENV_KEY,
    getFirstPartyComponentCatalogEntry,
    resolveFirstPartyComponentPublicReleaseVariant,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';

const cliComponent = getFirstPartyComponentCatalogEntry('happier-cli');
const managedCliSuffixes = PUBLIC_RELEASE_RING_IDS.map(channel => {
    const { installRootName } = resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel });
    return `/${installRootName}/current/${cliComponent.binaryRelativePath}`;
});

/** Start the private worker inside the admitted workspace parent on the POSIX guest. */
export function buildManagedWorkspaceEffectArgv(input: Readonly<{
    root: string;
    binaryPath: string;
    createParent?: boolean;
}>): readonly string[] {
    // The prepared-image supplier retains the installed binary path, which can
    // live outside the bootstrap user's home. Scope only this worker to that
    // installation. The worker still verifies custody of its executing root.
    const suffix = managedCliSuffixes.find(suffix => input.binaryPath.endsWith(suffix));
    const installHome = suffix && input.binaryPath.startsWith('/')
        ? input.binaryPath.slice(0, -suffix.length)
        : undefined;
    const enterWorkspace = (input.createParent ? 'mkdir -p -- "$1" && ' : '') + 'cd "$1" && ';
    const invoke = 'exec "$2" workspace-effect';
    return installHome
        ? ['sh', '-c', enterWorkspace + `${FIRST_PARTY_INSTALL_HOME_ENV_KEY}="$3" ${invoke}`,
            'workspace-sync', input.root, input.binaryPath, installHome]
        : ['sh', '-c', enterWorkspace + invoke, 'workspace-sync', input.root, input.binaryPath];
}
