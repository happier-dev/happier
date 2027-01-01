import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { OfficeParts } from '../../office/viewer/adapter.js';
import { useDocumentPreviewCopy } from '../copy.js';

function SlidePicture({ index, thumbnail, version }: Readonly<{
    index: number;
    thumbnail: NonNullable<OfficeParts['thumbnail']>;
    version: string;
}>) {
    const seat = useRef<HTMLSpanElement>(null);
    const [near, setNear] = useState(false);
    const [url, setUrl] = useState<string>();
    useEffect(() => {
        if (!seat.current) return;
        const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: '200px' });
        observer.observe(seat.current);
        return () => observer.disconnect();
    }, []);
    const drawn = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (!near) return;
        let current = true;
        void thumbnail(index, 160 * window.devicePixelRatio).then(blob => {
            if (!current) return;
            const next = URL.createObjectURL(blob);
            // The slide before stays until the new one is drawn, so the row never blinks.
            if (drawn.current) URL.revokeObjectURL(drawn.current);
            drawn.current = next;
            setUrl(next);
        }, () => undefined);
        return () => { current = false; };
    }, [index, near, thumbnail, version]);
    useEffect(() => () => { if (drawn.current) URL.revokeObjectURL(drawn.current); }, []);
    return <span ref={seat} className="office-slide-picture">{url ? <img src={url} alt="" draggable={false} /> : null}</span>;
}

/** The slides as small pictures, in the place of today's numbered tabs and with the same behaviour. */
export function OfficeSlides({ parts, version, onShow }: Readonly<{
    parts: OfficeParts;
    /** The bytes on the screen; another value draws the pictures again. */
    version: string;
    onShow(index: number): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const row = useRef<HTMLDivElement>(null);
    const { current, labels, thumbnail } = parts;
    useEffect(() => {
        row.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }, [current]);
    const move = (event: KeyboardEvent) => {
        const last = labels.length - 1;
        const next = event.key === 'ArrowRight' ? Math.min(last, current + 1) : event.key === 'ArrowLeft' ? Math.max(0, current - 1)
            : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
        if (next === null) return;
        event.preventDefault();
        onShow(next);
        row.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
    };
    return <div ref={row} className="office-slides" role="tablist" aria-label={copy('slides')} data-testid="office-slides" onKeyDown={move}>
        {labels.map((label, index) => <button key={index} type="button" role="tab" aria-selected={index === current} tabIndex={index === current ? 0 : -1}
            aria-label={copy('officePage.slideNamed', { number: index + 1, name: label })} className="office-slide" data-testid={`office-slide-${index}`}
            onClick={() => onShow(index)}>
            {thumbnail ? <SlidePicture index={index} thumbnail={thumbnail} version={version} /> : null}
            <span className="office-slide-number" aria-hidden>{index + 1}</span>
        </button>)}
    </div>;
}
