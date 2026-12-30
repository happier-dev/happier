import type { OfficePlace } from '../../office/address.js';
import type { useDocumentPreviewCopy } from '../copy.js';

export type OfficeCopy = ReturnType<typeof useDocumentPreviewCopy>;

/** A place as a person says it: "Prices, B4 to B9", "Slide 2", the first words of a paragraph. */
export function officePlaceWords(copy: OfficeCopy, place: OfficePlace, kind?: string): string {
    if (place.format === 'xlsx') {
        const [from = place.range, to] = place.range.split(':');
        return to && to !== from
            ? copy('officePage.cells', { sheet: place.sheet, from, to })
            : copy('officePage.cell', { sheet: place.sheet, cell: from });
    }
    if (place.format === 'docx') return copy('officePage.quote', { text: place.text });
    const slide = copy('slide', { number: place.slide + 1 });
    if (kind === 'picture') return copy('officePage.thePicture', { slide });
    return place.text ? copy('officePage.onSlide', { slide, text: place.text }) : slide;
}
