import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Badge, Button } from '@happier-dev/plugin-ui';

import { officePlaceKey } from '../../office/address.js';
import type { OfficeConflictPlace, OfficeDraft, OfficeEditable, OfficeTyping, OfficeTypingState } from '../../office/typing/typing.js';
import type { OfficeRect, OfficeTextLook } from '../../office/viewer/adapter.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { lineStyle } from './lineStyle.js';
import { OfficeGlyph } from './officeUi.js';

type Editable = Extract<OfficeEditable, { ok: true }>;
type Props = Readonly<{ typing: OfficeTyping; state: OfficeTypingState }>;

const why = {
    locked: 'typing.whyLocked', formula: 'typing.whyFormula', macros: 'typing.whyMacros',
    layout: 'typing.whyLayout', unsupported: 'typing.whyUnsupported',
} as const;
const outcome = { original: 'typing.nowOriginal', unknown: 'typing.nowUnknown' } as const;

function currentDraft(state: OfficeTypingState): OfficeDraft | undefined {
    const place = state.editing?.place;
    return place ? state.drafts.find(draft => officePlaceKey(draft.place) === officePlaceKey(place)) : undefined;
}

/** Edit, and on a wide page Cancel and Save, at the end of the row above the file. */
export function OfficeTypingActions({ typing, state, narrow }: Props & Readonly<{ narrow: boolean }>) {
    const copy = useDocumentPreviewCopy();
    const saving = state.phase.kind === 'saving';
    const asks = !saving && state.phase.kind !== 'ready';
    if (!state.editing && state.drafts.length === 0) {
        return state.viewOnly ? null : <div className="office-typing-actions">
            <Button testID="office-edit" variant="secondary" size="small" title={copy('typing.edit')} onPress={() => { void typing.begin(); }} />
        </div>;
    }
    return <div className="office-typing-actions">
        <span><Badge variant="tinted" testID="office-typing-badge" value={copy(state.drafts.length > 0 ? 'typing.unsaved' : 'typing.editing')} /></span>
        {/* While the card below asks something, its answers are the way on; only Cancel stays here. */}
        {asks ? <Button testID="office-typing-cancel" variant="secondary" size="small" title={copy('typing.cancel')} onPress={() => { void typing.cancel(); }} />
            : narrow ? null : <CancelAndSave typing={typing} state={state} saving={saving} small />}
    </div>;
}

function CancelAndSave({ typing, state, saving, small }: Props & Readonly<{ saving: boolean; small?: boolean }>) {
    const copy = useDocumentPreviewCopy();
    const size = small ? 'small' as const : 'normal' as const;
    return <>
        <Button testID="office-typing-cancel" variant="secondary" size={size} disabled={saving} title={copy('typing.cancel')} onPress={() => { void typing.cancel(); }} />
        <Button testID="office-typing-save" size={size} busy={saving} disabled={state.drafts.length === 0} title={copy('typing.save')} onPress={() => { void typing.save(); }} />
    </>;
}

function useTypedField({ typing, state }: Props, editable: Editable) {
    const copy = useDocumentPreviewCopy();
    const draft = currentDraft(state);
    return {
        value: draft?.typed ?? editable.typed,
        autoFocus: true,
        'data-testid': 'office-typing-field',
        'data-input': editable.input,
        'aria-label': draft?.name ?? editable.name ?? draft?.label ?? copy('typing.field'),
        onChange: (event: { currentTarget: { value: string } }) => typing.type(event.currentTarget.value),
        // The first key replaces the old value. Coming back to the field must not make the next one replace what is typed.
        onFocus: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => { if (editable.input !== 'lines' && !draft) event.currentTarget.select(); },
        onKeyDown: (event: KeyboardEvent) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') { event.preventDefault(); void typing.cancel(); }
            if (event.key === 'Enter' && editable.input !== 'lines' && state.drafts.length > 0) { event.preventDefault(); void typing.save(); }
        },
    };
}

/** The field in the file, exactly over what is typed. */
type InPlaceProps = Props & Readonly<{ rect: OfficeRect; look?: OfficeTextLook; onField: (field: HTMLElement | null) => void }>;

export function OfficeTypingInPlace({ rect, look, onField, ...props }: InPlaceProps) {
    const editable = props.state.editing?.editable;
    return editable?.ok ? <InPlace {...props} editable={editable} rect={rect} look={look} onField={onField} /> : null;
}

