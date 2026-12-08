import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useHomeSetupDismissals } from '@/components/hub/layout/useHomeSetupDismissals';
import type { SetupBlockItem } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { SetupBlockTile } from '@/components/ui/setupBlocks/SetupBlockTile';
import { t } from '@/text';

import { ConnectedServiceMark, formatAgentNames } from '../ConnectedServiceMark';
import { useConnectedServicesIndex } from '../model/useConnectedServicesIndex';
import type { ConnectedServicesIndexConnectable } from '../model/buildConnectedServicesIndexModel';
import type { ConnectedServiceSetupPanelProps } from '../setup/ConnectedServiceSetupPanel';
import { presentConnectSheet } from '../setup/ConnectedServiceSetupModal';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    HOME_CONNECT_INVITATION_STEP_ID,
    homeConnectServiceStepId,
    selectHomeConnectInvitations,
    type HomeConnectInvitations,
} from './selectHomeConnectInvitations';

/**
 * Home's Get set up block for connected services (lab `csvc` H2): "Connect Claude or ChatGPT", their
 * marks, the promise, Connect — which opens the one Connect sheet (the catalog when several services are offered,
 * the one service's sign-in otherwise; coherence-map-r2-1203: one presentation everywhere). What is
 * offered is `selectHomeConnectInvitations` over the index this launch already holds (a hub never asks
 * a machine); its ✕ keeps the invitation's own dismissal ids on the Account's Home layout. Null when
 * there is nothing to offer.
 */
export function useConnectServicesSetupItem(input: Readonly<{ layout: 'card' | 'row' }>): SetupBlockItem | null {
    const { indexModel } = useConnectedServicesIndex({ agents: 'cached' });
    const { hidden, dismiss } = useHomeSetupDismissals();
    const hasAccounts = indexModel.sheets.some((sheet) => sheet.accounts.length > 0);
    const offer = selectHomeConnectInvitations({ connectable: indexModel.connectable, hidden, hasAccounts });
    return buildConnectServicesSetupItem({ offer, layout: input.layout, dismiss });
}

/**
 * The block itself, from what is offered (the hook above; the dev frames pass fixtures). `next` names
 * one service and the agents that would use it (lab H2b); `invite` names the first two (H2).
 */
export function buildConnectServicesSetupItem(input: Readonly<{
    offer: HomeConnectInvitations<ConnectedServicesIndexConnectable>;
    layout: 'card' | 'row';
    dismiss: (stepId: string) => void;
    targetSelection?: ConnectedServiceSetupPanelProps['targetSelection'];
}>): SetupBlockItem | null {
    const { offer, layout, dismiss } = input;
    const services = offer.kind === 'none' ? [] : offer.kind === 'next' ? [offer.service] : offer.services;
    if (services.length === 0) return null;
    const [first, second] = services;
    const title = t('homeSetup.connectServicesTitle', { first: first!.label, second: second?.label ?? null });
    const dismissId = offer.kind === 'next' ? homeConnectServiceStepId(first!.serviceKey) : HOME_CONNECT_INVITATION_STEP_ID;
    // Several services open the sheet's catalog; one opens its sign-in.
    const service = services.length > 1 ? undefined : parseQualifiedPluginContributionKey(first!.serviceKey) ?? undefined;
    const connect = () => fireAndForget(presentConnectSheet({
        service,
        intent: 'add',
        ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
    }), { tag: 'HomeConnectServices.connect' });
    return {
        id: HOME_CONNECT_INVITATION_STEP_ID,
        renderTile: () => (
            <SetupBlockTile
                testID="hub-setup.connectServices"
                layout={layout}
                glyph={(
                    <View style={styles.marks}>
                        {services.slice(0, 2).map((service) => (
                            <ConnectedServiceMark key={service.serviceKey} legacyServiceId={service.entry.legacyServiceId} service={service.service} size="inline" />
                        ))}
                    </View>
                )}
                title={title}
                subtitle={offer.kind === 'next' && first!.usedBy.length > 0
                    ? t('connectedServicesSetup.homeNextSubtitle', { agents: formatAgentNames(first!.usedBy) })
                    : t('homeSetup.connectServicesSubtitle')}
                action={{
                    label: t('connectedServicesSettings.connect'),
                    testID: 'hub-setup.connectServices.action',
                    onPress: connect,
                }}
                dismiss={{
                    label: t('homeSetup.dismiss', { title }),
                    tooltip: t('homeSetup.dismissTooltip'),
                    onPress: () => dismiss(dismissId),
                }}
            />
        ),
    };
}

const styles = StyleSheet.create(() => ({
    marks: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
}));
