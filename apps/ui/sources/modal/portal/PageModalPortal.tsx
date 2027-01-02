import * as React from 'react';
import { Platform } from 'react-native';

import { useLayerOverlayPortal, useOverlayPortal } from '@/components/ui/popover/OverlayPortal';
import { useNativeOverlayPortalNode } from '@/components/ui/popover/portal';
import { useRetainedPluginSurfaceFocusNode } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

/**
 * A modal that a page draws itself. On native a modal fills its nearest box, so inside a page it would be only as
 * tall as that page's content: it is drawn on the screen's own layer instead, and still hides with its page.
 * On the web the modal finds its layer by itself.
 */
export function PageModalPortal(props: Readonly<{ children: React.ReactNode }>): React.ReactNode {
    const layerPortal = useLayerOverlayPortal();
    const nearestPortal = useOverlayPortal();
    const overlayPortal = layerPortal ?? nearestPortal;
    const portalId = React.useId();
    const native = Platform.OS !== 'web';
    const content = useRetainedPluginSurfaceFocusNode(props.children);
    useNativeOverlayPortalNode({ overlayPortal, portalId, enabled: native, content });
    return native && overlayPortal ? null : props.children;
}
