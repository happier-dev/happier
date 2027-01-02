import * as React from 'react';
import type { ReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';

import { presentReturnedResult } from '@/components/results/returnedResult';
import { openReturnedResult } from '@/components/results/ReturnedResults';
import { useReturnedItemOpener } from '@/components/results/useReturnedItemOpener';
import { NavigationChromeTitle } from '@/components/ui/layout/navigationTitleChrome';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/** The address of an entry that only points to another source: there is no document here, so it says what it is and leads there. */
export function ReturnedItemAddress({ item, serverId, page }: Readonly<{ item: ReturnedItemReferenceV1; serverId: string | null; page: boolean }>): React.ReactElement {
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const { sourceName, onOpen } = useReturnedItemOpener(serverId, [item])(item);
    const said = presentReturnedResult(item, undefined, sourceName);
    return <>
        {page ? <NavigationChromeTitle title={said.title} pageTitle={said.title} /> : null}
        <SurfaceStateCard testID="artifact:returnedItem" kind="empty" iconName={said.icon} title={said.title} reason={refusal ?? said.fact}
            action={said.open === null ? undefined : { label: said.open, testID: 'artifact:returnedItem:open', onPress: async () => {
                setRefusal(null);
                setRefusal(await openReturnedResult(onOpen));
            } }} accessibilitySemantics="status" />
    </>;
}
