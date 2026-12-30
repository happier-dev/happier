import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { createDecodedBudget, DocumentArchive } from '../archive.js';
import { attribute, descendants, element, parseXml, textContent, type XmlElement } from '../formats/xml.js';

export const DOCX_TRACKED_MARKS_PRESENT = 'tracked_marks_present';
const toc = /^\s*TOC(?:\s|$)/iu;
const revisions = new Set([
    'ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange', 'sectPrChange',
    'tblPrChange', 'tblGridChange', 'trPrChange', 'tcPrChange', 'cellIns', 'cellDel', 'cellMerge', 'numberingChange',
]);

function hasContents(body: XmlElement): boolean {
    const fields: (string | null)[] = [];
    for (const node of descendants(body)) {
        if (node.name === 'fldSimple' && toc.test(attribute(node, 'instr') ?? '')) return true;
        const index = fields.length - 1;
        const instruction = fields[index];
        if (node.name === 'instrText' && typeof instruction === 'string') {
            fields[index] = instruction + textContent(node);
        }
        if (node.name === 'fldChar') {
            const type = attribute(node, 'fldCharType');
            if (type === 'begin') fields.push('');
            if (type === 'separate' && index >= 0) fields[index] = null;
            if (type === 'end') fields.pop();
            if ((type === 'separate' || type === 'end') && toc.test(instruction ?? '')) return true;
        }
    }
    return false;
}

export async function inspectDocxNotices(bytes: Uint8Array, signal: AbortSignal) {
    try {
        const document = new DocumentArchive(bytes);
        const body = element(parseXml(await document.text('word/document.xml', createDecodedBudget(), signal)), 'body');
        if (!body) throw new PluginError({ code: 'office_invalid_document' });
        return [
            ...(hasContents(body) ? ['table_of_contents_present'] : []),
            ...([...descendants(body)].some(node => revisions.has(node.name)) ? [DOCX_TRACKED_MARKS_PRESENT] : []),
        ];
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PluginError) throw error;
        throw new PluginError({ code: 'office_invalid_document' });
    }
}
