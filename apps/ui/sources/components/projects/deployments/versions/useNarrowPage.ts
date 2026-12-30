import { isHappierPageRowNarrow, useHappierCollectionDetailWidth } from '@happier-dev/plugin-ui/presentation';

import { useDeviceType } from '@/utils/platform/responsive';

/** A phone, or this page opened in a pane that is no wider than one, such as beside the Inbox. */
export function useNarrowPage(): boolean {
    const narrowPane = isHappierPageRowNarrow(useHappierCollectionDetailWidth());
    return useDeviceType() === 'phone' || narrowPane;
}
