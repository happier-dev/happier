import * as React from 'react';
import { StyleSheet } from 'react-native';
import { fieldDotLayer } from '@happier-dev/brand/glyph-scene';

import { GlyphSurface } from '@/components/atmosphere/glyph/GlyphSurface';

/** How strongly the still field shows behind a sheet's head: a texture, never a picture (lab r3 band). */
const BAND_FIELD_STRENGTH = 0.5;
const BAND_FIELD_SEED = 7;

/**
 * The still brand dot field behind a flow sheet's head. It fades out downwards through the field's own quiet zone
 * (a calm area just under the band), so it needs no platform mask and paints once per size and theme.
 */
export function SheetHeadBandField(props: Readonly<{ width: number; height: number }>) {
    const { width, height } = props;
    const scene = React.useMemo(() => [fieldDotLayer({
        mode: 'still',
        strength: BAND_FIELD_STRENGTH,
        seed: BAND_FIELD_SEED,
        quiet: [{ x: 0, y: height, width, height, level: 0, feather: height }],
    })], [width, height]);
    return <GlyphSurface testID="sheet-head-band-field" width={width} height={height} scene={scene} style={StyleSheet.absoluteFill} />;
}
