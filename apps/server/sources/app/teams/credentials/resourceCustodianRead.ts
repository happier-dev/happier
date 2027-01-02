import { readTeamComputePermissionSourcesInTx } from '@/app/sandboxes/teamComputeStartPermissions';
import type { Tx } from '@/storage/inTx';
import type { TeamOperationAuthenticationContext } from '../actorContext';
import { readTeamCredentialSourceResourceAdministrationInTx } from './resourceRead';

/** Direct reconciliation consumes the existing custodian/source summary owner,
 * not a Team census or the stripped public source-administration projection. */
export async function readTeamCredentialCustodianResourcePageInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    cursor?: string;
    limit?: number;
    includeAccountShares?: true;
    projection?: 'sources' | 'broker-permissions';
    membershipTeamId?: string;
}>) {
    const result = await readTeamCredentialSourceResourceAdministrationInTx(tx, { ...input, scope: 'custodian' });
    if (!result.ok) return result;
    const teamComputePermissionSources = input.projection === 'broker-permissions' && !input.cursor && !input.membershipTeamId
        ? await readTeamComputePermissionSourcesInTx(tx, input)
        : [];
    return { ...result, page: {
        resources: result.readinessResources,
        ...(result.directSources === undefined ? {} : { directSources: result.directSources }),
        ...(result.brokerPermissionSources === undefined ? {} : { brokerPermissionSources: result.brokerPermissionSources }),
        ...(teamComputePermissionSources.length ? { teamComputePermissionSources } : {}),
        nextCursor: result.page.nextCursor,
        viewer: { manageCredentials: false, offerOwnCredential: true },
    } };
}
