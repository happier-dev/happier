import type { TeamIdentityOidcConnectionSettingsV1 } from '@happier-dev/protocol/teams';

import { MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/identity/providersActionIdsV1';
import type { ManagedIdentityProviderV1, ManagedOidcProviderConfigV1 } from '@happier-dev/protocol/identity/providers';

import type { ManagedOidcCreate } from '@/components/settings/home/identity/managedIdentityProviderClient';
import type { createIdentityAdministrationClient } from './identityAdministrationClient';
import { splitAllowEntries } from '@/components/settings/home/identity/managedOidcProviderDraft';

export type OidcConnectionSettingsDraft = Readonly<{
    allowedUsers: string;
    allowedEmailDomains: string;
    groupsAny: string;
    groupsAll: string;
}>;

export function parseIdentityList(value: string): string[] {
    return [...new Set(value.split(/[\n,]/u).map((item) => item.trim()).filter(Boolean))];
}

export function connectionSettingsFromDraft(draft: OidcConnectionSettingsDraft): TeamIdentityOidcConnectionSettingsV1 {
    return {
        v: 1,
        kind: 'oidc',
        allowedUsers: parseIdentityList(draft.allowedUsers),
        allowedEmailDomains: parseIdentityList(draft.allowedEmailDomains),
        groupsAny: [...new Set(splitAllowEntries(draft.groupsAny))],
        groupsAll: [...new Set(splitAllowEntries(draft.groupsAll))],
    };
}

export function oidcAllowFromConnectionSettings(settings: TeamIdentityOidcConnectionSettingsV1): ManagedOidcProviderConfigV1['allow'] {
    return {
        usersAllowlist: settings.allowedUsers,
        emailDomains: settings.allowedEmailDomains,
        groupsAny: settings.groupsAny,
        groupsAll: settings.groupsAll,
    };
}

const EMPTY_OIDC_CONNECTION_SETTINGS: TeamIdentityOidcConnectionSettingsV1 = {
    v: 1, kind: 'oidc', allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [],
};

export const TEAM_OIDC_CONNECTION_CREATE = 'teams.identity.connections.create';

export function teamOidcSetupSubmit(
    identityClient: ReturnType<typeof createIdentityAdministrationClient>,
    teamId: string,
    draft: OidcConnectionSettingsDraft,
) {
    const settings = connectionSettingsFromDraft(draft);
    const createProvider: ManagedOidcCreate = (providerClient, input, options) =>
        providerClient.execute(MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1, {
            ...input,
            config: { ...input.config, allow: oidcAllowFromConnectionSettings(settings) },
        }, { ...options, localCreateAllow: input.config.allow });
    const connectProvider = (
        provider: ManagedIdentityProviderV1,
        options?: Parameters<typeof identityClient.execute<typeof TEAM_OIDC_CONNECTION_CREATE>>[2],
    ) => identityClient.execute(TEAM_OIDC_CONNECTION_CREATE, {
        v: 1,
        teamId,
        providerInstanceId: provider.id,
        externalReference: { v: 1, kind: 'oidc' },
        settings: provider.kind === 'oidc' && provider.brokerCredential ? EMPTY_OIDC_CONNECTION_SETTINGS : settings,
    }, options);
    return { createProvider, connectProvider };
}
