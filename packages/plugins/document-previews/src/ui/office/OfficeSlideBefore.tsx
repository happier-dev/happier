import { useEffect, useId, useState } from 'react';
import { useDocumentPreviewCopy } from '../copy.js';
import { descriptionNotSaved } from './pictureProblemWords.js';

/** What was there, under the slide, so nothing covers the slide itself. */
export function OfficeSlideTextBefore({ text }: Readonly<{ text: string }>) {
    const copy = useDocumentPreviewCopy();
    return <div className="office-slide-before" data-testid="office-slide-before">
        <small>{copy('officePage.before')}</small>
        <p>{text || copy('officePage.empty')}</p>
    </div>;
}

export function OfficePictureBefore({ picture, description, edited, readOnly, onDescribe }: Readonly<{
    picture: Blob | null;
    /** What the file says the picture shows. */
    description: string;
    /** False while the words still belong to the picture before. */
    edited: boolean;
    readOnly: boolean;
    onDescribe(text: string): Promise<void>;
}>) {
    const copy = useDocumentPreviewCopy();
    const id = useId();
    const [url, setUrl] = useState<string>();
    const [draft, setDraft] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    useEffect(() => {
        if (!picture) { setUrl(undefined); return; }
        const next = URL.createObjectURL(picture);
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [picture]);
    const save = () => {
        if (draft === null || draft.trim() === description) { setDraft(null); return; }
        setFailed(null);
        // What was typed stays in the field until the file holds it.
        void onDescribe(draft.trim()).then(() => setDraft(null), error => setFailed(descriptionNotSaved(copy, error)));
    };
    return <div className="office-slide-before" data-testid="office-slide-before">
        <small>{copy('officePage.before')}</small>
        <div className="office-picture-before">
            {url ? <img src={url} alt={copy('officePage.pictureBefore')} data-testid="office-picture-before" /> : null}
            <div className="office-picture-words">
                <label htmlFor={id}><b>{copy('officePage.pictureShows')}</b>{edited ? null : `, ${copy('officePage.fromBefore')}`}</label>
                <input id={id} readOnly={readOnly} value={draft ?? description} data-testid="office-picture-description" onChange={event => setDraft(event.target.value)}
                    onBlur={save} onKeyDown={event => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                        if (event.key === 'Escape') { event.stopPropagation(); setDraft(null); }
                    }} />
                {failed ? <p className="office-card-problem" role="status">{failed}</p> : null}
            </div>
        </div>
    </div>;
}
