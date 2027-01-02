import type { OfficePlace } from '../../office/address.js';
import { OfficeGlyph } from './officeUi.js';

/** A workbook, a letter and a deck, each in its own colour. */
const marks = {
    xlsx: ['#1f7a4d', 'M4.5 5h15v14h-15ZM4.5 9.700h15M4.5 14.300h15M10 5v14'],
    docx: ['#2f62b8', 'M6 7h12M6 11h12M6 15h7'],
    pptx: ['#b9552c', 'M4.5 6h15v10h-15ZM12 16v3.500M8.500 19.500h7'],
} as const;

/** A file that stays closed here: what it is, why, and the way on. */
export function OfficeShut({ format, badge, title, words, testID }: Readonly<{
    format: OfficePlace['format']; badge: 'lock' | 'arrows-down-up'; title: string; words: string; testID: string;
}>) {
    const [color, path] = marks[format];
    return <div className="office-shut" data-testid={testID} role="status">
        <span className="office-shut-file" aria-hidden>
            <svg width={54} height={54} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
            <i><OfficeGlyph name={badge} size={20} /></i>
        </span>
        <h3>{title}</h3>
        <p>{words}</p>
    </div>;
}
