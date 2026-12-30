import * as React from 'react';
import { SvgXml } from 'react-native-svg';

import { FontFamilies } from '@/constants/Typography';
import { t } from '@/text';

import { SITE_DRAWINGS, SITE_PHONE_DRAWINGS, type SiteDrawing } from './siteDrawings';

export type MiniPageArt = SiteDrawing;
/** The pages that are drawn for a phone as well. */
export type MiniPhonePageArt = keyof typeof SITE_PHONE_DRAWINGS;
export const MINI_PAGE_RATIO = 236 / 320;
const MINI_PHONE_PAGE_RATIO = 300 / 160;

const HEADLINES: Record<SiteDrawing, () => string> = {
    form: () => t('pageChanges.siteSignUp'),
    address: () => t('pageChanges.siteNews'),
    letter: () => t('pageChanges.siteLetter'),
    shelf: () => t('pageChanges.siteNewPieces'),
    basket: () => t('pageChanges.siteBasket'),
    oldCheckout: () => t('pageChanges.siteCheckout'),
    newCheckout: () => t('pageChanges.siteAlmostYours'),
};

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

type MiniPageProps = Readonly<{ width: number }> & (Readonly<{ art: MiniPageArt; phone?: false }> | Readonly<{ art: MiniPhonePageArt; phone: boolean }>);

/** A page of the invented shop, drawn. Its headline is in the App's language. */
export const MiniPage = React.memo(function MiniPage(props: MiniPageProps) {
    const { art, width } = props;
    const drawing = props.phone ? SITE_PHONE_DRAWINGS[props.art] : SITE_DRAWINGS[art];
    const phone = props.phone === true;
    const headline = HEADLINES[art]();
    const xml = React.useMemo(() => {
        const [first = '', second = ''] = headline.split('\n').map(escapeXml);
        return `<svg viewBox="${phone ? '0 0 160 300' : '0 0 320 236'}" font-family="${FontFamilies.default.regular}">${drawing
            .replaceAll('{strong}', FontFamilies.default.semiBold).replace('{first}', first).replace('{second}', second)}</svg>`;
    }, [drawing, headline, phone]);
    return <SvgXml xml={xml} width={width} height={width * (phone ? MINI_PHONE_PAGE_RATIO : MINI_PAGE_RATIO)} />;
});
