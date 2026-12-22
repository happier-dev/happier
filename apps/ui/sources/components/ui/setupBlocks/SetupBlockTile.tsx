import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { IconsBesideLabel } from '@/components/ui/icons/IconsBesideLabel';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { SetupBlockPaper, type SetupBlockDismiss } from './SetupBlockPaper';

/**
 * Web: a title word longer than its tile ("Wiederherstellungsschlüssel") breaks at a syllable with a hyphen, in the
 * language the document names (`commitPreferredLanguage`), instead of mid-letter. Tiles keep their width.
 */
const TITLE_HYPHENATION: Readonly<{ hyphens: 'auto' }> | null = Platform.OS === 'web' ? Object.freeze({ hyphens: 'auto' as const }) : null;

export type SetupBlockAction = Readonly<{ label: string; testID: string; onPress: () => void }>;

/**
 * The standard set-up block body on its paper: a glyph (an icon, or a mark such as a service's brand),
 * the title, one sentence, and its button — at the foot of a desktop `card`, beneath the text of a phone
 * `row`, at the end of the line of a `wide` row (a list of blocks beside other sections' rows). Only the buttons and the ✕ act, so no control is nested in another. A block whose body is
 * different (several actions, a footer line) puts its own body on `SetupBlockPaper` instead.
 */
type SetupBlockTileProps = Readonly<{
    testID: string;
    layout: 'card' | 'row' | 'wide';
    icon?: IconName;
    /** A mark in place of the icon (brand marks, a monogram). */
    glyph?: React.ReactNode;
    title: string;
    subtitle: string;
    action: SetupBlockAction;
    /** Another way to finish the same step, beside the main button ("Paste link"). */
    alternative?: SetupBlockAction;
    disabled?: boolean;
    dismiss?: SetupBlockDismiss;
    /** A step already under way: how much of it is done (0–1), drawn as a meter under the title. */
    progress?: Readonly<{ fraction: number; accessibilityLabel: string }>;
}>;

function areActionsEqual(left: SetupBlockAction | undefined, right: SetupBlockAction | undefined): boolean {
    return left === right || (left !== undefined && right !== undefined
        && left.label === right.label && left.testID === right.testID && left.onPress === right.onPress);
}

/**
 * A host rebuilds `action`/`dismiss` objects whenever any of its hooks settles. What the tile draws and
 * which handlers it calls are the facts; a fresh object holding the same facts is not a change.
 */
const same = <T,>(left: T, right: T) => left === right;
// Exhaustive by type: a new tile prop fails to compile until it says how it is compared.
const TILE_PROP_EQUALITY: { [K in keyof SetupBlockTileProps]-?: (left: SetupBlockTileProps[K], right: SetupBlockTileProps[K]) => boolean } = {
    testID: same, layout: same, icon: same, glyph: same, title: same, subtitle: same, disabled: same,
    action: areActionsEqual, alternative: areActionsEqual,
    dismiss: (left, right) => left === right || (left !== undefined && right !== undefined
        && left.label === right.label && left.tooltip === right.tooltip && left.onPress === right.onPress),
    progress: (left, right) => left === right || (left !== undefined && right !== undefined
        && left.fraction === right.fraction && left.accessibilityLabel === right.accessibilityLabel),
};

function areSetupBlockTilePropsEqual(left: SetupBlockTileProps, right: SetupBlockTileProps): boolean {
    return (Object.keys(TILE_PROP_EQUALITY) as (keyof SetupBlockTileProps)[])
        .every(key => (TILE_PROP_EQUALITY[key] as (a: unknown, b: unknown) => boolean)(left[key], right[key]));
}

export const SetupBlockTile = React.memo(function SetupBlockTile(props: SetupBlockTileProps) {
    const { theme } = useUnistyles();
    const card = props.layout === 'card';
    const buttons = (
        <View style={styles.buttons}>
            <RoundButton
                testID={props.action.testID}
                size="small"
                display="secondary"
                title={props.action.label}
                disabled={props.disabled}
                onPress={props.action.onPress}
            />
            {props.alternative ? (
                <RoundButton
                    testID={props.alternative.testID}
                    size="small"
                    display="secondary"
                    title={props.alternative.label}
                    disabled={props.disabled}
                    onPress={props.alternative.onPress}
                />
            ) : null}
        </View>
    );
    return (
        <SetupBlockPaper testID={props.testID} layout={props.layout} dismiss={props.dismiss}>
            <View style={card ? styles.glyphCard : styles.glyphRow}>
                {props.glyph ?? (props.icon ? <IconsBesideLabel><Icon name={props.icon} size={20} color={theme.colors.text.secondary} /></IconsBesideLabel> : null)}
            </View>
            <View style={card ? styles.textCard : styles.textRow}>
                <Text style={[styles.title, card ? styles.titleCard : null]}>{props.title}</Text>
                {props.progress ? (
                    <MeterBar
                        style={styles.progress}
                        tone="neutral"
                        fillFraction={props.progress.fraction}
                        progressAccessibilityLabel={props.progress.accessibilityLabel}
                    />
                ) : null}
                <Text style={[styles.subtitle, card ? styles.subtitleCard : null]}>{props.subtitle}</Text>
                {props.layout === 'row' ? <View style={styles.rowActions}>{buttons}</View> : null}
            </View>
            {card ? <View style={styles.footer}>{buttons}</View> : null}
            {props.layout === 'wide' ? buttons : null}
        </SetupBlockPaper>
    );
}, areSetupBlockTilePropsEqual);

const styles = StyleSheet.create((theme) => ({
    glyphCard: {
        // The glyph grows with the title's text scale, so the band holds it rather than clipping it.
        minHeight: 22,
        flexDirection: 'row',
        alignItems: 'center',
    },
    glyphRow: {
        minWidth: 22,
        alignItems: 'center',
    },
    textCard: {
        // The title clears the ✕ in the corner.
        paddingRight: 22,
    },
    textRow: {
        flex: 1,
        minWidth: 0,
    },
    rowActions: {
        marginTop: theme.space.s8,
    },
    title: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('rowTitle'),
        ...TITLE_HYPHENATION,
        color: theme.colors.text.primary,
    },
    // A tile's title is a step under a row's: the body step, semibold, at the lab's normal tracking
    // (home-widgets-1212 `.setup b`), so the tiles sit lighter than the widgets above them.
    titleCard: {
        ...Typography.variant('body', 'semiBold'),
        letterSpacing: 0,
    },
    subtitle: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        marginTop: theme.space.s2,
        color: theme.colors.text.secondary,
    },
    subtitleCard: {
        // Two lines reserved, so blocks with a one-line sentence keep their buttons level.
        minHeight: 36,
    },
    progress: {
        marginTop: theme.space.s6,
        marginBottom: theme.space.s4,
    },
    footer: {
        marginTop: 'auto',
    },
    buttons: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
}));