function InPlace({ editable, rect, look, onField, typing, state }: InPlaceProps & Readonly<{ editable: Editable }>) {
    const field = useTypedField({ typing, state }, editable);
    const element = useRef<HTMLTextAreaElement>(null);
    useLayoutEffect(() => {
        onField(element.current);
        return () => onField(null);
    }, []);
    if (editable.input === 'lines') return <textarea ref={element} className="office-typing-in-place" style={lineStyle(rect, look)} {...field} />;
    // A cell's words stand at its foot, so what is typed doesn't jump.
    return <input className="office-typing-in-place" autoComplete="off" {...field}
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, paddingTop: Math.max(0, rect.height - 15) }} />;
}

/** A slide stands still and the page around it moves: words typed low on the slide must not end up behind the field at the page's foot. */
function keepSlideWordsInView(field: HTMLElement) {
    const page = field.closest('.office-page'), seat = field.closest('.office-typing-seat'), viewer = page?.querySelector('.office-viewer');
    if (!page || !seat || !viewer || typeof ResizeObserver === 'undefined') return;
    let room = Infinity, slide = 0;
    const observer = new ResizeObserver(() => {
        const before = room, drawn = slide;
        room = page.clientHeight - seat.clientHeight;
        slide = viewer.clientHeight;
        // Another slide can show meanwhile: then no frame stands around these words.
        const frames = [...page.querySelectorAll('.office-paragraph-frame')];
        if (!frames.length || room >= before && slide === drawn) return;
        const boxes = frames.map(frame => frame.getBoundingClientRect());
        const above = Math.min(...boxes.map(box => box.top)) - page.getBoundingClientRect().top;
        const hidden = Math.max(...boxes.map(box => box.bottom)) - seat.getBoundingClientRect().top;
        // Words taller than the room keep their start in view.
        if (above < 0) page.scrollTop += above;
        else if (hidden > 0) page.scrollTop += Math.min(hidden, above);
    });
    for (const element of [page, seat, viewer]) observer.observe(element);
    return () => observer.disconnect();
}

function UnderThumb({ editable, onField, slide, ...props }: Props & Readonly<{ editable: Editable; onField: (field: HTMLElement | null) => void; slide?: number }>) {
    const copy = useDocumentPreviewCopy();
    const field = useTypedField(props, editable);
    const id = useId();
    const draft = currentDraft(props.state);
    const element = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
    useLayoutEffect(() => {
        onField(element.current);
        const release = editable.input === 'lines' && element.current ? keepSlideWordsInView(element.current) : undefined;
        return () => { release?.(); onField(null); };
    }, []);
    // The field keeps its words while another slide shows, so it says whose they are.
    const place = props.state.editing?.place;
    const away = place?.format === 'pptx' && slide !== undefined && place.slide !== slide ? copy('slide', { number: place.slide + 1 }) : null;
    const name = field['aria-label'];
    if (editable.input === 'lines') return <>
        {away ? <div className="office-typing-row"><label htmlFor={id} data-testid="office-typing-slide"><small>{away}</small></label></div> : null}
        <textarea ref={element} id={id} className="office-typing-value" rows={1} {...field} aria-label={away && !name.includes(away) ? `${away}, ${name}` : name} />
    </>;
    return <div className="office-typing-row">
        <label htmlFor={id}><b>{field['aria-label'] || copy('typing.field')}</b>{draft && draft.name ? <small>{draft.label}</small> : null}</label>
        <input ref={element} id={id} className="office-typing-value" inputMode={editable.input === 'number' ? 'decimal' : 'text'} autoComplete="off" {...field} />
    </div>;
}

function useHint(state: OfficeTypingState, narrow: boolean): { text: ReactNode; need?: boolean } | null {
    const copy = useDocumentPreviewCopy();
    const editable = state.editing?.editable;
    if (!editable) return { text: copy(narrow ? 'typing.tapPlace' : 'typing.clickPlace') };
    // The line over the sheet says it.
    if (!editable.ok && editable.reason === 'locked') return null;
    if (!editable.ok) return { text: copy(why[editable.reason]) };
    const broken = state.following.filter(item => item.broken);
    if (broken.length > 0) return { text: copy(broken.some(item => item.total) ? 'typing.breaksTotal' : 'typing.breaks'), need: true };
    if (state.onlyHere && state.drafts.length > 0) return { text: copy('typing.notKept'), need: true };
    const total = state.following.find(item => item.total);
    if (!total) return null;
    const [before, after] = copy('typing.totalBecomes', { value: '\n' }).split('\n');
    return { text: <>{before}<b>{total.after}</b>{after}</> };
}

