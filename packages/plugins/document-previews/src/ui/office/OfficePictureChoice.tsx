import { useEffect, useRef } from 'react';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeGlyph, useNarrowOfficePage } from './officeUi.js';

/** Where the other picture comes from. Files opens the App's own file window. On a phone this takes the bar's place; elsewhere it opens at the bar. */
export function OfficePictureChoice({ files, folder, above, onDevice, onFiles, onClose }: Readonly<{
    /** False for a result that has no folder to choose from. */
    files: boolean;
    /** The folder the file window opens with. */
    folder: string | null;
    above: boolean;
    onDevice(picture: File): void;
    onFiles(): void;
    onClose(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const narrow = useNarrowOfficePage();
    const panel = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        panel.current?.querySelector('button')?.focus();
        const outside = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node) && !(event.target as Element).closest('[data-testid="office-another-picture"]')) onClose(); };
        document.addEventListener('pointerdown', outside, true);
        return () => document.removeEventListener('pointerdown', outside, true);
    }, [onClose]);
    return <div ref={panel} className="office-picture-choice" role="group" aria-label={copy('officePage.anotherPicture')} data-testid="office-picture-choice" data-above={above || undefined}
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
        {narrow ? <h2>{copy('officePage.anotherPicture')}</h2> : null}
        <button type="button" data-testid="office-picture-from-device" onClick={() => input.current?.click()}>
            <OfficeGlyph name="device" size={17} /><span>{copy('officePage.fromDevice')}<small>{copy('officePage.fromDeviceWindow')}</small></span>
        </button>
        {files ? <button type="button" data-testid="office-picture-from-files" onClick={onFiles}>
            <OfficeGlyph name="folder" size={17} /><span>{copy('officePage.fromFiles')}{folder ? <small>{folder}</small> : null}</span>
        </button> : null}
        <input ref={input} type="file" accept="image/png,image/jpeg,image/gif" hidden data-testid="office-picture-input" onChange={event => {
            const picture = event.target.files?.[0];
            event.target.value = '';
            if (picture) onDevice(picture);
        }} />
    </div>;
}
