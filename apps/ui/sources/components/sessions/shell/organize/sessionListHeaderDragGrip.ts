import * as React from 'react';

/**
 * The Organize grip of the heading being drawn, handed down by the drag frame that owns its gesture. The
 * heading ends its own label line with it, so the grip centres on the title and shares the rows' end
 * column, whatever else the heading draws below (an empty folder's hint) or above it.
 */
export const SessionListHeaderDragGripContext = React.createContext<React.ReactNode>(null);

export function useSessionListHeaderDragGrip(): React.ReactNode {
    return React.useContext(SessionListHeaderDragGripContext);
}
