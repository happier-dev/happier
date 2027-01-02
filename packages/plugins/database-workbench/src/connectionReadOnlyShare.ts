import { PluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseConnectionProvisionReadOnlyInputV1Schema } from '@happier-dev/database-protocol';
import type { AccountDataContext } from './accountDataContext.js';
import { connectionPlacement, ownedConnection } from './connectionRecords.js';

export const readOnlyTeamShareReview = {
    title: { key: 'plugins.database.connect.readOnlyShareAction', fallback: 'Share read-only database access' },
    dangerLevel: 'writesRemote',
    confirmation: {
        title: { key: 'plugins.database.connect.readOnlyShareReviewTitle', fallback: 'Share read-only database access?' }, mountedReview: 'exact_input',
        body: { key: 'plugins.database.connect.readOnlyShareReviewBody', fallback: 'Workbench shares a login that the database limits to reading. It can also read tables your login creates later. Your own login stays private.' },
        inputFields: [{ path: 'audience.teamGrants.[]', title: { key: 'bundledPlugins.shared.team', fallback: 'Team' } }],
    },
} as const;

export function isPresentReadOnlySetup({ agentCaller, authority }: Pick<AccountDataContext, 'agentCaller' | 'authority'>) {
    return agentCaller === false && authority === 'present_user';
}

export function refuseNonPersonReadOnlySetup(): never {
    throw new PluginError({ code: 'database_read_role_person_required', effectAttempted: false,
        message: 'Create the read-only database login in the App.' });
}

/** Resolve only the inputs the owner may take to the Machine that holds this connection. */
export async function ownedPreparedReadOnlyConnection({ target, savedSecretRef, retire }: ReturnType<typeof DatabaseConnectionProvisionReadOnlyInputV1Schema.parse>,
    context: AccountDataContext) {
    const { chosenMachine, requesterAccount } = context;
    if (!chosenMachine || requesterAccount?.accountId !== target.ownerAccountId) {
        throw new PluginError({ code: 'database_target_unavailable', effectAttempted: false });
    }
    const owned = await ownedConnection(target, context);
    const placement = connectionPlacement(owned.row.value, context);
    if (!placement || placement.machineId !== chosenMachine.machineId || placement.installationId !== chosenMachine.installationId
        || owned.row.value.savedSecretRef === savedSecretRef
        || (retire ? owned.row.value.teamReadSecretRef !== savedSecretRef : owned.row.value.teamReadSecretRef !== undefined)) {
        throw new PluginError({ code: 'database_target_unavailable', effectAttempted: false });
    }
    return owned;
}
