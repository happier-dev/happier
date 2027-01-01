import type { OfficeSelection } from '../../office/viewer/adapter.js';

/** The paragraph that is pointed at. Word's own viewer only draws a caret, which nobody sees after pressing. */
export function OfficeParagraphFrame({ rects, kind }: Readonly<Pick<OfficeSelection, 'rects' | 'kind'>>) {
    // The lines of a paragraph share one frame; what runs over a page end gets its own.
    const frames: OfficeSelection['rects'][number][] = [];
    for (const rect of rects) {
        const last = frames.at(-1);
        if (!last || rect.y - (last.y + last.height) > rect.height || rect.y < last.y) { frames.push(rect); continue; }
        const x = Math.min(last.x, rect.x);
        frames[frames.length - 1] = { x, y: last.y, width: Math.max(last.x + last.width, rect.x + rect.width) - x, height: Math.max(last.height, rect.y + rect.height - last.y) };
    }
    return frames.map((rect, index) => <div key={index} className="office-paragraph-frame" aria-hidden data-kind={kind} data-testid="office-paragraph-frame"
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />);
}
