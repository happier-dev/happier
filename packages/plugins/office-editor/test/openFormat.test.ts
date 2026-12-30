import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { readOfficeEditorFormat } from '../src/openFormat.js';

const namespace = 'http://schemas.openxmlformats.org/package/2006/content-types';
const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';

function officePackage(path: string, type: string, additional: Record<string, Uint8Array> = {}, extraType = '') {
    return zipSync({ '[Content_Types].xml': strToU8(`<Types xmlns="${namespace}"><Override PartName="/${path}" ContentType="${type}"/>${extraType}</Types>`),
        [path]: strToU8('<document/>'), ...additional });
}

describe('Office Open package admission', () => {
    it.each([
        ['Letter.docx', 'word/document.xml', main, 'docx'],
        ['Sheet.xlsx', 'xl/workbook.xml', xlsx, 'xlsx'],
        ['Deck.pptx', 'ppt/presentation.xml', pptx, 'pptx'],
    ])('recognizes the advertised OOXML package for %s', (title, path, mime, format) => {
        expect(readOfficeEditorFormat(title, officePackage(path, mime))).toBe(format);
    });

    it('refuses other extensions and a renamed or malformed package', () => {
        expect(readOfficeEditorFormat('Letter.docm', officePackage('word/document.xml', main))).toBe('office_editor_format_unsupported');
        expect(readOfficeEditorFormat('Letter.docx', officePackage('xl/workbook.xml', xlsx))).toBe('office_editor_format_unsupported');
        expect(readOfficeEditorFormat('Letter.docx', strToU8('not a package'))).toBe('office_editor_format_unsupported');
    });

    it('refuses macro content despite a macro-free name and main part', () => {
        expect(readOfficeEditorFormat('Letter.docx', officePackage('word/document.xml', main, {
            'word/vbaProject.bin': strToU8('macro'),
        }))).toBe('office_editor_macro_content');
        expect(readOfficeEditorFormat('Letter.docx', officePackage('word/document.xml', main, {},
            '<Override PartName="/word/renamed.bin" ContentType="application/vnd.ms-office.vbaProject"/>',
        ))).toBe('office_editor_macro_content');
    });
});
