import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol/plugins/openableContent';
import { unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

import { OFFICE_EDITOR_FORMATS, type OfficeEditorFormat } from './connection.js';

const mainTypes = {
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
} satisfies Record<OfficeEditorFormat, string>;
const namespace = 'http://schemas.openxmlformats.org/package/2006/content-types';
const unsupported = 'office_editor_format_unsupported';
const macroContent = 'office_editor_macro_content';

/** Validate the package before opening it remotely or replacing an admitted edition. */
export function readOfficeEditorFormat(title: string, bytes: Uint8Array): OfficeEditorFormat | typeof unsupported | typeof macroContent {
    const extension = /\.([^./\\]+)$/u.exec(title)?.[1]?.toLowerCase();
    const format = OFFICE_EDITOR_FORMATS.find(value => value === extension);
    if (!format) return unsupported;
    try {
        const parts = new Set<string>();
        let macro = false;
        let oversizedContentTypes = false;
        const packageData = unzipSync(bytes, { filter(entry) {
            parts.add(entry.name);
            macro ||= /(?:^|\/)(?:vba[^/]*|macrosheets)(?:\/|\.|$)/iu.test(entry.name);
            if (entry.name !== '[Content_Types].xml') return false;
            // Its uncompressed length cannot exceed the document budget used by the holder.
            oversizedContentTypes = entry.originalSize > HARD_OPENABLE_CONTENT_MAX_BYTES_V1;
            return !oversizedContentTypes;
        } });
        if (macro) return macroContent;
        const contentTypes = packageData['[Content_Types].xml'];
        if (oversizedContentTypes || !contentTypes) return unsupported;
        let validRoot = false;
        let depth = 0;
        let mainParts = 0;
        const parser = new SaxesParser({ xmlns: true });
        parser.on('doctype', () => { throw new Error(unsupported); });
        parser.on('opentag', tag => {
            depth++;
            if (depth === 1) validRoot = tag.uri === namespace && tag.local === 'Types';
            if (depth !== 2 || tag.uri !== namespace || (tag.local !== 'Default' && tag.local !== 'Override')) return;
            const type = tag.attributes.ContentType?.value.toLowerCase();
            if (!type) return;
            macro ||= /macro|vbaproject|vbadata/u.test(type);
            const part = tag.attributes.PartName?.value;
            if (tag.local === 'Override' && part?.startsWith('/') && type === mainTypes[format] && parts.has(part.slice(1))) mainParts++;
        });
        parser.on('closetag', () => { depth--; });
        parser.write(new TextDecoder('utf-8', { fatal: true }).decode(contentTypes)).close();
        return macro ? macroContent : validRoot && mainParts === 1 ? format : unsupported;
    } catch {
        return unsupported;
    }
}
