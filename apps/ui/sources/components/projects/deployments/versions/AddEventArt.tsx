import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path, SvgXml } from 'react-native-svg';
import { StyleSheet } from 'react-native-unistyles';

import { PAGE_PART_INK } from '@/components/browser/pageEditor/pagePartInk';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { FontFamilies, Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

const PAPER = '#fbf6ee', INK = '#3a2a1e', WARE = '#fffdf8', GREEN = '#7f9a82', LINE = '#cfc4b4', YELLOW = '#e8cf8f';
/** The width the drawing was made for; everything on the page follows it. */
const DRAWN_PX = 512;
const PRICE = '€52.90';

/** The invented shop's page, near enough to press: its link is chosen and counted once. */
export const PointAtItArt = React.memo(function PointAtItArt() {
    const phone = useDeviceType() === 'phone';
    const [width, setWidth] = React.useState(0);
    const k = width / DRAWN_PX;
    const link = { ...Typography.default('semiBold'), fontSize: 15 * k, lineHeight: 22 * k, letterSpacing: -0.3 * k, color: INK, textDecorationLine: 'underline' as const };
    return (
        <View style={[styles.page, { height: phone ? 170 : 196 }]} onLayout={(event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width))}
            aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
            {width === 0 ? null : <>
                <View style={[styles.product, { width: 67 * k, height: phone ? 148 : '100%', borderBottomRightRadius: phone ? 7 : 0 }]}>
                    <View style={[styles.pot, { left: -34 * k, top: 38 * k, width: 40 * k, height: 50 * k, borderRadius: 25 * k }]} />
                </View>
                <Text disableUiFontScaling style={[styles.price, { left: 112 * k, top: 10 * k, fontSize: 24 * k, lineHeight: 31 * k }]}>€48</Text>
                <View style={[styles.button, { left: 112 * k, top: 59 * k, height: 48 * k, paddingHorizontal: 25 * k, borderRadius: 9 * k }]}>
                    <Text disableUiFontScaling numberOfLines={1} style={[styles.buttonWords, { fontSize: 15 * k, lineHeight: 22 * k }]}>{t('pageChanges.sceneButton')}</Text>
                </View>
                <View style={[styles.part, { left: 102 * k, top: 113 * k, height: 42 * k, paddingHorizontal: 8 * k }]}>
                    <Text disableUiFontScaling numberOfLines={1} style={link}>{t('visitorVersions.drawnAsk')}</Text>
                    <View style={styles.tag}>
                        <Icon name="check" size={11} color={PAGE_PART_INK.words} />
                        <Text disableUiFontScaling numberOfLines={1} style={styles.tagWords}>{t('visitorVersions.countedOne')}</Text>
                    </View>
                    <View style={[styles.pointer, { right: 14 * k, top: 15 * k }]}>
                        <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M5 3l14 8-6.5 1.5L9 19Z" fill="#26201b" stroke="#FFFFFF" strokeWidth={1.6} strokeLinejoin="round" /></Svg>
                    </View>
                </View>
                <Text disableUiFontScaling numberOfLines={1} style={[link, styles.below, { left: 112 * k, top: 159 * k }]}>{t('visitorVersions.drawnSending')}</Text>
            </>}
        </View>
    );
});

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const words = (x: number, y: number, size: number, text: string, colour = INK) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-family="${FontFamilies.default.semiBold}" fill="${colour}" text-anchor="middle">${escapeXml(text)}</text>`;

/** The button somebody presses, and the receipt that comes when the money is there. */
export const PayArt = React.memo(function PayArt({ paid }: Readonly<{ paid: boolean }>) {
    const drawing = paid
        ? `<rect x="42" y="12" width="76" height="96" rx="5" fill="#fff" stroke="${LINE}"/>${words(80, 34, 10.5, 'Little Kiln')}${words(80, 58, 15, PRICE)}<circle cx="80" cy="78" r="10" fill="${GREEN}"/><path d="m75 78 3.6 3.6L85.5 74.5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`
        : `${words(80, 32, 12.5, t('visitorVersions.drawnTotal', { amount: PRICE }))}<rect x="24" y="48" width="112" height="30" rx="6" fill="${INK}"/>${words(80, 67.5, 12.5, t('visitorVersions.drawnPay'), '#fff')}`;
    return (
        <View style={styles.near} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <SvgXml width="100%" height="100%" xml={`<svg viewBox="0 0 160 102"><rect width="160" height="102" fill="${PAPER}"/>${drawing}</svg>`} />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: { overflow: 'hidden', backgroundColor: PAPER, borderBottomWidth: 1, borderBottomColor: theme.colors.border.divider },
    product: { position: 'absolute', left: 0, top: 0, overflow: 'hidden', backgroundColor: YELLOW },
    pot: { position: 'absolute', backgroundColor: WARE },
    price: { ...Typography.default('semiBold'), position: 'absolute', letterSpacing: -0.6, color: INK },
    button: { position: 'absolute', justifyContent: 'center', backgroundColor: INK },
    buttonWords: { ...Typography.default('semiBold'), color: '#fff' },
    part: { position: 'absolute', justifyContent: 'center', borderWidth: 2, borderRadius: 3, borderColor: PAGE_PART_INK.frame },
    tag: { position: 'absolute', left: '100%', marginLeft: 8, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, height: 18, paddingHorizontal: 6, borderRadius: 5, backgroundColor: PAGE_PART_INK.frame },
    tagWords: { ...Typography.default('medium'), fontSize: 11, lineHeight: 16, color: PAGE_PART_INK.words },
    pointer: { position: 'absolute' },
    below: { position: 'absolute' },
    near: { width: '100%', aspectRatio: 160 / 102, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.border.default },
}));
