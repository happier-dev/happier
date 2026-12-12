import * as React from 'react';
import { View } from 'react-native';

import { BotFace } from '@/components/sessions/bots/face/BotFace';
import { resolveBotFaceIdentity, type BotFaceStyle } from '@/components/sessions/bots/face/botFaceIdentity';

/** Stable sample Bot seeds, so every style's preview shows the same three Bots. */
const SAMPLE_BOTS = ['happier-sample-a', 'happier-sample-b', 'happier-sample-c'].map((seed) => ({
    seed,
    identity: resolveBotFaceIdentity(seed),
}));

const FACE_PX = 24;
const FACE_GAP_PX = 6;
/** The row of faces' own width: the narrowest tile that shows all three (the tile's 1 px edge on each side included). */
export const BOT_FACE_PREVIEW_TILE_MIN_WIDTH_PX = SAMPLE_BOTS.length * FACE_PX + (SAMPLE_BOTS.length - 1) * FACE_GAP_PX + 2;

/** The real Bot face in `style`, drawn for three sample Bots (still list forms). */
export const BotFaceStylePreview = React.memo(function BotFaceStylePreview(props: Readonly<{
    style: BotFaceStyle;
}>) {
    return (
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: FACE_GAP_PX }}>
            {SAMPLE_BOTS.map((bot) => <BotFace key={bot.seed} identity={bot.identity} style={props.style} size={FACE_PX} mood="quiet" />)}
        </View>
    );
});
