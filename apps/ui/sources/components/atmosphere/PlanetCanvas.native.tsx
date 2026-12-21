import * as React from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Canvas, ImageFormat, Picture, Skia, createPicture, type SkPicture } from '@shopify/react-native-skia';
import { snapCanvasBox } from '@/components/ui/media/canvasBackingStore';
import { createPlanetCanvasDotsCache } from './planetCanvasDots';
import type { PlanetCanvasCapture, PlanetCanvasProps } from './planetCanvas.types';
import { paintNativePlanetDots } from './planetCanvasPaintDots.native';

function rasterizePlanetPicture(picture: SkPicture, pixelWidth: number, pixelHeight: number, dpr: number): string | null {
    const surface = Skia.Surface.Make(pixelWidth, pixelHeight);
    if (!surface) return null;
    try {
        const canvas = surface.getCanvas();
        canvas.clear(Skia.Color('transparent'));
        canvas.scale(dpr, dpr);
        canvas.drawPicture(picture);
        surface.flush();
        const image = surface.makeImageSnapshot();
        try {
            const png = image.encodeToBase64(ImageFormat.PNG);
            return png ? `data:image/png;base64,${png}` : null;
        } finally { image.dispose(); }
    } finally { surface.dispose(); }
}

export const PlanetCanvas = React.memo(function PlanetCanvas(props: PlanetCanvasProps) {
    const dpr = PixelRatio.get();
    const box = snapCanvasBox(props.width, props.height, dpr);
    const resolve = React.useMemo(createPlanetCanvasDotsCache, []);
    const dots = props.mark ? resolve(props.mark) : props.dots;
    const scale = props.mark ? props.width / (props.mark.size ?? 24) : 1;
    const ink = props.mark?.ink ?? props.ink;
    const picture = React.useMemo(() => createPicture(canvas => {
        const paint = Skia.Paint();
        try {
            paint.setAntiAlias(true);
            canvas.scale(scale, scale);
            paintNativePlanetDots(canvas, paint, dots, ink);
        } finally {
            paint.dispose();
        }
    }, { width: box.width, height: box.height }), [box.height, box.width, dots, ink, scale]);
    // The native renderer can still draw the previous picture after React hides or replaces this subtree.
    const style = React.useMemo(
        () => [props.style, { width: box.width, height: box.height }],
        [box.height, box.width, props.style],
    );
    if (props.capture) return <CapturePlanetPicture picture={picture} box={box} capture={props.capture}
        style={style} testID={props.testID} />;
    return <Canvas pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID={props.testID} style={style}>
        <Picture picture={picture} />
    </Canvas>;
});

/** ViewShot can omit a GPU-backed Canvas. Composite the same Skia picture as a native image. */
function CapturePlanetPicture({ picture, box, capture, style, testID }: Readonly<{
    picture: SkPicture;
    box: ReturnType<typeof snapCanvasBox>;
    capture: PlanetCanvasCapture;
    style: PlanetCanvasProps['style'];
    testID?: string;
}>) {
    const { pixelWidth, pixelHeight, dpr } = box;
    const snapshot = React.useMemo(() => {
        try { return rasterizePlanetPicture(picture, pixelWidth, pixelHeight, dpr); }
        catch { return null; }
    }, [picture, pixelWidth, pixelHeight, dpr]);
    React.useEffect(() => {
        if (!snapshot) capture.onError();
    }, [capture, snapshot]);
    if (!snapshot) return null;
    return <View style={style} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Image source={snapshot} style={StyleSheet.absoluteFill} contentFit="fill" cachePolicy="none" accessible={false}
            onDisplay={capture.onReady} onError={capture.onError} testID={testID} />
    </View>;
}
