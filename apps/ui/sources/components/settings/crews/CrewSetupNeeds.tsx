import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { botTemplateNeedLine, SETUP_NEED_KINDS } from '@/components/sessions/bots/templates/BotTemplatePreview';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import type { ConnectedAccountSetupCompletion } from '@/components/settings/connectedServices/account/useConnectedAccountSetupCompletion';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { ServiceAccountSettled } from '@/components/settings/connectedServices/setup/ServiceAccountSettled';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useScopedConnectedAccounts } from '@/hooks/server/connectedServices/useScopedConnectedAccounts';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import type { ActionOperationAddress } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { useActionOperation, type AcceptedActionOperationRead } from '@/sync/domains/actionOperations/useActionOperations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { CrewNeedReadinessByKind } from './crewRecipientSetup';

export type CrewSoftwareInstall = Readonly<{
    address: ActionOperationAddress;
    machineId: string;
    lifetime: AcceptedActionOperationRead['lifetime'];
}>;

export function CrewSoftwareInstallRow({ receipt, renderRow }: Readonly<{
    receipt: CrewSoftwareInstall;
    renderRow: (installing: boolean) => React.ReactNode;
}>) {
    const operation = useActionOperation(receipt.address, {
        machineId: receipt.machineId, actionId: 'machines.setup.apply', lifetime: receipt.lifetime,
    });
    const state = operation?.snapshot.state;
    return renderRow(state !== 'failed' && state !== 'cancelled');
}

/**
 * What a Crew works best with. It never blocks saving or starting. Whether an account is connected is read from the
 * reader's own Home and nothing here is remembered, so what is left to do is always what is really missing.
 */
export function CrewSetupNeeds({ needs, scope, title, description, connect = false, agentIds, missing, onLater, testID }: Readonly<{
    needs: SetupNeedsV1;
    scope: ServerAccountScope | null;
    /** Left out where the place around it already names this section. */
    title?: string;
    description?: string;
    /** Offers Connect on an account that is not connected yet. */
    connect?: boolean;
    /** The Agents of the Crew's rows. A start uses the account an Agent defaults to, so a new one is offered to them. */
    agentIds?: readonly (string | null)[];
    /** A saved Crew: only what this reader really misses, each with its own way to set it up. */
    missing?: Readonly<{
        readiness: CrewNeedReadinessByKind;
        installing: ReadonlyMap<string, CrewSoftwareInstall>;
        softwareUnavailable?: string;
        retryAccounts: () => void;
        onSetUp: (kind: 'software' | 'mcpServers', key: string) => void;
    }>;
    /** Puts the section away for now; what is missing shows again once the Crew is saved. */
    onLater?: () => void;
    testID: string;
}>) {
    const accounts = useScopedConnectedAccounts(scope, !missing && needs.connectedAccounts.length > 0);
    const [settled, setSettled] = React.useState<Readonly<{ key: string; completion: ConnectedAccountSetupCompletion }> | null>(null);
    const rows = SETUP_NEED_KINDS.flatMap(({ kind, icon }) => needs[kind].map(need => {
        const service = 'serviceId' in need
            ? parseQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceKey(need.serviceId)) : null;
        const connected = missing ? settled?.key === `${kind}.${need.key}` : service && accounts.status === 'ready' ? accounts.accounts.some(({ ref, status }) =>
            status === 'connected' && ref.service.pluginId === service.pluginId && ref.service.localId === service.localId) : null;
        return { key: `${kind}.${need.key}`, kind, icon, need, service, connected };
    })).filter(({ key, kind, need }) => {
        // What was just connected stays until the person has answered what it is for.
        if (settled?.key === key) return true;
        const readiness = missing?.readiness[kind][need.key];
        // A computer only reports software Happier installed there; Set up checks the rest.
        return !missing || readiness === 'missing' || (kind === 'software' && readiness === 'unknown');
    });
    if (rows.length === 0) return null;
    return <ItemGroup title={title} header={title ? undefined : 'none'} description={description} action={onLater
        ? <SectionActionButton testID={`${testID}.later`} title={t('crews.setUpLater')} onPress={onLater} /> : undefined}>
        {rows.map(({ key, kind, icon, need, service, connected }) => {
            const offer = connect && connected === false;
            const receipt = kind === 'software' ? missing?.installing.get(need.key) : undefined;
            const unavailable = kind === 'software' ? missing?.softwareUnavailable : undefined;
            const subtitle = [botTemplateNeedLine(need), unavailable].filter(Boolean).join('\n');
            const renderRow = (installing: boolean) => <Item key={key} testID={`${testID}.${key}`} mode="info" showChevron={false}
                title={need.name} subtitle={subtitle} subtitleLines={0}
                icon={'serviceId' in need ? <ConnectedServiceMark legacyServiceId={need.serviceId} service={service} size="card" />
                    : <Icon name={icon} />}
                detail={installing ? t('machineAgents.installing') : connected === null || offer ? undefined : t(connected ? 'crews.connected' : 'crews.notConnected')}
                rightElement={offer && service ? <RoundButton testID={`${testID}.${key}.connect`} size="small" display="secondary"
                    title={t('botTemplateRecipient.connect')} onPress={() => {
                        void presentConnectSheet({ scope, service, intent: 'link' }).then(result => {
                            if (result.kind === 'dismissed') return;
                            setSettled({ key, completion: result });
                            (missing?.retryAccounts ?? accounts.retry)();
                        });
                    }} /> : missing && kind !== 'connectedAccounts' && !installing && !unavailable ? <RoundButton testID={`${testID}.${key}.setUp`}
                        size="small" display="secondary" title={t('machineAgents.setUp')}
                        accessibilityLabel={`${t('machineAgents.setUp')}: ${need.name}`} onPress={() => missing.onSetUp(kind, need.key)} /> : undefined} />;
            if (receipt) return <CrewSoftwareInstallRow key={key} receipt={receipt} renderRow={renderRow} />;
            const row = renderRow(false);
            return settled?.key === key ? <React.Fragment key={key}>{row}<ServiceAccountSettled account={settled.completion.account}
                completion={settled.completion} agentIds={agentIds} onDismiss={() => setSettled(null)} /></React.Fragment> : row;
        })}
    </ItemGroup>;
}
