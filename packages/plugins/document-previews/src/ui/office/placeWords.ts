import type { OfficePlace } from '../../office/address.js';
import type { OfficeParagraphName } from '../../office/viewer/adapter.js';
import type { useDocumentPreviewCopy } from '../copy.js';

export type OfficeCopy = ReturnType<typeof useDocumentPreviewCopy>;

/** "The second paragraph", as long as a person still counts; after that nobody does. */
export function paragraphWords(copy: OfficeCopy, { nth, of, heading }: OfficeParagraphName): string | undefined {
    if (of === 1) return heading ? copy('officePage.paragraphUnder', { heading }) : copy('officePage.paragraph');
    const number = copy('officePage.ordinals').split('|')[nth - 1];
    if (!number) return undefined;
    return heading ? copy('officePage.paragraphNthUnder', { nth: number, heading }) : copy('officePage.paragraphNth', { nth: number });
}

/** A place as a person says it: "Prices, B4 to B9", "Slide 2", "The second paragraph" or its first words. */
export function officePlaceWords(copy: OfficeCopy, place: OfficePlace, kind?: string, paragraph?: OfficeParagraphName): string {
    if (place.format === 'xlsx') {
        const [from = place.range, to] = place.range.split(':');
        return to && to !== from
            ? copy('officePage.cells', { sheet: place.sheet, from, to })
            : copy('officePage.cell', { sheet: place.sheet, cell: from });
    }
    if (place.format === 'docx') return (paragraph && paragraphWords(copy, paragraph)) ?? copy('officePage.quote', { text: place.text });
    const slide = copy('slide', { number: place.slide + 1 });
    if (kind === 'logo') return copy('officePage.theLogo', { slide });
    if (kind === 'picture') return copy('officePage.thePicture', { slide });
    return place.text ? copy('officePage.onSlide', { slide, text: place.text }) : slide;
}
