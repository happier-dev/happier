import { useEffect, useRef } from 'react';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeGlyph } from './officeUi.js';

/** Where the other picture comes from. Files opens the App's own file window. */
export function OfficePictureChoice({ files, onDevice, onFiles, onClose }: Readonly<{
    /** False for a result that has no folder to choose from. */
    files: boolean;
    onDevice(picture: File): void;
    onFiles(): void;
    onClose(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const panel = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        panel.current?.querySelector('button')?.focus();
        const outside = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node)) onClose(); };
        document.addEventListener('pointerdown', outside, true);
        return () => document.removeEventListener('pointerdown', outside, true);
    }, [onClose]);
    return <div ref={panel} className="office-picture-choice" role="group" aria-label={copy('officePage.anotherPicture')} data-testid="office-picture-choice"
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
        <small>{copy('officePage.anotherPicture')}</small>
        <button type="button" data-testid="office-picture-from-device" onClick={() => input.current?.click()}>
            <OfficeGlyph name="device" size={20} />{copy('officePage.fromDevice')}
        </button>
        {files ? <button type="button" data-testid="office-picture-from-files" onClick={onFiles}>
            <OfficeGlyph name="folder" size={20} />{copy('officePage.fromFiles')}
        </button> : null}
        <input ref={input} type="file" accept="image/png,image/jpeg,image/gif" hidden data-testid="office-picture-input" onChange={event => {
            const picture = event.target.files?.[0];
            event.target.value = '';
            if (picture) onDevice(picture);
        }} />
    </div>;
}
