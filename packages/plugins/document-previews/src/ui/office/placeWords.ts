import { resolveHappierDistinguishingFolders } from '@happier-dev/plugin-ui/presentation';
import type { OfficePlace, OfficeSource } from '../../office/address.js';
import type { OfficeAnswerEntry } from '../../office/page/useOfficeAnswer.js';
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

/** A file as a person calls it: without its ending. */
export const officeFileWords = (name: string) => name.replace(/\.(?:xlsx|xlsm|docx|pptx)$/iu, '');

/** The folders that tell a file from another of the same name, or nothing; a kept file stands in none. */
export function officeFileFolders(source: OfficeSource, files: readonly OfficeSource[]): string {
    if (source.kind !== 'workspaceFile') return '';
    // A Windows computer's paths may come with backslashes.
    const slashed = (path: string) => path.replaceAll('\\', '/');
    const folders = resolveHappierDistinguishingFolders(slashed(source.path), files.flatMap(file => file.kind === 'workspaceFile' ? [slashed(file.path)] : []));
    return folders && `${folders}/`;
}

/** Files that could not be read are only counted: the person may not be allowed to see one. */
export const officeUnreadWords = (copy: OfficeCopy, count: number) =>
    count === 1 ? copy('officePage.fileNotReachable') : copy('officePage.filesNotReachable', { count });

/** A heading pressed in a sheet takes all its cells: a person says "column B" or "row 5", not where a sheet ends. */
function wholeWords(copy: OfficeCopy, sheet: string, range: string): string | undefined {
    if (range === 'A1:XFD1048576') return copy('officePage.wholeSheet', { sheet });
    const [, firstColumn, lastColumn] = /^([A-Z]+)1:([A-Z]+)1048576$/.exec(range) ?? [];
    if (firstColumn && lastColumn) return firstColumn === lastColumn
        ? copy('officePage.column', { sheet, column: firstColumn }) : copy('officePage.columns', { sheet, from: firstColumn, to: lastColumn });
    const [, firstRow, lastRow] = /^A(\d+):XFD(\d+)$/.exec(range) ?? [];
    if (firstRow && lastRow) return firstRow === lastRow
        ? copy('officePage.row', { sheet, row: firstRow }) : copy('officePage.rows', { sheet, from: firstRow, to: lastRow });
    return undefined;
}

/** A place as a person says it: "Prices, B4 to B9", "Slide 2", "The second paragraph" or its first words. */
export function officePlaceWords(copy: OfficeCopy, place: OfficePlace, kind?: string, paragraph?: OfficeParagraphName): string {
    if (place.format === 'xlsx') {
        const [from = place.range, to] = place.range.split(':');
        const whole = wholeWords(copy, place.sheet, place.range);
        if (whole) return whole;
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

/** A change of an answer that is said in words alone; a cell has its old and new value to show. */
export function officeChangeWords(copy: OfficeCopy, { place, delta }: OfficeAnswerEntry): string | undefined {
    if (place.format === 'pptx') return delta?.part || !delta ? officePlaceWords(copy, place, delta?.part && 'picture') : copy('officePage.newText', { number: place.slide + 1 });
    return place.format === 'docx' || !delta ? officePlaceWords(copy, place) : undefined;
}
