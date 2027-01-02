import { Fragment, useEffect, useRef } from 'react';
import type { OfficeChange } from '../../office/contracts.js';
import { fileKey, type OfficeAnswerEntry } from '../../office/page/useOfficeAnswer.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeGlyph } from './officeUi.js';
import { officeChangeWords, officeFileFolders, officeFileWords, officePlaceWords } from './placeWords.js';

const shown = (text: string | undefined, value: OfficeChange['changes'][number]['before']) => text ?? (value === null ? '' : String(value));

const glyphs = { xlsx: 'sheet', docx: 'words', pptx: 'slides' } as const;

/** Every place of one change, or of one answer under the names of its files. It opens over the bar beside a wide sheet and from below on a phone. */
export function OfficeChangeList({ changes, entries, current, earlierVersionGone, onChoose, onClose }: Readonly<{
    changes: OfficeChange['changes'];
    /** The places of the whole answer. */
    entries?: readonly OfficeAnswerEntry[];
    current: number;
    earlierVersionGone: boolean;
    onChoose(index: number): void;
    onClose(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const panel = useRef<HTMLDivElement>(null);
    const count = entries?.length ?? changes.length;
    const files = entries?.map(entry => entry.source) ?? [];
    useEffect(() => {
        const row = panel.current?.querySelector<HTMLButtonElement>('[aria-current]');
        row?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: 'nearest' });
        const outside = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node)) onClose(); };
        document.addEventListener('pointerdown', outside, true);
        return () => document.removeEventListener('pointerdown', outside, true);
    }, [onClose]);
    return <div ref={panel} className="office-change-list" role="dialog" aria-label={copy('officePage.allChanges', { count })} data-testid="office-change-list"
        onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
            const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const rows = [...panel.current?.querySelectorAll('button') ?? []];
            rows[rows.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus();
        }}>
        <h2>{copy('officePage.allChanges', { count })}</h2>
        <div className="office-change-rows">{(entries ?? changes).map((place, index) => {
            const entry = entries?.[index];
            const head = entry && officeChangeWords(copy, entry);
            const change = head ? undefined : entry ? entry.delta : changes[index];
            const before = !change || (entry ? entry.earlierVersionGone : earlierVersionGone) ? '' : shown(change.beforeText, change.before);
            const row = <button key={index} type="button" aria-current={index === current || undefined} onClick={() => onChoose(index)} data-testid={`office-change-row:${index}`}>
                <span>{head ?? change?.name ?? officePlaceWords(copy, place.place)}</span>
                {before ? <s aria-label={copy('officePage.was', { value: before })}>{before}</s> : null}
                {change ? <b>{shown(change.afterText, change.after) || copy('officePage.empty')}</b> : null}
            </button>;
            const above = entries?.[index - 1];
            if (!entry || above && fileKey(above.source) === fileKey(entry.source)) return row;
            const folders = officeFileFolders(entry.source, files);
            return <Fragment key={index}>
                <h3 data-format={entry.place.format}><OfficeGlyph name={glyphs[entry.place.format]} size={15} /><span>{folders ? <small>{folders}</small> : null}{officeFileWords(entry.name)}</span></h3>{row}
            </Fragment>;
        })}</div>
    </div>;
}
