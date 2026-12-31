import {
    normalizeConnectedAccountConfiguredBase,
    type ConnectedAccountConfiguredEndpoint,
} from '@happier-dev/cli-common/connectedAccounts';

export {
    normalizeConnectedAccountConfiguredOrigin,
    projectConnectedAccountConfiguredEndpoints,
} from '@happier-dev/cli-common/connectedAccounts';

export { normalizeConnectedAccountConfiguredBase, type ConnectedAccountConfiguredEndpoint };

/** A selected account without a configured base can serve a bare origin. */
export function matchesSelectedConnectedAccountDeployment(
    bases: readonly string[],
    deployment: ConnectedAccountConfiguredEndpoint,
): boolean {
    if (bases.length === 0) return deployment.base === deployment.origin;
    return bases.some(base => {
        try { return normalizeConnectedAccountConfiguredBase(base).base === deployment.base; }
        catch { return false; }
    });
}
