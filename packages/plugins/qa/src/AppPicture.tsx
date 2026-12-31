import { createContext, useContext, useEffect, type ReactElement } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { HappierText, usePluginTheme, useSurfaceContext } from '@happier-dev/plugin-ui';
import { CollectionRowVisibility } from '@happier-dev/plugin-ui/advanced';

import type { AppFeature } from './appMap.js';
import { capitalised } from './appMapWords.js';

/** The pictures as addresses, by the feature's name. `null`: it can't be opened. Missing: it is still being read. */
export type AppPictures = ReadonlyMap<string, string | null>;

/** Told which pictures come into view and leave it, by the feature's name. */
export const PictureInView = createContext<(name: string, inView: boolean) => void>(() => {});

function InView({ name }: Readonly<{ name: string }>): null {
    const tell = useContext(PictureInView);
    useEffect(() => {
        tell(name, true);
        return () => tell(name, false);
    }, [name, tell]);
    return null;
}

/** Lab `qmap`: `.qm-p`, `.qm-g.many .qm-p`, `.qm-hp`. */
const RADIUS = { tile: 12, small: 9, hero: 14 } as const;
/** The lab's 16:10 at every size. */
const ASPECT = 1.6;

/** One ink at a low strength, so it holds in both themes and in the person's own colours. */
export function InkWash({ opacity, radius = 0 }: Readonly<{ opacity: number; radius?: number }>): ReactElement {
    const { colors } = usePluginTheme();
    return <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.text, opacity, borderRadius: radius, pointerEvents: 'none' }]} />;
}

function Edge({ reach, width, color, opacity, radius }: Readonly<{ reach: number; width: number; color: string; opacity: number; radius: number }>): ReactElement {
    return <View style={{ position: 'absolute', top: -reach, right: -reach, bottom: -reach, left: -reach, borderWidth: width,
        borderColor: color, borderRadius: radius + reach, opacity, pointerEvents: 'none' }} />;
}

/**
 * A feature as its real screen. Without a picture it speaks for itself: what one sees when it works. Its name stands
 * beside it, so a screen reader hears that and not the picture.
 */
export function AppPicture({ feature, pictures, size, phone, hovered, focused, pressed }: Readonly<{
    feature: AppFeature; pictures: AppPictures; size: keyof typeof RADIUS; phone: boolean; hovered?: boolean; focused?: boolean; pressed?: boolean;
}>): ReactElement {
    const { colors } = usePluginTheme();
    const { locale } = useSurfaceContext();
    const { page } = feature;
    const picture = page.picture === undefined ? null : pictures.get(page.name);
    const uri = picture ?? undefined;
    const reading = picture === undefined;
    const words = page.worksWhen;
    const radius = RADIUS[size];
    return (
        <View style={{ aspectRatio: ASPECT, width: '100%', ...(pressed ? { transform: [{ scale: .985 }] } : {}) }} aria-hidden>
            <View style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]} testID={uri === undefined ? undefined : `qa.map.picture.${page.name}`}>
                {uri !== undefined ? <Image source={{ uri }} resizeMode="cover" style={{ width: '100%', height: '100%' }} /> : <>
                    <InkWash opacity={.035} />
                    {reading || words === undefined ? null : <View style={{ flex: 1, justifyContent: 'flex-end', padding: '8%' }}>
                        <HappierText variant={size === 'small' ? 'meta' : phone ? 'lead' : 'title'} emphasis="medium" tone="neutral" numberOfLines={size === 'small' ? 4 : 5}>
                            {capitalised(words, locale)}
                        </HappierText>
                    </View>}
                </>}
            </View>
            {page.picture === undefined ? null : <CollectionRowVisibility><InView name={page.name} /></CollectionRowVisibility>}
            <Edge reach={0} width={1} color={colors.text} opacity={.1} radius={radius} />
            {hovered && !focused ? <Edge reach={3} width={3} color={colors.text} opacity={.09} radius={radius} /> : null}
            {focused ? <Edge reach={5} width={2} color={colors.focus} opacity={1} radius={radius} /> : null}
        </View>
    );
}
