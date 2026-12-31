import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';

import type { AppFeaturePictureChoice } from './appMapDraft';
import { AppMapPicture } from './AppMapPicture';
import { AppMapPlace } from './AppMapPlace';
import type { AppMapWriter } from './appMapWriter';

/** A picture to choose: a moment of the recording, or the one the project already has (`choice: undefined`). */
export type AppMapPictureOption = Readonly<{ key: string; choice: AppFeaturePictureChoice | undefined; source: FilePreviewSource }>;

export type AppMapPictureSheetProps = Readonly<{
    title: string;
    words?: string;
    options: readonly AppMapPictureOption[];
    /** What stands there now: the key of an option, or null for no picture. */
    current: string | null;
    writer: Pick<AppMapWriter, 'repository' | 'visibility'> | null;
    onUse: (choice: AppFeaturePictureChoice | null | undefined) => void;
}>;

export const pictureSheetChrome = (title: string, footer?: React.ReactNode): CustomModalChromeCardConfig => ({ kind: 'card', header: 'question', title, subtitle: t('appMap.pictureSubtitle'),
    phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'app-map-picture', ...(footer ? { footer } : {}) });

/** Lab `picDlg`: the exact picture that goes into the project, other moments the recording has, or none. */
export function AppMapPictureSheet(props: AppMapPictureSheetProps & Partial<CustomModalInjectedProps> & Readonly<{ onClose: () => void }>) {
    const { current, onClose, onUse, options, title, words, writer } = props;
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const [key, setKey] = React.useState(current);
    const chosen = options.find(option => option.key === key) ?? null;
    const use = React.useCallback(() => {
        if (key !== current) onUse(chosen ? chosen.choice : null);
        onClose();
    }, [chosen, current, key, onClose, onUse]);
    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'app-map-picture:cancel' }}>
        <RoundButton testID="app-map-picture:use" title={t('appMap.useThis')} onPress={use} />
    </ModalCardFooterActions>, [onClose, use]);
    useModalCardChrome(props.setChrome, React.useMemo(() => pictureSheetChrome(title, footer), [footer, title]));
    const choices = [...options.map(option => option.key), null];
    const nodes = React.useRef<({ focus?: () => void } | null)[]>([]);
    const move = (pressed: string, index: number) => {
        const step = pressed === 'ArrowRight' || pressed === 'ArrowDown' ? 1 : pressed === 'ArrowLeft' || pressed === 'ArrowUp' ? -1 : 0;
        if (step === 0) return false;
        const next = (index + step + choices.length) % choices.length;
        setKey(choices[next]!);
        nodes.current[next]?.focus?.();
        return true;
    };
    const place = chosen ? writer ? <AppMapPlace writer={writer} what="picture" /> : null : <Text variant="body" testID="app-map-picture:none-line" style={styles.quiet}>{t('appMap.noPictureLine')}</Text>;
    return <View testID="app-map-picture:body" style={[styles.body, { paddingHorizontal: gutter }]}>
        <AppMapPicture source={chosen?.source ?? null} words={words} size="tile" testID="app-map-picture:shown" />
        {place}
        <Text variant="label" emphasis="semiBold" style={styles.label}>{t('appMap.anotherMoment')}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('appMap.anotherMoment')} style={styles.moments}>
            {choices.map((choice, index) => {
                const option = options.find(item => item.key === choice);
                const on = key === choice;
                return <View key={choice ?? 'none'} style={styles.moment}><HappierPressable testID={`app-map-picture:choice:${choice ?? 'none'}`} accessibilityRole="radio" checked={on} tabIndex={on ? 0 : -1}
                    controlRef={node => { nodes.current[index] = node; }} onKeyDown={pressed => move(pressed, index)}
                    accessibilityLabel={option ? t('appMap.moment', { number: index + 1, count: options.length }) : t('appMap.noPicture')} onPress={() => setKey(choice)}
                    style={({ focused }: HappierPressableStyleState) => [styles.choice, on ? styles.on : null, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
                    {option ? <AppMapPicture source={option.source} size="window" /> : <View style={styles.none}><Text variant="meta" style={styles.quiet}>{t('appMap.noPicture')}</Text></View>}
                </HappierPressable></View>;
            })}
        </View>
        {props.setChrome ? null : footer}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s12 },
    label: { marginTop: theme.space.s8, color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    moments: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -theme.space.s8, rowGap: theme.space.s16, paddingVertical: theme.space.s4 },
    moment: { width: '25%', paddingHorizontal: theme.space.s8 },
    choice: { borderRadius: 8 },
    on: { boxShadow: `0 0 0 2px ${theme.colors.surface.elevated}, 0 0 0 4px ${theme.colors.text.primary}` },
    none: { width: '100%', aspectRatio: 1.6, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
}));
