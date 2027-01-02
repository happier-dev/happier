import { Fragment, useCallback, useRef, useState } from 'react';
import { Button, IconButton } from '@happier-dev/plugin-ui';
import type { OfficeChange } from '../../office/contracts.js';
import type { OfficeAnswerEntry } from '../../office/page/useOfficeAnswer.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeChangeList } from './OfficeChangeList.js';
import { OfficeGlyph } from './officeUi.js';
import { officePlaceWords } from './placeWords.js';

type Delta = OfficeChange['changes'][number];
export type OfficeReview = Readonly<{
    state: 'prepared' | 'original' | 'changed' | 'could_not_check';
    change?: OfficeChange;
    code?: string;
    index: number;
    busy: 'undo' | 'keep' | 'applyAgain' | 'picture' | null;
}>;

/** Marks where the new value stands in the translated sentence, so that it can be set in bold there. */
const NEW_VALUE = '\u0001';
const shown = (text: string | undefined, value: Delta['before']) => text ?? (value === null ? '' : String(value));

/** Stands under the file, never over it: what changed, what follows from it, and the person's answer. */
export function OfficeChangeCard({ review, answer, readOnly = false, head, notes = [], onPrevious, onNext, onShow, onList, onChoose, onUndo, onKeep, onApplyAgain, onCheckAgain }: Readonly<{
    review: OfficeReview;
    /** All places of an answer that changed several files: what the bar counts and its two buttons are about. */
    answer?: Readonly<{
        entries: readonly OfficeAnswerEntry[];
        index: number;
        /** The place, when another sheet or slide than the change's own shows. */
        where?: string;
        problem?: string;
    }> | null;
    readOnly?: boolean;
    /** Says the change in words when it has no old and new value to show, and what the person should know about it. */
    head?: string;
    notes?: readonly (string | Readonly<{ code: 'previousPictureMayRemain'; text: string }>)[];
    onPrevious(): void;
    onNext(): void;
    onShow(): void;
    /** All of them are about to be listed. */
    onList?(): void;
    /** One of several, chosen from the list. */
    onChoose(index: number): void;
    onUndo(): void;
    onKeep(): void;
    onApplyAgain(): void;
    onCheckAgain(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const { change, index, busy, state } = review;
    const [listed, setListed] = useState(false);
    const middle = useRef<HTMLButtonElement>(null);
    const closeList = useCallback(() => { setListed(false); middle.current?.focus({ preventScroll: true }); }, []);
    const delta = change?.changes[index];
    if (state !== 'prepared' || !delta) {
        const words = state === 'original' ? 'officePage.isOriginal' : state === 'changed' ? 'officePage.isChanged'
            : state === 'prepared' ? 'officePage.isPrepared' : 'officePage.couldNotCheck';
        return <section className="office-card" data-testid="office-review-state" data-state={state} role="status">
            <div className="office-card-words"><p className="office-card-line">{copy(words)}</p></div>
            {review.code && change?.source.kind === 'artifact' && state !== 'could_not_check'
                ? <p className="office-card-problem">{copy('officePage.notUndone')}</p> : null}
            <div className="office-card-answers">
                {state === 'original' ? <Button title={copy('officePage.leaveIt')} variant="secondary" busy={busy === 'keep'} disabled={busy !== null || readOnly} onPress={onKeep} /> : null}
                {state === 'original' ? <Button title={copy('officePage.applyAgain')} variant="primary" busy={busy === 'applyAgain'} disabled={busy !== null || readOnly} onPress={onApplyAgain} testID="office-change-apply-again" />
                    : state === 'could_not_check' ? <Button title={copy('officePage.checkAgain')} variant="primary" busy={busy !== null} onPress={onCheckAgain} testID="office-change-check-again" />
                        : <Button title={copy('officePage.ok')} variant="primary" busy={busy !== null} disabled={readOnly} onPress={onKeep} />}
            </div>
        </section>;
    }
    const count = answer?.entries.length ?? change.changes.length;
    const position = answer?.index ?? index;
    const letterChanged = review.code === 'version_mismatch' && change.source.kind === 'workspaceFile' && change.source.keptFrom;
    const earlierVersionGone = change.notices.includes('earlier_version_gone');
    const standing = answer?.entries[answer.index];
    const said = standing?.delta ?? delta;
    const oldText = (standing ? standing.earlierVersionGone : earlierVersionGone) ? '' : shown(said.beforeText, said.before);
    const newText = shown(said.afterText, said.after);
    const follows = change.consequences[0];
    const line = <p className="office-card-line">
        {head ? <b>{head}</b> : <span>{said.name ?? officePlaceWords(copy, said.place)}</span>}
        {head ? null : <>
            {' '}{oldText ? <s aria-label={copy('officePage.was', { value: oldText })}>{oldText}</s> : null}{' '}
            <b>{newText || copy('officePage.empty')}</b>
        </>}
    </p>;
    return <section className="office-card" data-testid="office-change-card" data-many={count > 1 || undefined} aria-label={copy('officePage.change')}>
        <div className="office-card-words">
            {count > 1 ? <IconButton accessibilityLabel={copy('officePage.previous')} disabled={position === 0} onPress={onPrevious}
                icon={<OfficeGlyph name="arrow-left" size={18} />} testID="office-change-previous" /> : null}
            {/* The bar stays while the person looks elsewhere; its middle goes back to the place, or lists them all. */}
            <button ref={middle} type="button" className="office-card-place" onClick={count > 1 ? () => { setListed(true); onList?.(); } : onShow} aria-live="polite"
                {...count > 1 ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': listed } : {}} data-testid="office-change-place">
                {line}
                {count > 1 ? <small className="office-card-count">{answer?.where ?? copy('officePage.ofChanges', { number: position + 1, count })}<OfficeGlyph name="caret-up" size={12} /></small>
                    : follows ? <small data-testid="office-change-follows">{copy(follows.name?.trim().toLowerCase() === 'total' ? 'officePage.totalFollows' : 'officePage.follows', {
                        name: follows.name ?? officePlaceWords(copy, follows.place), after: NEW_VALUE, before: shown(follows.beforeText, follows.before),
                    }).split(NEW_VALUE).flatMap((words, part) => part ? [<b key={part}>{shown(follows.afterText, follows.after)}</b>, words] : [words])}</small> : null}
                {notes.length > 0 ? <small data-testid="office-change-notes">{notes.map((note, index) =>
                    <Fragment key={typeof note === 'string' ? note : note.code}>
                        {index > 0 ? ' ' : null}
                        {typeof note === 'string' ? note : <span data-testid={`office-notice:${note.code}`}>{note.text}</span>}
                    </Fragment>)}</small> : null}
            </button>
            {count > 1 ? <IconButton accessibilityLabel={copy('officePage.next')} disabled={position === count - 1} onPress={onNext}
                icon={<OfficeGlyph name="arrow-right" size={18} />} testID="office-change-next" /> : null}
            {listed && count > 1 ? <OfficeChangeList changes={change.changes} entries={answer?.entries} current={position} earlierVersionGone={earlierVersionGone}
                onChoose={chosen => { closeList(); onChoose(chosen); }} onClose={closeList} /> : null}
        </div>
        {answer?.problem ? <p className="office-card-problem" role="status">{answer.problem}</p> : null}
        {review.code && !earlierVersionGone ? <p className="office-card-problem" role="status">{copy(letterChanged ? 'word.letterChanged' : 'officePage.notUndone')}</p> : null}
        <div className="office-card-answers">
            {answer || !earlierVersionGone ? <Button title={copy(answer || count > 1 ? 'officePage.undoAll' : 'officePage.undo')} variant="secondary" busy={busy === 'undo'} disabled={busy !== null || readOnly} onPress={onUndo} testID="office-change-undo" /> : null}
            <Button title={copy(answer || count > 1 ? 'officePage.keepAll' : 'officePage.keep')} variant="primary" busy={busy === 'keep'} disabled={busy !== null || readOnly} onPress={onKeep} testID="office-change-keep" />
        </div>
    </section>;
}
