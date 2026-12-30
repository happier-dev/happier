import * as React from 'react';

import { CapabilityRow } from '@/components/capabilities/row/CapabilityRow';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

import { MARK_PX } from '../inventory/ManagedInventoryDirectory';
import { StoreItemMark } from '../catalog/StoreItemMark';
import { storeKindWord } from '../catalog/storeKindCopy';
import { storeCopyHref } from '../community/useHeldStoreCopy';
import type { StoreUpdateRowHost } from './StoreUpdateRow';
import type { StoreCopyUpdate } from './useStoreCopyUpdates';

/**
 * A copied document with a newer version; its listing shows that version and updates the copy. One whose source no
 * longer has it has no listing to show, so it opens the copy, which stays as it is.
 */
export function StoreCopyUpdateRow({ copy, go, serverId }: Readonly<{ copy: StoreCopyUpdate; go: StoreUpdateRowHost['go']; serverId: string }>) {
    const { artifactId, kind, title, source, latest } = copy;
    const testID = `store.updates.copy.${artifactId}`;
    const open = () => go(latest === null ? storeCopyHref(kind, artifactId, serverId) : buildStoreListingRoute({ type: 'registryItem', kind, sourceId: source.sourceId, itemId: source.itemId, version: latest },
        null, undefined, null, null, artifactId));
    return <CapabilityRow testID={testID} title={title} description={`${storeKindWord(kind)} · ${source.version}${latest === null ? '' : ` → ${latest}`}`}
        status={latest === null ? { kind: 'removed' } : undefined}
        mark={<StoreItemMark facts={{ kind, title, listing: true }} size={MARK_PX} />}
        divider={false} stackActionWhenNarrow onPress={open}
        action={<RoundButton testID={`${testID}.review`} size="small" display="secondary" title={t(latest === null ? 'common.open' : 'capabilities.store.updates.review')} onPress={open} />} />;
}
