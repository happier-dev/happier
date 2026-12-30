import * as React from 'react';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';

import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { CrewRowProblem } from '@/components/settings/crews/CrewRosterRow';
import type { ConnectedAccountSetupCompletion } from '@/components/settings/connectedServices/account/useConnectedAccountSetupCompletion';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { ServiceAccountSettled } from '@/components/settings/connectedServices/setup/ServiceAccountSettled';
import { t } from '@/text';

/** A row whose start was refused because the person has no account of their own for what its Agent signs in with. */
export type CrewRowAccountMissing = Readonly<{ rowId: string; purpose: QualifiedConnectedAccountPurposeV1; onSettled: () => void }>;

/** Says that on the row and connects one there, with the sheet and the closing step a Crew's needs use. */
export function SessionCrewRowAccount({ missing, serverId, testID }: Readonly<{ missing: CrewRowAccountMissing; serverId: string; testID: string }>) {
    const { entries, scope } = useRoleEngineCatalog(serverId);
    const [completion, setCompletion] = React.useState<ConnectedAccountSetupCompletion | null>(null);
    const key = qualifiedPurposeKey(missing.purpose);
    const agent = entries.find(({ agentCatalogEntry: { identity, connectedAccounts } }) => identity
        && connectedAccounts.some(({ purpose }) => qualifiedPurposeKey({ consumer: identity, purpose }) === key))?.agentCatalogEntry;
    const service = agent?.connectedAccounts.find(({ purpose }) => purpose === missing.purpose.purpose)?.service;
    if (completion) return <ServiceAccountSettled account={completion.account} completion={completion} agentIds={agent ? [agent.agentId] : undefined}
        onDismiss={missing.onSettled} />;
    return <CrewRowProblem testID={testID} text={t('crews.ownAccountMissing')} action={service ? {
        label: t('botTemplateRecipient.connect'),
        onPress: () => { void presentConnectSheet({ scope, service, intent: 'link' }).then(result => { if (result.kind !== 'dismissed') setCompletion(result); }); },
    } : undefined} />;
}
