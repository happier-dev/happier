import type { CurrentUiContextSnapshotV1 } from '@happier-dev/protocol/plugins/ui';

/** What a person calls the screen a snapshot describes: the open record's name, else the page's title. */
export function readCurrentUiContextLabel(snapshot: CurrentUiContextSnapshotV1): string | null {
    return snapshot.entity?.label ?? snapshot.navigation.title ?? null;
}
