import * as React from 'react';

import { CapabilityRow } from '@/components/capabilities/row/CapabilityRow';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

import { MARK_PX } from '../inventory/ManagedInventoryDirectory';
import { StoreItemMark } from '../catalog/StoreItemMark';
import { storeKindWord } from '../catalog/storeKindCopy';
import type { StoreUpdateRowHost } from './StoreUpdateRow';
import type { StoreCopyUpdate } from './useStoreCopyUpdates';

/** A copied document with a newer version; its listing shows that version and updates the copy. */
export function StoreCopyUpdateRow({ copy, go }: Readonly<{ copy: StoreCopyUpdate; go: StoreUpdateRowHost['go'] }>) {
    const { artifactId, kind, title, source, latest } = copy;
    const testID = `store.updates.copy.${artifactId}`;
    const open = () => go(buildStoreListingRoute({ type: 'registryItem', kind, sourceId: source.sourceId, itemId: source.itemId, version: latest },
        null, undefined, null, null, artifactId));
    return <CapabilityRow testID={testID} title={title} description={`${storeKindWord(kind)} · ${source.version} → ${latest}`}
        mark={<StoreItemMark facts={{ kind, title, listing: true }} size={MARK_PX} />}
        divider={false} stackActionWhenNarrow onPress={open}
        action={<RoundButton testID={`${testID}.review`} size="small" display="secondary" title={t('capabilities.store.updates.review')} onPress={open} />} />;
}
