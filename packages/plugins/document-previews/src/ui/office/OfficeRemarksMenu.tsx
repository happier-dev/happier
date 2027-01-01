import { useEffect, useEffectEvent, useRef } from 'react';
import type { OfficeRemark, OfficeRemarks } from '../../office/viewer/adapter.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { useNarrowOfficePage } from './officeUi.js';
import type { useWordMenu } from './useWordMenu.js';

function writtenOn(date: string | null, locale: string | undefined) {
    const at = date ? new Date(date) : null;
    return at && !Number.isNaN(at.getTime()) ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at) : null;
}

/** The Word menu at a commented place: what people wrote there, then the menu's own rows. Nothing is answered here. */
export function OfficeRemarksMenu({ pressed: { remarks, placeless }, menu, locale, onClose }: Readonly<{
    pressed: OfficeRemarks;
    menu: ReturnType<typeof useWordMenu>;
    locale?: string;
    onClose(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const panel = useRef<HTMLDivElement>(null);
    const narrow = useNarrowOfficePage();
    const close = useEffectEvent(onClose);
    useEffect(() => {
        const before = document.activeElement;
        panel.current?.focus({ preventScroll: true });
        const there = document.querySelector<HTMLElement>('.office-docx-remark[data-open]');
        if (narrow && there && panel.current) {
            // The words come above the panel (word.css gives the letter the room).
            there.style.scrollMarginBottom = `${panel.current.offsetHeight + 24}px`;
            there.scrollIntoView({ block: 'nearest' });
        }
        const outside = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node)) close(); };
        // Also once Tab has left the last row.
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            event.preventDefault();
            close();
        };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', escape, true);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', escape, true);
            // Back to the comment's place for somebody who opened it with the keyboard.
            if (before instanceof HTMLElement && before.matches('.office-docx-remark')) before.focus({ preventScroll: true });
        };
    }, []);
    const words = ({ id, author, date, text, reply, resolved }: OfficeRemark) => {
        const written = writtenOn(date, locale);
        return <article key={id} data-reply={reply || undefined} data-testid="office-remark-words">
            <header>{author ? <b>{author}</b> : null}{written ? <time>{written}</time> : null}{resolved ? <span>{copy('word.resolved')}</span> : null}</header>
            <p dir="auto">{text}</p>
        </article>;
    };
    return <div ref={panel} className="office-remarks" role="dialog" aria-label={copy('word.comments')} tabIndex={-1} data-testid="office-remarks">
        <h2>{copy('word.comments')}</h2>
        {remarks.map(words)}
        {placeless.length ? <h3>{copy('word.placeless')}</h3> : null}
        {placeless.map(words)}
        {menu.rows.length ? <div className="office-remarks-rows">{menu.rows.map(row => 'note' in row ? <p key={row.id}>{row.label}</p>
            : <button key={row.id} type="button" disabled={row.busy} data-testid={`office-remarks-row:${row.id}`} onClick={() => { onClose(); menu.press(row.id); }}>
                <span>{row.label}</span>{row.detail ? <small>{row.detail}</small> : null}
            </button>)}</div> : null}
    </div>;
}
