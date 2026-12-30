import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useDocumentPreviewCopy } from '../copy.js';

const step: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

/** Sheets of a workbook. A deck puts its small pictures in this seat. */
export function OfficeParts({ labels, current, onShow }: Readonly<{
    labels: readonly string[];
    current: number;
    onShow(index: number): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const active = useRef<HTMLButtonElement>(null);
    // A workbook can have more sheets than the page is wide; the one that is open stays in view.
    useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [current]);
    const move = (event: KeyboardEvent<HTMLElement>) => {
        const to = event.key === 'Home' ? 0 : event.key === 'End' ? labels.length - 1 : step[event.key] ? current + step[event.key]! : -1;
        if (to < 0 || to >= labels.length) return;
        event.preventDefault();
        event.currentTarget.querySelectorAll('button')[to]?.focus();
        onShow(to);
    };
    return <div className="office-parts" role="tablist" aria-label={copy('sheets')} onKeyDown={move}>
        {labels.map((label, index) => <button key={index} type="button" role="tab" className="office-part" ref={index === current ? active : undefined}
            aria-selected={index === current} tabIndex={index === current ? 0 : -1} data-testid={`office-sheet-tab:${index}`}
            onClick={() => onShow(index)}>{label}</button>)}
    </div>;
}
