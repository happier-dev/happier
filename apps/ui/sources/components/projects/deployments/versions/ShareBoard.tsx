import * as React from 'react';
import { Platform, Pressable, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { LinearGradient } from 'expo-linear-gradient';

import { webSliderInput } from '@/components/ui/forms/webSliderInput';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { VersionBadge } from './VersionBadge';
import { VersionPicture } from './VersionPicture';
import { useTakenVersionPicture } from './useDeploymentVersionPicture';
import { hasPicturePlace, type VersionPictureBinding } from './versionPictureBinding';
import { versionLetter } from './versionWords';

/** The handle takes hold a little beyond the gap it stands in. */
const HANDLE_PX = 16;
const GAP_PX = 12;
const GAP_PHONE_PX = 10;
const BOARD_HEIGHT_PX = 118;
const BOARD_HEIGHT_PHONE_PX = 132;
const DRAG_STEP = 5;
/** Keeps the share readable on any page. */
const SHADE = ['rgba(20, 14, 8, 0)', 'rgba(20, 14, 8, 0.72)'] as const;
const FILL = { flex: 1 } as const;
/** Badge and share beside each other; below it they stand under each other, in every part alike. */
const CAPTION_ROW_PX = 104;
/** What badge and share take at the lower edge, with a gap above them: beside each other, and under each other. */
const CAPTION_FOOT_PX = 34;
const CAPTION_FOOT_NARROW_PX = 58;

/** Moves one border: what one side gains the other loses, so the total stays 100. */
export function moveShareBorder(shares: readonly number[], border: number, left: number): readonly number[] {
    const pair = shares[border]! + shares[border + 1]!;
    const next = Math.max(1, Math.min(pair - 1, Math.round(left)));
    return shares.map((share, index) => index === border ? next : index === border + 1 ? pair - next : share);
}

/** Sets one share; the others keep their proportions in what is left. */
export function setShare(shares: readonly number[], at: number, value: number): readonly number[] {
    const next = Math.max(1, Math.min(100 - (shares.length - 1), Math.round(value)));
    const rest = 100 - shares[at]!;
    let left = 100 - next;
    let largest = at === 0 ? 1 : 0;
    const result = shares.map((share, index) => {
        if (index === at) return next;
        const part = Math.max(1, Math.floor((100 - next) * share / rest));
        left -= part;
        if (share > shares[largest]!) largest = index;
        return part;
    });
    if (result.length > 1) result[largest]! += left;
    return result;
}

export function evenShares(count: number): readonly number[] {
    const each = Math.floor(100 / count);
    return Array.from({ length: count }, (_, index) => each + (index < 100 - each * count ? 1 : 0));
}

/** Most people keep the original; each new version gets a tenth. */
export function fewShares(originals: readonly boolean[]): readonly number[] {
    const each = Math.min(10, Math.floor(50 / (originals.length - 1)));
    return originals.map((original) => original ? 100 - each * (originals.length - 1) : each);
}

function shortName(choice: DeploymentVersionChoiceView, index: number): string {
    return choice.original ? t('visitorVersions.today') : versionLetter(index);
}

/** The number itself: pressed twice it can be typed. */
const SharePercent = React.memo(function SharePercent({ testID, share, label, disabled, onPicture, onChange }: Readonly<{ onPicture: boolean; testID: string; share: number; label: string; disabled?: boolean; onChange: (value: number) => void }>) {
    const [draft, setDraft] = React.useState<string | null>(null);
    const pressedAt = React.useRef(0);
    const leave = (keep: boolean) => {
        const value = draft === null ? Number.NaN : Number(draft.replace(',', '.'));
        setDraft(null);
        if (keep && Number.isFinite(value)) onChange(value);
    };
    if (draft !== null) {
        return <TextInput testID={`${testID}.field`} autoFocus selectTextOnFocus value={draft} inputMode="decimal" accessibilityLabel={label} style={styles.typed}
            onChangeText={setDraft} onBlur={() => leave(true)} onSubmitEditing={() => leave(true)}
            onKeyPress={(event) => { if (event.nativeEvent.key === 'Escape') { event.stopPropagation(); leave(false); } }} />;
    }
    return (
        <Pressable testID={testID} disabled={disabled} accessibilityRole="button" accessibilityLabel={`${label}: ${share}%`} onPress={() => {
            const now = Date.now();
            if (now - pressedAt.current < 400) setDraft(String(share));
            pressedAt.current = now;
        }}>
            <Text variant="heading" emphasis="semiBold" style={[styles.percent, onPicture ? styles.percentOnPicture : null]}>{formatWithCachedNumberFormatter(share / 100, undefined, { style: 'percent' })}</Text>
        </Pressable>
    );
});

/** One version's part of the board. Badge and share turn light once a picture lies under them. */
function BoardVersion({ choice, index, share, heightPx, narrow, disabled, onChange }: Readonly<{ choice: DeploymentVersionChoiceView & VersionPictureBinding; index: number; share: number; heightPx: number; narrow: boolean; disabled?: boolean; onChange: (share: number) => void }>) {
    const { picture } = useTakenVersionPicture(choice);
    const pictured = choice.picture !== null || picture !== null;
    return (
        <View testID={`visitor-start.share.${choice.id}`} style={[styles.part, { flexGrow: share }]}>
            <View style={[styles.clip, { height: heightPx }]}><View style={[styles.fit, hasPicturePlace(choice) ? styles.wide : null]}><VersionPicture version={choice} heightPx={heightPx} footPx={narrow ? CAPTION_FOOT_NARROW_PX : CAPTION_FOOT_PX} /></View>
                {/* The gradient is no component of ours: it takes only a plain style. */}
                {pictured ? <View pointerEvents="none" style={styles.shade}><LinearGradient colors={SHADE} style={FILL} /></View> : null}
                <View pointerEvents="none" style={styles.edge} />
            </View>
            <View style={[styles.caption, narrow ? styles.captionNarrow : null]}>
                <VersionBadge original={choice.original} index={index} onPicture={pictured} />
                <SharePercent onPicture={pictured} testID={`visitor-start.percent.${choice.id}`} share={share} label={shortName(choice, index)} disabled={disabled} onChange={onChange} />
            </View>
        </View>
    );
}

/** The versions side by side, each as wide as its part of the visitors. The borders between them move. */
export const ShareBoard = React.memo(function ShareBoard({ choices, shares, onChange, disabled, indexOf }: Readonly<{
    choices: readonly DeploymentVersionChoiceView[];
    shares: readonly number[];
    onChange: (shares: readonly number[]) => void;
    disabled?: boolean;
    /** The place of a version among all of them, so it keeps its letter when another one is taken out. */
    indexOf?: (choice: DeploymentVersionChoiceView) => number;
}>) {
    const letterAt = (choice: DeploymentVersionChoiceView, index: number) => indexOf?.(choice) ?? index;
    const [width, setWidth] = React.useState(0);
    const phone = useDeviceType() === 'phone';
    const gapPx = phone ? GAP_PHONE_PX : GAP_PX, heightPx = phone ? BOARD_HEIGHT_PHONE_PX : BOARD_HEIGHT_PX;
    const usable = Math.max(1, width - gapPx * (choices.length - 1));
    const sharesRef = React.useRef(shares);
    sharesRef.current = shares;
    const drag = React.useRef<{ x: number; left: number } | null>(null);
    return (
        <View style={styles.board} onLayout={(event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width))}>
            {choices.map((choice, index) => {
                const share = shares[index]!;
                const next = choices[index + 1];
                const commit = (left: number) => onChange(moveShareBorder(sharesRef.current, index, left));
                return (
                    <React.Fragment key={choice.id}>
                        <BoardVersion choice={choice} index={letterAt(choice, index)} share={share} heightPx={heightPx} narrow={usable * Math.min(...shares) / 100 < CAPTION_ROW_PX} disabled={disabled}
                            onChange={(value) => onChange(setShare(sharesRef.current, index, value))} />
                        {next ? (
                            <View testID={`visitor-start.border.${index}`} accessible accessibilityRole="adjustable"
                                accessibilityLabel={t('visitorVersions.sharesLabel', { left: shortName(choice, letterAt(choice, index)), right: shortName(next, letterAt(next, index + 1)) })}
                                accessibilityValue={{ min: 1, max: share + shares[index + 1]! - 1, now: share }}
                                accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                                onAccessibilityAction={(event) => commit(sharesRef.current[index]! + (event.nativeEvent.actionName === 'increment' ? 1 : -1))}
                                {...(Platform.OS === 'web' ? {
                                    ...webSliderInput({ min: 1, max: share + shares[index + 1]! - 1, step: 1, disabled, getValue: () => sharesRef.current[index]!, onChange: commit }),
                                    'aria-valuenow': share,
                                } : {})}
                                onStartShouldSetResponder={() => !disabled} onMoveShouldSetResponder={() => !disabled} onResponderTerminationRequest={() => false}
                                onResponderGrant={(event: GestureResponderEvent) => { drag.current = { x: event.nativeEvent.pageX, left: sharesRef.current[index]! }; }}
                                onResponderMove={(event: GestureResponderEvent) => {
                                    if (!drag.current) return;
                                    const left = drag.current.left + (event.nativeEvent.pageX - drag.current.x) / usable * 100;
                                    commit(Math.round(left / DRAG_STEP) * DRAG_STEP);
                                }}
                                onResponderRelease={() => { drag.current = null; }}
                                style={[styles.handle, { height: heightPx, marginHorizontal: (gapPx - HANDLE_PX) / 2 }]}>
                                <View pointerEvents="none" style={styles.grip} />
                            </View>
                        ) : null}
                    </React.Fragment>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    board: { flexDirection: 'row', alignItems: 'stretch' },
    part: { flexBasis: 0, minWidth: 0 },
    clip: { width: '100%', borderRadius: theme.borderRadius.lg, overflow: 'hidden', alignItems: 'flex-start', backgroundColor: theme.colors.edge.cardFill },
    edge: { ...StyleSheet.absoluteFill, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default },
    fit: { width: '100%' },
    /** A picture keeps its size and is cut; words fit their part. */
    wide: { minWidth: 172 },
    shade: { position: 'absolute', left: 0, right: 0, top: '30%', bottom: 0 },
    caption: { position: 'absolute', left: theme.space.s8, right: 0, bottom: theme.space.s6, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    percentOnPicture: { color: '#FFFFFF' },
    captionNarrow: { left: theme.space.s6, flexDirection: 'column', alignItems: 'flex-start', gap: theme.space.s4 },
    typed: { ...Typography.variant('heading', 'semiBold'), width: 56, height: 30, paddingVertical: 0, paddingHorizontal: theme.space.s6, borderRadius: theme.borderRadius.sm, borderWidth: 1, borderColor: theme.colors.border.strong, backgroundColor: theme.colors.surface.base, color: theme.colors.text.primary },
    percent: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    handle: { width: HANDLE_PX, zIndex: 1, alignItems: 'center', justifyContent: 'center', ...Platform.select({ web: { cursor: 'ew-resize', touchAction: 'none' } as object, default: {} }) },
    grip: { width: 4, height: 48, borderRadius: 2, backgroundColor: theme.colors.text.secondary },
}));
