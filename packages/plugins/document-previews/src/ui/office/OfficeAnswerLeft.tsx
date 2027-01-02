import { Button } from '@happier-dev/plugin-ui';
import type { OfficeAnswerOutcome } from '../../office/page/useOfficeAnswer.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { officeFileFolders, officeFileWords, officeUnreadWords } from './placeWords.js';

/** After one press for several files: which are done, which was left as it is and why. */
export function OfficeAnswerLeft({ outcome, busy, readOnly, problem, onOpen, onLeave, onAgain }: Readonly<{
    outcome: OfficeAnswerOutcome;
    busy: boolean;
    readOnly: boolean;
    problem?: string;
    onOpen(): void;
    onLeave(): void;
    onAgain(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const { done, files, kind, left } = outcome;
    const undo = kind === 'undo';
    const title = done === 0 ? null
        : done === 1 ? copy(undo ? 'officePage.fileBack' : 'officePage.fileKept')
        : done === 2 ? copy(undo ? 'officePage.twoFilesBack' : 'officePage.twoFilesKept')
        : copy(undo ? 'officePage.filesBack' : 'officePage.filesKept', { count: done });
    const lines = left.flatMap(file => {
        if (!('source' in file)) return [];
        const name = officeFileFolders(file.source, files) + officeFileWords(file.name);
        if (file.status === 'changed_meanwhile') return [copy(outcome.again ? 'officePage.fileStillChanged' : 'officePage.fileChangedSince', { name })];
        return [`${copy('officePage.fileStays', { name })} ${copy(file.code === 'access_denied' ? 'officePage.notAllowed'
            : undo && file.code === 'office_change_not_found' ? 'word.noUndo' : 'officePage.notReachable')}`];
    });
    // A file without a name is one this person may not see, or one nobody could read: it is only counted.
    const unnamed = left.filter(file => !('source' in file)).length;
    if (unnamed > 0) lines.push(officeUnreadWords(copy, unnamed));
    const words = <>
        {title ? <span className="office-card-line"><b>{title}</b></span> : null}
        {lines.map(line => title ? <small key={line}>{line}</small> : <span key={line} className="office-card-line" style={{ display: 'block' }}>{line}</span>)}
    </>;
    return <section className="office-card" data-testid="office-answer-left" role="status">
        <div className="office-card-words">
            {outcome.entry ? <button type="button" className="office-card-left" onClick={onOpen} data-testid="office-answer-open">{words}</button> : <div>{words}</div>}
        </div>
        {problem || outcome.failed ? <p className="office-card-problem">{problem ?? copy('officePage.noAnswer')}</p> : null}
        <div className="office-card-answers">
            <Button title={copy('officePage.leaveIt')} variant="secondary" disabled={busy} onPress={onLeave} testID="office-answer-leave" />
            <Button title={copy('typing.tryAgain')} variant="primary" busy={busy} disabled={busy || readOnly} onPress={onAgain} testID="office-answer-again" />
        </div>
    </section>;
}
