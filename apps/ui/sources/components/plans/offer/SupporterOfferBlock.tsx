import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t, type TranslationKeyNoParams } from '@/text';

import { SupporterPass } from '../pass/SupporterPass';
import { SupporterPassStylePicker } from '../pass/SupporterPassStylePicker';

/** The Supporter pack's Wave 1 deliverables, in the pack's own words (owner, 2026-11-26). */
export const SUPPORTER_PACK_PERKS: ReadonlyArray<Readonly<{
    id: 'number' | 'pass' | 'listed' | 'credits';
    icon: IconName;
    short: TranslationKeyNoParams;
    title: TranslationKeyNoParams;
}>> = [
    { id: 'number', icon: 'seal-check', short: 'planSurface.perkNumberShort', title: 'planSurface.perkNumber' },
    { id: 'pass', icon: 'user-circle', short: 'planSurface.perkPassShort', title: 'planSurface.perkPass' },
    { id: 'listed', icon: 'link', short: 'planSurface.perkListedShort', title: 'planSurface.perkListed' },
    { id: 'credits', icon: 'list', short: 'planSurface.perkCreditsShort', title: 'planSurface.perkCredits' },
];

export type SupporterOfferBlockProps = Readonly<{
    compact: boolean;
    /** The Supporter number joining now would give (`nextSupporterNumber`); null previews a blank one. */
    previewNumber?: number | null;
    /** Primary on a page whose only offer this is (Support Happier); secondary beside plans. */
    primary: boolean;
    /** "From $3, monthly or once", formatted from the server's minimum; null where that price is not shown (native). */
    fromLabel: string | null;
    /** Null where the pack cannot be bought on this platform yet. */
    onSupport: (() => void) | null;
    /** False when the person's own pass on the page carries the one style picker (a contributor's). */
    stylePicker?: boolean;
}>;

export type PerkGridItem = Readonly<{ id: string; icon: IconName; short: TranslationKeyNoParams }>;

/**
 * A pass's perks in their short words: two columns, or one per line when `stacked`. The Supporter
 * pack's four by default; the Contributor block passes its own.
 */
export function SupporterPackPerkGrid(props: Readonly<{ stacked: boolean; perks?: ReadonlyArray<PerkGridItem> }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.perks}>
            {(props.perks ?? SUPPORTER_PACK_PERKS).map((perk) => (
                <View key={perk.id} style={[styles.perk, props.stacked ? styles.perkStacked : null]}>
                    <Icon name={perk.icon} size={16} color={theme.colors.text.secondary} />
                    <Text style={styles.perkText}>{t(perk.short)}</Text>
                </View>
            ))}
        </View>
    );
}

export const SupporterOfferBlock = React.memo(function SupporterOfferBlock(props: SupporterOfferBlockProps) {
    const { theme } = useUnistyles();
    const passWidth = props.compact ? 220 : 230;
    return (
        <View style={[styles.block, props.compact ? styles.blockCompact : null]} testID="supporter-offer-block">
            <View style={[styles.passColumn, props.compact ? styles.passCompact : null]}>
                {/* The caption sits tight under the card, so the pass reads as a preview, not as theirs. */}
                <View style={styles.previewPass}>
                    <SupporterPass editionLabel={t('planSurface.passSupporterEdition')} identity={null} previewNumber={props.previewNumber} width={passWidth} />
                    <Text style={[styles.previewCaption, { maxWidth: passWidth }]} testID="supporter-pass-preview-caption">{t('planSurface.passPreviewCaption')}</Text>
                </View>
                {props.compact && props.stylePicker !== false ? <SupporterPassStylePicker /> : null}
            </View>
            <View style={styles.content}>
                <Text style={styles.headline}>{t('planSurface.packHeadline')}</Text>
                <Text style={styles.body}>{t('planSurface.packBody')}</Text>
                <SupporterPackPerkGrid stacked={props.compact} />
                {/* Beside the pass, the switcher follows the perks; on a phone it sits under the pass. */}
                {props.compact || props.stylePicker === false ? null : <View style={styles.pickerGap}><SupporterPassStylePicker align="start" /></View>}
                <View style={[styles.ctaRow, styles.ctaGap, props.compact ? styles.ctaRowCompact : null]}>
                    {props.onSupport ? (
                        <RoundButton
                            testID="supporter-offer-cta"
                            size="normal"
                            display={props.primary ? 'default' : 'secondary'}
                            leading={<Icon name="heart" size={16} color={props.primary ? theme.colors.surface.base : theme.colors.text.primary} />}
                            title={t('planSurface.supportCta')}
                            onPress={props.onSupport}
                        />
                    ) : null}
                    {props.onSupport ? (
                        props.fromLabel ? <Text style={styles.from}>{props.fromLabel}</Text> : null
                    ) : <Text style={styles.from}>{t('planSurface.storePurchaseUnavailable')}</Text>}
                </View>
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    block: {
        flexDirection: 'row',
        gap: 36,
        padding: 28,
    },
    blockCompact: {
        flexDirection: 'column',
        gap: 24,
        padding: 20,
    },
    passColumn: {
        alignItems: 'center',
        gap: 14,
    },
    passCompact: {
        alignSelf: 'center',
    },
    previewPass: {
        alignItems: 'center',
        gap: theme.space.s8,
    },
    previewCaption: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    content: {
        flex: 1,
        gap: 12,
    },
    headline: {
        ...Typography.variant('title', 'semiBold'),
        color: theme.colors.text.primary,
    },
    body: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
    },
    perks: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        rowGap: 12,
        marginTop: 4,
    },
    perk: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        width: '50%',
        paddingRight: 12,
    },
    perkStacked: {
        width: '100%',
        paddingRight: 0,
    },
    perkText: {
        ...Typography.variant('reading', 'semiBold'),
        color: theme.colors.text.primary,
    },
    // With the content's 12 pt gap: 28 pt sets the style choice apart from the pack's perks, and
    // 24 pt gives the call to action its own beat.
    pickerGap: {
        marginTop: 16,
    },
    ctaGap: {
        marginTop: 12,
    },
    ctaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 16,
        flexWrap: 'wrap',
    },
    ctaRowCompact: {
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 10,
    },
    from: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
    },
}));
