import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';

import { type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { CollectionAddMenu } from '@/components/ui/lists/collection/CollectionAddMenu';
import { t } from '@/text';

import { ConnectedServiceMark } from '../ConnectedServiceMark';
import type { ConnectedServicesIndexSheet } from '../model/buildConnectedServicesIndexModel';
import { buildConnectedServicesPoolChoices } from './connectedServicesAddChoices';
import { AddChoiceCount } from './ConnectedServicesAddMenu';
export { selectNewPoolServices } from '../setup/buildConnectedServiceSetupCatalog';

/**
 * "New pool" (the rail's Pools "+", the index's Pools action): the collection's add menu filtered to the services
 * that can hold a pool. Pools belong to one service, so with several services the trigger opens the menu of them;
 * with one it starts that service's pool draft at once.
 */
const MULTI_PROVIDER_ID = 'multi-provider';

export const NewPoolMenu = React.memo(function NewPoolMenu(props: Readonly<{
    services: readonly ConnectedServicesIndexSheet[];
    onCreate: (sheet: ConnectedServicesIndexSheet) => void;
    /** A pool that switches providers when a whole one is out: the menu's last entry. */
    onCreateMultiProvider?: () => void;
    renderTrigger: (onPress: () => void) => React.ReactElement;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const { services, onCreate, onCreateMultiProvider } = props;
    const items = React.useMemo((): ReadonlyArray<DropdownMenuItem> => [...buildConnectedServicesPoolChoices(services).map((choice, index): DropdownMenuItem => ({
        id: services[index]!.serviceKey,
        title: t('connectedServicesCollection.newPoolDraft', { service: choice.title }),
        subtitle: choice.purpose ?? undefined,
        icon: <ConnectedServiceMark legacyServiceId={services[index]!.legacyServiceId} service={services[index]!.service} size="inline" />,
        rightElement: choice.addedCount ? <AddChoiceCount count={choice.addedCount} /> : undefined,
    })), ...(onCreateMultiProvider ? [{
        id: MULTI_PROVIDER_ID,
        title: t('multiProviderPools.create'),
        subtitle: t('multiProviderPools.description'),
        icon: <Icon name="stack" size={16} color={theme.colors.text.secondary} />,
    }] : [])], [onCreateMultiProvider, services, theme.colors.text.secondary]);
    if (items.length === 0) return null;
    if (items.length === 1) return props.renderTrigger(() => onCreateMultiProvider && services.length === 0 ? onCreateMultiProvider() : onCreate(services[0]!));
    return (
        <CollectionAddMenu
            testID={props.testID ?? 'connected-services-new-pool-menu'}
            items={items}
            label={t('connectedServicesCollection.newPool')}
            onSelect={(serviceKey) => {
                if (serviceKey === MULTI_PROVIDER_ID) { onCreateMultiProvider?.(); return; }
                const sheet = services.find((candidate) => candidate.serviceKey === serviceKey);
                if (sheet) onCreate(sheet);
            }}
            showCategoryTitles={false}
            renderTrigger={props.renderTrigger}
        />
    );
});
