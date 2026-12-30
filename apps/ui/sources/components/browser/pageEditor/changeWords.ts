import type { PageEditorEntry, PageEditorPayload } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import { colourName } from './cssColour';

const COLOUR_KEYS = {
    black: 'pageEditor.colourBlack', white: 'pageEditor.colourWhite', grey: 'pageEditor.colourGrey', brown: 'pageEditor.colourBrown', sand: 'pageEditor.colourSand', red: 'pageEditor.colourRed',
    orange: 'pageEditor.colourOrange', yellow: 'pageEditor.colourYellow', green: 'pageEditor.colourGreen', blue: 'pageEditor.colourBlue', purple: 'pageEditor.colourPurple', pink: 'pageEditor.colourPink',
} as const;

/** The colour as a person says it; what has no such name keeps the page's own word. */
export function colourWords(colour: string): string {
    const name = colourName(colour);
    return name ? t(COLOUR_KEYS[name]) : colour;
}

const first = (words: string) => words.charAt(0).toLocaleUpperCase() + words.slice(1);

/** One line of the list: every look of a part, or the one thing that changed. */
export function changeLineWords(entries: readonly PageEditorEntry[]): string {
    return first(entries.map(({ payload }) => changeWords(payload)).join(', '));
}

/** What a person would say about it: the words, the value, the address. */
function changeWords(payload: PageEditorPayload): string {
    switch (payload.kind) {
        case 'text': return t('pageEditor.quoted', { words: payload.text });
        case 'style': return styleWords(payload.property, payload.value);
        case 'css': return t('pageEditor.linesOfCode', { count: payload.text.split('\n').length });
        case 'script': return t('pageEditor.script');
        case 'image': return t('pageEditor.newPicture');
        case 'link': return t('pageEditor.goesToAddress', { address: payload.href });
        case 'hidden': return t(payload.hidden ? 'pageEditor.isHidden' : 'pageEditor.isShown');
        case 'move': return t(payload.position === 'before' ? 'pageEditor.movedUp' : 'pageEditor.movedDown');
        case 'insert': return t('pageEditor.isNew');
        case 'event': return t('pageEditor.counts', { name: payload.rule.name });
    }
}

function styleWords(property: string, value: string): string {
    if (property === 'background-color') return colourWords(value);
    if (property === 'color') return t('pageEditor.lettersIn', { colour: colourWords(value) });
    if (property === 'font-weight') return t(value === 'bold' || Number.parseInt(value, 10) >= 600 ? 'pageEditor.bold' : 'pageEditor.notBold');
    const shown = value.replace(/(-?[\d.]+)px/g, '$1');
    switch (property) {
        case 'font-size': return `${t('pageEditor.size')} ${shown}`;
        case 'border-radius': return `${t('pageEditor.corners')} ${shown}`;
        case 'padding': case 'margin': return `${t('pageEditor.space')} ${shown}`;
        case 'line-height': return `${t('pageEditor.lines')} ${shown}`;
        case 'width': return `${t('pageEditor.width')} ${shown}`;
        // An agent may set any property; its own name is the only true one.
        default: return `${property} ${shown}`;
    }
}
