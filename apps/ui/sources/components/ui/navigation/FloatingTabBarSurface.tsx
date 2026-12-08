import * as React from 'react';
import {
    FloatingTabBarSurface as SharedFloatingTabBarSurface,
    type FloatingTabBarSurfaceProps as SharedFloatingTabBarSurfaceProps,
    type FloatingTabBarSurfaceHost,
} from '@happier-dev/plugin-ui';

import { GlassPanel } from '@/components/ui/glass/GlassPanel';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { layout } from '@/components/ui/layout/layout';
import { ContentMorphBackdrop } from '@/components/ui/motion/ContentMorphBackdrop';

export {
    resolveFloatingTabBarHeight,
    resolveFloatingTabBarSlotCount,
    resolveFloatingTabBarAccessorySlotWidth,
} from '@happier-dev/plugin-ui';
export type FloatingTabBarSurfaceProps = Omit<SharedFloatingTabBarSurfaceProps, 'host'>;

function PictureBackdrop(props: Readonly<{ children: React.ReactNode }>) {
    return <GlassLivePictureBackdropContext.Provider value>{props.children}</GlassLivePictureBackdropContext.Provider>;
}

// Runtime leaves only: both app navigation and the remote viewer use the public shared layout.
const HOST: FloatingTabBarSurfaceHost = {
    get maxWidth() { return layout.maxWidth; },
    Panel: GlassPanel,
    MorphBackdrop: ContentMorphBackdrop,
    PictureBackdrop,
};

export const FloatingTabBarSurface = React.memo(function FloatingTabBarSurface(props: FloatingTabBarSurfaceProps) {
    return <SharedFloatingTabBarSurface {...props} host={HOST} />;
});
