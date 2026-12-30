import * as React from 'react';
import { PixelRatio } from 'react-native';
import { Canvas, Image, useImage, type SkImage } from '@shopify/react-native-skia';
import type { AtmospherePixels } from '@happier-dev/brand/atmosphere';
import type { BackdropCanvasProps } from './backdropCanvas.types';
import { backdropRenderRequest, backdropRequestKey } from './backdropRenderRequest';
import { acquireNativeBackdrop, NATIVE_TONE_SIDE, readNativePicturePixels, renderNativeWallpaperHaze, type NativeBackdropRender } from './renderBackdrop.native';
import { useCanvasRenderState } from './useCanvasRenderState';
import type { WallpaperHaze as WallpaperHazeComposition } from './wallpaperHazeModel';

/** Two blurred picture copies masked at the content column, prepared once off the UI thread. */
export const WallpaperHaze = React.memo(function WallpaperHaze(props: Readonly<{ source: BackdropCanvasProps['source']; size: BackdropCanvasProps['size']; job: Omit<BackdropCanvasProps, 'source' | 'size'>; focus: { x: number; y: number }; haze: WallpaperHazeComposition; onRendered?: (pixels: AtmospherePixels | undefined) => void }>) {
    const state = useCanvasRenderState({ size: props.size });
    const resizing = state.geometry.size.width !== props.size.width || state.geometry.size.height !== props.size.height;
    const quarter = { width: Math.max(2, Math.round(state.geometry.size.width / 4)), height: Math.max(2, Math.round(state.geometry.size.height / 4)) };
    const request = backdropRenderRequest({ source: props.source, size: quarter, ...props.job }, 1);
    const key = backdropRequestKey(request);
    const [renderedSource, setRenderedSource] = React.useState<{ uri: string; render: NativeBackdropRender; picture: BackdropCanvasProps['source'] } | null>(null);
    const [owned] = React.useState(() => new Set<NativeBackdropRender>());
    React.useLayoutEffect(() => {
        for (const render of owned) if (render !== renderedSource?.render) { render.release(); owned.delete(render); }
    }, [owned, renderedSource]);
    React.useEffect(() => () => { for (const render of owned) render.release(); owned.clear(); }, [owned]);
    const source = useImage(renderedSource?.uri ?? null);
    const [painted, setPainted] = React.useState<{ image: SkImage; source: SkImage } | null>(null);
    const retire = React.useCallback(() => {
        setPainted(null);
        setRenderedSource(null);
    }, []);
    const dpr = PixelRatio.get();
    const latest = React.useRef(request); latest.current = request;
    React.useEffect(() => {
        if (!state.visible || resizing) return;
        let live = true;
        const request = latest.current;
        const render = acquireNativeBackdrop(request);
        void render.promise.then(uri => {
            if (!live) return;
            owned.add(render);
            setRenderedSource({ uri, render, picture: request.source });
        }, () => { render.release(); if (live) retire(); });
        return () => { live = false; if (!owned.has(render)) render.release(); };
    }, [key, owned, props.source, state.visible, resizing, retire]);
    const { width, height } = state.geometry.size;
    const { x, y } = props.focus;
    // The composition is derived each render; its content, not its identity, decides a redraw.
    const composition = React.useRef(props.haze); composition.current = props.haze;
    const compositionKey = React.useMemo(() => JSON.stringify(props.haze), [props.haze]);
    const canvasStyle = React.useMemo(
        () => ({ position: 'absolute' as const, left: 0, top: 0, width, height }),
        [height, width],
    );
    const rendered = React.useRef(props.onRendered); rendered.current = props.onRendered;
    // Head lines stand on this render: the atmosphere measures its tone as the web does from its canvas.
    const toneSource = painted?.source;
    React.useEffect(() => {
        if (!toneSource) {
            rendered.current?.(undefined);
            return;
        }
        if (!rendered.current) return;
        let live = true;
        void readNativePicturePixels(toneSource, NATIVE_TONE_SIDE).then(pixels => { if (live) rendered.current?.(pixels); }, () => {});
        return () => { live = false; };
    }, [toneSource]);
    React.useEffect(() => {
        if (renderedSource?.picture !== props.source || !source || !state.visible || resizing) return;
        let live = true;
        void renderNativeWallpaperHaze(source, { width, height, x, y, dpr, ...composition.current }).then(image => {
            if (live) setPainted({ image, source }); else image.dispose();
        }, () => { if (live) retire(); });
        return () => { live = false; };
    }, [renderedSource, props.source, source, width, height, x, y, dpr, compositionKey, state.visible, resizing, retire]);
    React.useEffect(() => () => painted?.image.dispose(), [painted]);
    return <Canvas pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={canvasStyle}>
        {painted ? <Image image={painted.image} x={0} y={0} width={width} height={height} fit="fill" /> : null}
    </Canvas>;
});
