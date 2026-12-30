import * as React from 'react';
import { SvgXml } from 'react-native-svg';

import { FontFamilies } from '@/constants/Typography';
import { t } from '@/text';

import { SITE_DRAWINGS, type SiteDrawing } from './siteDrawings';

export type MiniPageArt = SiteDrawing;
export const MINI_PAGE_RATIO = 236 / 320;

const HEADLINES: Record<SiteDrawing, () => string> = {
    address: () => t('pageChanges.siteNews'),
    letter: () => t('pageChanges.siteLetter'),
    shelf: () => t('pageChanges.siteNewPieces'),
    basket: () => t('pageChanges.siteBasket'),
    oldCheckout: () => t('pageChanges.siteCheckout'),
    newCheckout: () => t('pageChanges.siteAlmostYours'),
};

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** A page of the invented shop, drawn. Its headline is in the App's language. */
export const MiniPage = React.memo(function MiniPage({ art, width }: Readonly<{ art: MiniPageArt; width: number }>) {
    const headline = HEADLINES[art]();
    const xml = React.useMemo(() => {
        const [first = '', second = ''] = headline.split('\n').map(escapeXml);
        return `<svg viewBox="0 0 320 236" font-family="${FontFamilies.default.regular}">${SITE_DRAWINGS[art]
            .replaceAll('{strong}', FontFamilies.default.semiBold).replace('{first}', first).replace('{second}', second)}</svg>`;
    }, [art, headline]);
    return <SvgXml xml={xml} width={width} height={width * MINI_PAGE_RATIO} />;
});
