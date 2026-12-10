import * as React from 'react';
import { Platform } from 'react-native';
import { usePluginUiSurfaceBridge } from '@happier-dev/plugin-ui/advanced';

import { requireReactDOM } from '@/utils/web/reactDomCjs';
import { areReactNodesStructurallyEqual } from '@/utils/react/areReactNodesStructurallyEqual';
import { HOVER_CARD_Z_INDEX, POPOVER_Z_INDEX } from '@/components/ui/overlays/overlayLayers';

export const POPOVER_PORTAL_Z_INDEX = POPOVER_Z_INDEX;
export const HOVER_CARD_PORTAL_Z_INDEX = HOVER_CARD_Z_INDEX;

type OverlayPortalDispatch = Readonly<{
    setPortalNode: (id: string, node: React.ReactNode, options?: Readonly<{ skipEqualityCheck?: boolean }>) => void;
    removePortalNode: (id: string) => void;
}>;

export function useNativeOverlayPortalNode(params: Readonly<{
    overlayPortal: OverlayPortalDispatch | null;
    portalId: string;
    enabled: boolean;
    content: React.ReactNode | null;
}>) {
    const { overlayPortal, portalId, enabled, content } = params;
    const bridgeSurface = usePluginUiSurfaceBridge();
    const lastContentRef = React.useRef<React.ReactNode | null>(null);
    const lastBridgeRef = React.useRef(bridgeSurface);

    React.useLayoutEffect(() => {
        if (!overlayPortal) return;
        return () => {
            lastContentRef.current = null;
            overlayPortal.removePortalNode(portalId);
        };
    }, [overlayPortal, portalId]);

    React.useLayoutEffect(() => {
        if (!overlayPortal) return;

        if (!enabled || !content) {
            if (lastContentRef.current !== null) {
                lastContentRef.current = null;
                overlayPortal.removePortalNode(portalId);
            }
            return;
        }

        if (lastBridgeRef.current === bridgeSurface && areReactNodesStructurallyEqual(lastContentRef.current, content)) {
            return;
        }

        lastBridgeRef.current = bridgeSurface;
        lastContentRef.current = content;
        overlayPortal.setPortalNode(portalId, bridgeSurface(content), { skipEqualityCheck: true });
    }, [bridgeSurface, content, enabled, overlayPortal, portalId]);
}

export function tryRenderWebPortal(params: Readonly<{
    shouldPortalWeb: boolean;
    portalTargetOnWeb: 'body' | 'boundary' | 'modal';
    modalPortalTarget: Element | DocumentFragment | null;
    getBoundaryDomElement: () => Element | DocumentFragment | null;
    content: React.ReactNode;
}>): React.ReactNode | null {
    if (!params.shouldPortalWeb) return null;
    if (Platform.OS !== 'web') return null;

    try {
        const ReactDOM = requireReactDOM();
        const boundaryEl = params.getBoundaryDomElement();
        const targetRequested =
            params.portalTargetOnWeb === 'modal'
                ? params.modalPortalTarget
                : params.portalTargetOnWeb === 'boundary'
                    ? boundaryEl
                    : (typeof document !== 'undefined' ? document.body : null);

        const target =
            targetRequested
            ?? (params.portalTargetOnWeb === 'body' && typeof document !== 'undefined'
                ? document.body
                : null);
        if (target && ReactDOM?.createPortal) {
            return ReactDOM.createPortal(params.content, target);
        }
    } catch {
        // fall back to inline render
    }

    return null;
}
