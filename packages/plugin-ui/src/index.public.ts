export * from './components/index.js';
export * from './data/index.public.js';
export * from './hostApi/index.js';
export { FloatingFrame, type FloatingFrameProps } from './components/FloatingFrame.js';
export { resolveFloatingWindowRect, type FloatingWindowResizeEdge } from './presentation/layout/floatingFrameGeometry.js';
export { useFloatingWindowPointerGesture } from './presentation/layout/useFloatingWindowPointerGesture.js';
export { FloatingWindowResizeEdges } from './presentation/layout/FloatingWindowResizeEdges.js';
export {
    HAPPIER_BUTTON_METRICS,
    HAPPIER_FIELD_BOX_GEOMETRY,
    HAPPIER_SEGMENTED_GEOMETRY,
    HAPPIER_SLIDER_METRICS,
} from './presentation/controlMetrics.js';
export * from './surfaceEntry.js';
export { THEME_SURFACE_REGISTRY, themeSurfaceDataSet, isThemeSurfaceAddress, getThemeSurfacePaintMap, getThemeSurfaceReference } from '@happier-dev/plugin-sdk/ui';
export type { SurfaceId, SurfacePart, ThemeSurfaceState, SurfaceAddress, ThemeSurfacePaintSource, ThemeSurfacePaintRole, ThemeSurfacePaintDescriptor, ThemeSurfaceReference } from '@happier-dev/plugin-sdk/ui';
export { usePresentationNoticeRetirement } from './components/usePresentationNoticeRetirement.js';
