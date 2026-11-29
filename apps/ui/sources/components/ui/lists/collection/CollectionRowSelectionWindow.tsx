import * as React from 'react';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { CollectionRowSelectionContext } from './CollectionRowSelectionScope';

const noopSubscribe = () => () => {};
/** A window must build the requested row before its focus target can register. */
export function CollectionRowSelectionWindow(props: React.ComponentProps<typeof NearViewportWindow>) {
    const binding = React.useContext(CollectionRowSelectionContext);
    const requested = React.useSyncExternalStore(binding?.store.subscribe ?? noopSubscribe,
        () => binding?.store.getSnapshot().focusedKey === props.id, () => false);
    return <NearViewportWindow {...props} pinned={props.pinned || requested} />;
}
