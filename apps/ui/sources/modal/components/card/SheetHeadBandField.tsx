import * as React from 'react';
import { StyleSheet } from 'react-native';
import { fieldDotLayer } from '@happier-dev/brand/glyph-scene';

import { GlyphSurface } from '@/components/atmosphere/glyph/GlyphSurface';

/** How strongly the still field shows behind a sheet's head: a texture, never a picture (lab r3 band). */
const BAND_FIELD_STRENGTH = 0.5;
const BAND_FIELD_SEED = 7;

/** How far in from each side the field takes to come up: short, so a sheet's top corners keep their texture. */
const BAND_SIDE_FEATHER_PX = 48;

/**
 * The still brand dot field behind a flow sheet's head. It fades out downwards and in from both sides through the
 * field's own quiet zones (calm areas just outside the band), so the band ends softly at its own edges and reads the
 * same wherever it stands: clipped by a sheet or open in a page column (Add your phone in Settings). It needs no
 * platform mask and paints once per size and theme.
 */
export function SheetHeadBandField(props: Readonly<{ width: number; height: number }>) {
    const { width, height } = props;
    const scene = React.useMemo(() => [fieldDotLayer({
        mode: 'still',
        strength: BAND_FIELD_STRENGTH,
        seed: BAND_FIELD_SEED,
        quiet: [
            { x: 0, y: height, width, height, level: 0, feather: height },
            { x: -width, y: -height, width, height: 3 * height, level: 0, feather: BAND_SIDE_FEATHER_PX },
            { x: width, y: -height, width, height: 3 * height, level: 0, feather: BAND_SIDE_FEATHER_PX },
        ],
    })], [width, height]);
    return <GlyphSurface testID="sheet-head-band-field" width={width} height={height} scene={scene} style={StyleSheet.absoluteFill} />;
}
