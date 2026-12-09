import * as React from 'react';
import type { EntityDragItemV1 } from '@happier-dev/protocol/plugins/ui';

/**
 * A destination row's own identity, read by a nested drag source (a plugin entry inside its page row) so the
 * runtime can offer that page to targets the entry itself does not reach. A stable getter: rows never re-render
 * their children when the row's item changes.
 */
export const EntityDragEnclosingItemContext = React.createContext<(() => EntityDragItemV1 | null) | null>(null);
