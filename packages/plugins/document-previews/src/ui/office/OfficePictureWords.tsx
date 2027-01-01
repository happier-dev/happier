import { useEffect, useId, useState } from 'react';
import { Button } from '@happier-dev/plugin-ui';
import { pictureProblem } from '../../office/page/pictureProblem.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { descriptionNotSaved } from './pictureProblemWords.js';

/** The words for a picture, at the picture, while no change is waiting. */
export function OfficePictureWords({ read, onSave, onClose }: Readonly<{
    /** What the file says the picture shows now. */
    read(): Promise<string>;
    onSave(text: string): Promise<void>;
    onClose(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const id = useId();
    const [words, setWords] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    useEffect(() => {
        let current = true;
        void read().then(text => { if (current) setWords(text); }, error => {
            if (!current) return;
            const problem = pictureProblem(error);
            setFailed('words' in problem ? problem.words : copy('unavailable'));
        });
        return () => { current = false; };
        // Read once when it opens; what the person types is never replaced.
    }, []);
    const save = () => {
        if (words === null || saving) return;
        setSaving(true);
        setFailed(null);
        void onSave(words.trim()).then(onClose, error => {
            setSaving(false);
            setFailed(descriptionNotSaved(copy, error));
        });
    };
    return <form className="office-picture-choice office-picture-describe" data-testid="office-picture-words" onSubmit={event => { event.preventDefault(); save(); }}
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
        <div className="office-picture-words">
            <label htmlFor={id}><b>{copy('officePage.pictureShows')}</b></label>
            {words === null ? <input id={id} disabled value="" readOnly /> : <input id={id} autoFocus value={words} data-testid="office-picture-description"
                onChange={event => setWords(event.target.value)} />}
            {failed ? <p className="office-card-problem" role="status">{failed}</p> : null}
        </div>
        <div className="office-card-answers">
            <Button title={copy('typing.cancel')} variant="secondary" disabled={saving} onPress={onClose} />
            <Button title={copy('typing.save')} variant="primary" busy={saving} disabled={words === null} onPress={save} testID="office-picture-words-save" />
        </div>
    </form>;
}
