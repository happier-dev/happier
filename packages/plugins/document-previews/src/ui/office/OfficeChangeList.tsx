import { useEffect, useRef } from 'react';
import type { OfficeChange } from '../../office/contracts.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { officePlaceWords } from './placeWords.js';

const shown = (text: string | undefined, value: OfficeChange['changes'][number]['before']) => text ?? (value === null ? '' : String(value));

/** Every place of one change. It opens over the bar beside a wide sheet and from below on a phone. */
export function OfficeChangeList({ changes, current, earlierVersionGone, onChoose, onClose }: Readonly<{
    changes: OfficeChange['changes'];
    current: number;
    earlierVersionGone: boolean;
    onChoose(index: number): void;
    onClose(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const panel = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const row = panel.current?.querySelector<HTMLButtonElement>('[aria-current]');
        row?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: 'nearest' });
        const outside = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node)) onClose(); };
        document.addEventListener('pointerdown', outside, true);
        return () => document.removeEventListener('pointerdown', outside, true);
    }, [onClose]);
    return <div ref={panel} className="office-change-list" role="dialog" aria-label={copy('officePage.allChanges', { count: changes.length })} data-testid="office-change-list"
        onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
            const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const rows = [...panel.current?.querySelectorAll('button') ?? []];
            rows[rows.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus();
        }}>
        <h2>{copy('officePage.allChanges', { count: changes.length })}</h2>
        <div className="office-change-rows">{changes.map((change, index) => {
            const before = earlierVersionGone ? '' : shown(change.beforeText, change.before);
            return <button key={index} type="button" aria-current={index === current || undefined} onClick={() => onChoose(index)} data-testid={`office-change-row:${index}`}>
                <span>{change.name ?? officePlaceWords(copy, change.place)}</span>
                {before ? <s aria-label={copy('officePage.was', { value: before })}>{before}</s> : null}
                <b>{shown(change.afterText, change.after) || copy('officePage.empty')}</b>
            </button>;
        })}</div>
    </div>;
}