/** Over the file: somebody else's save waits for an answer, or why nothing can be typed in the sheet that shows. */
export function OfficeTypingNotice({ state, sheet }: Readonly<{ state: OfficeTypingState | null; sheet?: string }>) {
    const copy = useDocumentPreviewCopy();
    if (!state) return null;
    if (state.phase.kind !== 'changed') {
        const { cannot, editing } = state;
        const reason = state.viewOnly ? 'macros' : editing ? editing.editable?.ok === false && editing.editable.reason === 'locked' ? 'locked' : undefined
            : cannot?.reason === 'locked' && cannot.sheet !== sheet ? undefined : cannot?.reason;
        return reason ? <div className="office-typing-cannot" data-testid="office-typing-cannot" role="status">
            <OfficeGlyph name={reason === 'macros' ? 'info' : 'lock'} size={16} /><span>{copy(why[reason])}</span>
        </div> : null;
    }
    return <p className="office-typing-notice" data-testid="office-typing-changed" role="status">
        <OfficeGlyph name="people" size={17} color="var(--o-need)" />
        <span><b>{state.phase.by ? copy('typing.changedBy', { name: state.phase.by }) : copy('typing.changed')}</b> {copy(state.onlyHere ? 'typing.notKept' : 'typing.kept')}</span>
    </p>;
}

function Card({ kind, line, small, children }: Readonly<{ kind: string; line: ReactNode; small?: ReactNode; children?: ReactNode }>) {
    return <section className="office-card" data-typing={kind} data-testid={`office-typing-${kind}`} role="status">
        <div className="office-card-words"><div><p className="office-card-line">{line}</p>{small ? <small>{small}</small> : null}</div></div>
        {children ? <div className="office-card-answers">{children}</div> : null}
    </section>;
}

/** Under the file while somebody types, and what became of a save. It never covers the file. */
export function OfficeTypingSeat({ typing, state, narrow, localControls, inPlace, onField, slide }: Props & Readonly<{ narrow: boolean; localControls: boolean; inPlace: boolean; onField: (field: HTMLElement | null) => void; /** The slide that shows. */ slide?: number }>) {
    const copy = useDocumentPreviewCopy();
    const hint = useHint(state, narrow);
    const { phase } = state;
    // Where the file may not be changed, trying again rarely helps: the copy is the way out.
    const readOnly = phase.kind === 'refused' && phase.result.status === 'refused' && phase.result.errorCode === 'permission_denied';
    const saveCopy = <Button testID="office-typing-save-copy" variant={readOnly ? 'primary' : 'secondary'} title={copy('typing.saveCopy')} onPress={() => { void typing.saveCopy(); }} />;

    if (phase.kind === 'changed') {
        // The notice over the file already says it; the question comes with the newer file.
        return phase.reviewing ? <WhichIsRight typing={typing} places={phase.places} by={phase.by} noCopy={state.noCopy} /> : null;
    }
    if (phase.kind === 'unconfirmed') {
        return <Card kind="unconfirmed" line={copy(outcome[phase.current])}>
            {phase.as === 'copy' ? saveCopy
                : phase.current === 'original' && phase.canApplyAgain ? <Button testID="office-typing-apply-again" title={copy('typing.applyAgain')} onPress={() => { void typing.applyAgain(); }} />
                : phase.current === 'original' ? <Button testID="office-typing-try-again" title={copy('typing.tryAgain')} onPress={() => { void typing.save(); }} />
                : <Button testID="office-typing-check-again" title={copy('typing.checkAgain')} onPress={() => { void typing.checkAgain(); }} />}
        </Card>;
    }
    if (phase.kind === 'refused') {
        const waiting = phase.result.status === 'refused' && phase.result.approvalArtifactId !== undefined;
        return <Card kind="refused" small={copy(state.onlyHere ? 'typing.notKept' : 'typing.kept')}
            line={copy(waiting ? 'typing.waiting' : phase.result.status === 'unavailable' ? 'typing.unreachable' : readOnly ? 'typing.readOnly' : 'typing.notSaved')}>
            {readOnly || state.noCopy ? null : saveCopy}
            {waiting ? null : <Button testID="office-typing-try-again" variant={readOnly && !state.noCopy ? 'secondary' : 'primary'} title={copy('typing.tryAgain')} onPress={() => { void typing.save(); }} />}
            {readOnly && !state.noCopy ? saveCopy : null}
        </Card>;
    }
    if (phase.kind === 'saved' && phase.broken) {
        const number = phase.broken.words?.number;
        return <Card kind="broken" line={copy('typing.cannotCount')} small={copy('typing.isWords', { words: phase.broken.typed })}>
            <Button variant="secondary" title={copy('typing.leaveIt')} onPress={typing.dismiss} />
            {number ? <Button testID="office-typing-use-number" title={copy('typing.makeIt', { value: number.shown })} onPress={() => { void typing.useNumber(); }} /> : null}
        </Card>;
    }
    if (phase.kind === 'saved' && phase.copyName) {
        return <Card kind="copied" line={copy(phase.topFolder ? 'typing.savedCopyTop' : 'typing.savedCopy', { name: phase.copyName })}>
            <Button variant="secondary" title={copy('officePage.ok')} onPress={typing.dismiss} />
        </Card>;
    }
    if (!state.editing) return null;

    const line = hint ? <p className="office-card-line" data-need={hint.need || undefined} data-testid="office-typing-hint" role="status">{hint.text}</p> : null;
    if (!narrow) return hint ? <section className="office-card" data-typing="hint">{line}</section> : null;
    const { editable } = state.editing;
    return <section className="office-typing-seat" data-testid="office-typing-seat">
        {line}
        {editable?.ok && !inPlace ? <UnderThumb key={state.editing.place ? officePlaceKey(state.editing.place) : undefined} typing={typing} state={state} editable={editable} onField={onField} slide={slide} /> : null}
        {localControls ? <div className="office-typing-row"><CancelAndSave typing={typing} state={state} saving={phase.kind === 'saving'} /></div> : null}
    </section>;
}

