import * as React from 'react';

import { ItemGroupDefaultSurfaceProvider } from './ItemGroup';
import { ListPresentationProvider } from './listPresentation';
import { PageRowDensityProvider } from './useResolvedItemDensity';

/**
 * A side pane's inspector anatomy (Session Info, lab csinfo I2; the Happier sidebar anatomy of lab
 * session-orchestration-1126): page sections laid flat on the pane (title, description above, open rows with no
 * hairlines and no card, each row's mark and controls level with its title), small type and inspector-height rows. Session Info and the
 * sections it shares with the Work tab (Triggers) take it from here, so the two sidebars cannot drift apart
 * (owner 2026-11-11 desktop #16).
 */
export function SidePaneInspectorSections(
  props: Readonly<{
    /** `contained`: the place around it (a picker's details) already stands on the text edge. */
    insets?: 'contained';
    children?: React.ReactNode;
  }>,
) {
  return (
    <ListPresentationProvider value="page" pageInsets={props.insets}>
      <PageRowDensityProvider value="inspector">
        <ItemGroupDefaultSurfaceProvider value="flat">
          {props.children}
        </ItemGroupDefaultSurfaceProvider>
      </PageRowDensityProvider>
    </ListPresentationProvider>
  );
}