/** What was typed beside what the latest file says. One place: press the right one. Several: one list, one answer. */
function WhichIsRight({ typing, places, by, noCopy }: Readonly<{ typing: OfficeTyping; places: readonly OfficeConflictPlace[]; by?: string; noCopy?: boolean }>) {
    const copy = useDocumentPreviewCopy();
    const [busy, setBusy] = useState(false);
    const run = (work: () => Promise<void>) => () => { setBusy(true); void work().finally(() => setBusy(false)); };
    const only = places.length === 1;
    const words = (value: string, from: string) => <><b>{value}</b><small>{from}</small></>;
    return <section className="office-card" data-typing="which" data-testid="office-typing-which" aria-label={by ? copy('typing.changedBy', { name: by }) : copy('typing.changed')}>
        <p className="office-card-line"><b>{only ? copy('typing.whichOne', { name: places[0]!.draft.name ?? places[0]!.draft.label }) : copy('typing.whichMany', { count: places.length })}</b></p>
        <div className="office-which-places">{places.map(({ draft, now }) => {
            const mine = words(draft.shown, copy('typing.youTyped'));
            const latest = words(now ?? copy('typing.gone'), by ? copy('typing.savedBy', { name: by }) : copy('typing.somebodySaved'));
            return <div className="office-which" key={officePlaceKey(draft.place)}>
                {only ? null : <small>{draft.name ?? draft.label}</small>}
                <div className="office-which-two" data-long={draft.place.format !== 'xlsx' || undefined}>
                    {only && now !== null ? <button type="button" data-testid="office-typing-mine" disabled={busy} onClick={run(typing.useMine)}>{mine}</button> : <div data-testid="office-typing-mine">{mine}</div>}
                    {only ? <button type="button" data-testid="office-typing-latest" disabled={busy} onClick={run(typing.useLatest)}>{latest}</button> : <div data-testid="office-typing-latest">{latest}</div>}
                </div>
            </div>;
        })}</div>
        {/* One place that is still there is answered by pressing the right value. */}
        {only && (noCopy || places[0]!.now !== null) ? null : <div className="office-card-answers">
            {noCopy ? null : <Button testID="office-typing-save-copy" variant={only ? 'secondary' : 'plain'} disabled={busy} title={copy('typing.saveCopy')} onPress={run(typing.saveCopy)} />}
            {only ? null : <>
                <Button testID="office-typing-use-latest" variant="secondary" disabled={busy} title={copy('typing.useLatest')} onPress={run(typing.useLatest)} />
                <Button testID="office-typing-use-mine" busy={busy} disabled={places.every(place => place.now === null)} title={copy('typing.useMine')} onPress={run(typing.useMine)} />
            </>}
        </div>}
    </section>;
}
