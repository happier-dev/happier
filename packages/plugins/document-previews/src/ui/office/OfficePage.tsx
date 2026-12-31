import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { defineUiSurface, ErrorState, LoadingState, formatHappierDataBytes, useSurfaceContext, type PassiveDocumentProps } from '@happier-dev/plugin-ui';
import { buildArtifactHtmlDocumentV1, HARD_OPENABLE_CONTENT_MAX_BYTES_V1, type ComposerRefV1, type RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { OfficeSource } from '../../office/address.js';
import { addOfficeSelectionToMessage } from '../../office/composer/addOfficeSelectionToMessage.js';
import { useOfficeDocument, type OfficeDocumentOptions } from '../../office/page/useOfficeDocument.js';
import { hasTypingSeat, useOfficeTypingState } from '../../office/typing/useOfficeTyping.js';
import type { OfficeRect, OfficeSelection } from '../../office/viewer/adapter.js';
import { DocumentPreviewContents } from '../DocumentPreview.js';
import { officePlaceKey, OfficePlaceSchema } from '../../office/address.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeChangeCard } from './OfficeChangeCard.js';
import { OfficeParagraphFrame } from './OfficeWord.js';
import { OfficeParts } from './OfficeParts.js';
import { OfficeSelectionBar } from './OfficeSelectionBar.js';
import { OfficeTypingActions, OfficeTypingInPlace, OfficeTypingNotice, OfficeTypingSeat } from './OfficeTyping.js';
import { OfficeGlyph, useNarrowOfficePage } from './officeUi.js';
import { officePlaceWords, paragraphWords } from './placeWords.js';
import { useOfficeHead } from './useOfficeHead.js';
import { useWordMenu } from './useWordMenu.js';
import { OfficeWorkbookFindBar } from './OfficeWorkbookFindBar.js';

export type OfficePageProps = Readonly<{
    context: RenderContext;
    file: OfficeDocumentOptions['file'];
    loadAdapter: OfficeDocumentOptions['loadAdapter'];
    watchFile?: OfficeDocumentOptions['watchFile'];
    makeTrackedCopy?: OfficeDocumentOptions['makeTrackedCopy'];
}>;

/** On a wide page the bar stands at the selection; on a narrow one it keeps the bottom, under the thumb. */
function selectionSeat(selection: OfficeSelection, container: HTMLElement): CSSProperties | undefined {
    const rect = selection.rects[0];
    if (!rect) return undefined;
    const gap = 10, bar = 44;
    const under = rect.y + rect.height + gap;
    const above = rect.y - bar - gap;
    // Over a paragraph, whose further lines stand below; under cells, whose names stand above.
    const top = selection.kind === 'paragraph' && above >= 0 || under + bar >= container.clientHeight ? Math.max(gap, above) : under;
    return { top, left: Math.min(Math.max(gap, rect.x), Math.max(gap, container.clientWidth - 340)), right: 'auto', bottom: 'auto' };
}

/** One field over everything a selection covers: a paragraph can stand in several boxes. */
function around(rects: OfficeSelection['rects']): OfficeRect {
    const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
    return { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x, height: Math.max(...rects.map(rect => rect.y + rect.height)) - y };
}

/** What Copy takes along: cells as rows and columns, so they land in cells again; a paragraph as its words. */
function selectedText({ place, cells }: OfficeSelection): string | null {
    if (place.format === 'docx') return place.text || null;
    if (!cells?.length) return null;
    const rows = new Map<string, Map<string, string>>();
    for (const { ref, text } of cells) {
        const [, column, row] = /^([A-Z]+)(\d+)$/u.exec(ref) ?? [];
        if (column && row) rows.set(row, (rows.get(row) ?? new Map<string, string>()).set(column, text));
    }
    const columns = [...new Set([...rows.values()].flatMap(row => [...row.keys()]))].sort((a, b) => a.length - b.length || a.localeCompare(b));
    return [...rows.values()].map(row => columns.map(column => row.get(column) ?? '').join('\t')).join('\n');
}

function HostedOfficeQuickDocument({ bundle, title, testID }: PassiveDocumentProps) {
    const document = useMemo(() => buildArtifactHtmlDocumentV1(bundle, { networkOff: true }), [bundle]);
    return <iframe title={title} data-testid={testID} srcDoc={document} sandbox="" />;
}

export function OfficePage({ context, file, loadAdapter, watchFile, makeTrackedCopy }: OfficePageProps) {
    const copy = useDocumentPreviewCopy();
    const { locale, colorScheme } = useSurfaceContext();
    const narrow = useNarrowOfficePage();
    const [container, setContainer] = useState<HTMLElement | null>(null);
    const office = useOfficeDocument({ host: context.hostApi, file, container, beforeLabel: copy('officePage.before'), loadAdapter, makeTrackedCopy, watchFile, locale });
    const { content, viewer, selection, parts, missingFonts, fontSubstitutions, review } = office;
    const [message, setMessage] = useState<{ of: OfficeSelection; adding: boolean; status: string | null } | null>(null);
    // The viewer reports the same place anew whenever it moves on the screen: a place stays dismissed until somebody points again.
    const [dismissed, setDismissed] = useState<string | null>(null);
    useEffect(() => {
        if (!container) return;
        const point = () => setDismissed(null);
        container.addEventListener('click', point);
        return () => container.removeEventListener('click', point);
    }, [container]);
    const pointed = selection && JSON.stringify(selection.place) !== dismissed ? selection : null;
    const current = message && message.of === selection ? message : null;
    const unselect = useRef(() => {});
    // The place stays named while it stands in the message; once that is sent, or the place taken out, it is no longer pointed at.
    const [inMessage, setInMessage] = useState<Readonly<{ composer: ComposerRefV1; key: string; place: string }> | null>(null);
    useEffect(() => {
        if (!inMessage) return;
        const watching = new AbortController();
        const { composer, key } = inMessage;
        void context.hostApi.watchComposer(composer, snapshot => {
            if (watching.signal.aborted || snapshot.attachments.some(attachment => attachment.key === key)) return;
            setInMessage(null);
            unselect.current();
        }, { signal: watching.signal }).then(watch => {
            if (watching.signal.aborted) void watch.dispose();
            else watching.signal.addEventListener('abort', () => { void watch.dispose(); }, { once: true });
        }, () => undefined);
        return () => watching.abort();
    }, [context.hostApi, inMessage]);
    const delta = review?.state === 'prepared' ? review.change?.changes[review.index] : undefined;
    const framed = pointed ?? (selection && JSON.stringify(selection.place) === inMessage?.place ? selection : null);
    const paragraph = file.format === 'docx' && delta?.place.format === 'docx' ? delta : null;
    const paragraphNamed = paragraph?.place.format === 'docx' && office.changedParagraph?.paragraph === paragraph.place.paragraph
        ? paragraphWords(copy, office.changedParagraph.name) : undefined;
    const ready = viewer.status === 'ready';
    const initialPlace = useMemo(() => {
        const input = context.launchInput;
        if (!input || typeof input !== 'object' || Array.isArray(input) || !('fileViewerPosition' in input)) return null;
        const parsed = OfficePlaceSchema.safeParse(input.fileViewerPosition);
        return parsed.success && parsed.data.format === file.format ? parsed.data : null;
    }, [context.launchInput, file.format]);
    const openedPlace = useRef<typeof initialPlace>(null);
    const goTo = office.goTo;
    // The card goes once the answer is in; a short word says so where it stood.
    const answered = useRef<'keep' | 'undo' | null>(null);
    const [said, setSaid] = useState<Readonly<{ text: string; turn: number; stays?: boolean; kept?: boolean }> | null>(null);
    const say = useCallback((text: string, stays = false) => setSaid(last => ({ text, stays, turn: (last?.turn ?? 0) + 1 })), []);
    useEffect(() => {
        if (review) { setSaid(last => last?.kept ? null : last); if (review.busy !== answered.current) answered.current = null; }
        else if (answered.current) { setSaid({ text: copy(answered.current === 'keep' ? 'officePage.kept' : 'officePage.undone'), turn: 0, kept: true }); answered.current = null; }
    }, [copy, review]);
    useEffect(() => {
        if (!ready || !initialPlace || initialPlace === openedPlace.current) return;
        openedPlace.current = initialPlace;
        void goTo(initialPlace).catch(() => undefined);
    }, [goTo, initialPlace, ready]);
    const seat = useMemo(() => pointed && container && !narrow ? selectionSeat(pointed, container) : undefined, [container, narrow, pointed]);

    // A change that waits is answered first; until then nobody types over it.
    // A copy of a kept letter goes back whole, also with what was changed in it before this.
    const keptFrom = review?.change?.source.kind === 'workspaceFile' ? review.change.source.keptFrom : undefined;
    const earlierInCopy = keptFrom !== undefined && review?.change?.before.sha256 !== keptFrom.sha256;
    const { computerAway } = office;
    const typeable = useOfficeTypingState(ready ? office.typing : null);
    const typed = review || computerAway ? null : typeable;
    const { typing } = office;
    const find = ready ? office.find : null;
    const [findingWorkbook, setFindingWorkbook] = useState(false);
    const hostedHead = useOfficeHead(context.hostApi, typing, typeable, { computerAway, ownAnswers: narrow, say, waits: review !== null, opening: content.status !== 'failed' && (viewer.status === 'loading' || viewer.status === 'ready' && viewer.opening === true) }, find ? () => {
        if (find.kind === 'document') void find.open().catch(() => undefined);
        else setFindingWorkbook(true);
    } : undefined, useWordMenu(office, say));
    const localTyping = !hostedHead && typed && typing ? { state: typed, typing } : null;
    const editing = typed?.editing ?? null;
    const editable = editing?.editable;
    unselect.current = () => {
        // Somebody types there by now.
        if (editing) return;
        setDismissed(selection && JSON.stringify(selection.place));
        office.clearSelection();
    };
    // The card speaks of the change from here on, until somebody points again.
    const waitingChange = review?.change?.changeId;
    useEffect(() => { if (waitingChange) unselect.current(); }, [waitingChange]);
    const editingKey = editing?.place ? officePlaceKey(editing.place) : undefined;
    // On a phone a cell or a slide's text is typed under the file: drawn that small, its letters are too small to type in. A letter is drawn in its own size.
    const fieldInPlace = typed?.phase.kind === 'ready' && editable?.ok && (!narrow || file.format === 'docx')
        && pointed !== null && pointed.rects.length > 0 && officePlaceKey(pointed.place) === editingKey;
    // While editing, pressing another place opens that one. The place typed in stays open while its words change.
    useEffect(() => {
        if (editing && typed?.phase.kind === 'ready' && pointed && officePlaceKey(pointed.place) !== editingKey) void typing?.begin(pointed.place, officePlaceWords(copy, pointed.place, undefined, pointed.paragraph));
        // Only a new selection moves the field; the state it leads to must not.
    }, [pointed, typeable?.editing != null]);

    const add = async () => {
        const fileSource = file.source;
        if (computerAway || !fileSource || !pointed || content.status !== 'ready') return;
        const label = officePlaceWords(copy, pointed.place, pointed.kind, pointed.paragraph);
        setMessage({ of: pointed, adding: true, status: null });
        const host = context.hostApi;
        const result = await (async () => {
            // A further correction in a copy belongs to the same letter.
            let source: OfficeSource = review?.change?.source.kind === 'workspaceFile' ? review.change.source : fileSource;
            let target: { kind: 'session'; sessionId: string } | undefined;
            const launch = context.launchInput;
            const letter = launch && typeof launch === 'object' && 'name' in launch && typeof launch.name === 'string'
                && 'writable' in launch && launch.writable === true ? launch.name : undefined;
            // Only a letter this person can save gets a copy on somebody else's computer.
            if (letter && file.format === 'docx' && source.kind === 'artifact' && host.attachOpenableContentToSession) {
                const opened = { ref: file.ref, expectedRevision: content.revision, sha256: content.sha256, name: letter };
                const attach = (sessionId?: string) => host.attachOpenableContentToSession!(
                    { ...opened, ...(sessionId ? { sessionId } : {}) }, { signal: context.signal });
                const active = await host.activeComposer();
                if (active?.kind === 'session') target = active;
                let prepared = await attach(target?.sessionId);
                if (prepared.status === 'chooseSession') {
                    const chosen = await host.selectActionInput({
                        hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' },
                    }, { signal: context.signal });
                    if (chosen.kind !== 'sessionAddress') return { status: 'cancelled' } as const;
                    target = { kind: 'session', sessionId: chosen.session.sessionId };
                    prepared = await attach(target.sessionId);
                }
                if (prepared.status === 'attached') {
                    source = { kind: 'workspaceFile', workspaceId: prepared.workspaceId, machineId: prepared.machineId,
                        path: prepared.path,
                        keptFrom: { artifactId: source.artifactId, revision: source.revision, sha256: content.sha256 } };
                } else if (prepared.status !== 'ownComputer') return prepared;
            }
            return addOfficeSelectionToMessage(host, {
                address: { v: 1, source, sha256: content.sha256, place: pointed.place, label },
                cells: [...pointed.cells ?? []], outline: [...parts?.labels ?? []],
            }, target ?? context.surface.target);
        })().catch(() => ({ status: 'failed' as const }));
        // On a phone the message field takes the bar's room and the place keeps its frame; on a wide page it stays named where it is.
        if (result.status === 'applied') {
            setMessage(null);
            if (narrow) setDismissed(JSON.stringify(pointed.place));
            if ('composer' in result) setInMessage({ composer: result.composer, key: result.attachmentKey, place: JSON.stringify(pointed.place) });
            return;
        }
        if (result.status === 'cancelled') { setMessage(null); return; }
        setMessage({ of: pointed, adding: false, status: copy(result.status === 'composerUnavailable' ? 'officePage.noMessage' : 'officePage.notAdded') });
    };

    const copyable = pointed ? selectedText(pointed) : null;
    const dismiss = useCallback(() => unselect.current(), []);

    const failed = content.status === 'failed' ? content : null;
    const tooLarge = failed?.code === 'tooLarge' && failed.sizeBytes !== undefined;
    const password = failed?.code === 'office_password';
    const unsupported = failed?.code === 'unsupported';
    const failure = failed ? <ErrorState kind="unavailable" accessibilitySemantics="status" testID={tooLarge ? 'document-preview-tooLarge' : 'office-unavailable'}
        title={copy(tooLarge ? 'tooLarge' : password ? 'officePage.password' : unsupported ? 'unsupported' : 'unavailable')}
        description={tooLarge ? copy('tooLargeDescription', {
            size: formatHappierDataBytes(failed.sizeBytes!, { kind: 'storage', locale }),
            limit: formatHappierDataBytes(HARD_OPENABLE_CONTENT_MAX_BYTES_V1, { kind: 'storage', locale }),
        }) : copy(password || unsupported ? 'handoff' : 'retryOrMenu')}
        onRetry={tooLarge || password || unsupported ? undefined : () => { void office.checkReview(); }} />
        // Neither the viewer nor the simple view shows this file, and nothing reads it any more.
        : viewer.status === 'failed' && content.status === 'ready' && !content.preview ? <ErrorState kind="unavailable" accessibilitySemantics="status"
            testID="office-viewer-failed" title={copy('unavailable')} description={copy('retryOrMenu')} onRetry={office.startViewer} /> : null;
    return <div className="office-page" data-testid="office-page" data-format={file.format} data-theme={colorScheme} data-viewer={viewer.status}>
        <OfficeTypingNotice state={typed} />
        {ready && (parts && parts.labels.length > 0 || localTyping) ? <div className="office-top">
            {parts && parts.labels.length > 0 ? <OfficeParts labels={parts.labels} current={parts.current} onShow={index => { void office.showPart(index); }} /> : null}
            {localTyping ? <OfficeTypingActions {...localTyping} narrow={narrow} /> : null}
        </div> : null}
        {findingWorkbook && find?.kind === 'workbook' && !editing
            ? <OfficeWorkbookFindBar key={content.status === 'ready' ? content.sha256 : undefined} find={find} onClose={() => setFindingWorkbook(false)} /> : null}
        <div className="office-document">
            {/* The viewer starts behind today's preview and takes its place in one step. */}
            <div ref={setContainer} className="office-viewer" data-ready={ready || undefined} aria-hidden={!ready} />
            {failure ?? (ready ? null : content.status !== 'ready' || !content.preview
                ? <LoadingState title={copy('reading')} testID="document-preview-loading" />
                : <div className="office-quick"><DocumentPreviewContents preview={content.preview} format={file.format}
                    DocumentPage={HostedOfficeQuickDocument} signal={context.signal} /></div>)}
            {ready && file.format === 'docx' && framed && (!editing || narrow) && !fieldInPlace ? <OfficeParagraphFrame rects={framed.rects} /> : null}
            <div className="office-selection-place" style={seat} data-floating={seat ? true : undefined}>
                <OfficeSelectionBar
                    place={ready && pointed && !editing ? officePlaceWords(copy, pointed.place, undefined, pointed.paragraph) : null}
                    adding={current?.adding ?? false}
                    actions={typed && typing && pointed && !pointed.readOnlyReason ? [{ id: 'type', label: copy('typing.type'), testID: 'office-type', ...narrow && { presentation: 'glyph' },
                        renderIcon: (color, size) => <OfficeGlyph name="pencil" color={color} size={size} />,
                        onPress: () => { void typing.begin(pointed.place, officePlaceWords(copy, pointed.place, undefined, pointed.paragraph)); } }] : []}
                    status={current?.status} onAdd={computerAway || file.readOnlySnapshot ? undefined : () => { void add(); }} onCopy={copyable === null || !pointed ? undefined : () => {
                        void context.hostApi.writeClipboard(copyable).then(() => setMessage({ of: pointed, adding: false, status: copy('officePage.copied') }), () => undefined);
                    }} onDismiss={dismiss} />
            </div>
            {typed && typing && pointed && fieldInPlace ? <OfficeTypingInPlace key={editingKey}
                typing={typing} state={typed} rect={pointed.look?.rect ?? around(pointed.rects)} look={pointed.look} onField={office.followField} /> : null}
        </div>
        {viewer.status === 'failed' && !failure ? <div className="office-note"><ErrorState layout="line" kind="unavailable" accessibilitySemantics="status" testID="office-viewer-failed"
            title={copy(viewer.code === 'office_viewer_slow' ? 'officePage.viewerSlow' : 'officePage.quickView')} onRetry={office.startViewer} /></div>
            : fontSubstitutions.length > 0 ? <p className="office-note" data-testid="office-missing-fonts">{file.format === 'docx' ? <OfficeGlyph name="info" size={16} /> : null}<span>{fontSubstitutions.length === 1
                ? copy('officePage.fontShown', { font: fontSubstitutions[0]!.wanted, shown: fontSubstitutions[0]!.shown })
                : copy('officePage.fonts', { fonts: new Intl.ListFormat(locale).format(fontSubstitutions.map(font => font.wanted)) })}</span></p>
            : missingFonts.length > 0 ? <p className="office-note" data-testid="office-missing-fonts">{file.format === 'docx' ? <OfficeGlyph name="info" size={16} /> : null}<span>{missingFonts.length === 1
                ? copy('officePage.font', { font: missingFonts[0]! })
                : copy('officePage.fonts', { fonts: new Intl.ListFormat(locale).format(missingFonts) })}</span></p> : null}
        {typing && hasTypingSeat(typed) ? <OfficeTypingSeat typing={typing} state={typed} narrow={narrow} localControls={narrow || !hostedHead} inPlace={file.format === 'docx'} /> : null}
        <div role="status" className="office-said">{said ? <p key={said.turn} className="office-done" data-testid={said.kept ? 'office-kept' : 'office-said'} data-kept={said.kept} data-stays={said.stays || undefined}
            onAnimationEnd={() => { if (!said.stays) setSaid(null); }}>{said.text}</p> : null}</div>
        {review ? <OfficeChangeCard readOnly={computerAway} key={review.change?.changeId} review={review}
            head={paragraph ? paragraphNamed ? copy('officePage.paragraphNew', { paragraph: paragraphNamed }) : copy('officePage.newWords') : undefined}
            notes={paragraph ? [
                ...review.change?.notices.includes('table_of_contents_present') ? [copy('word.contents')]
                    : review.change?.changes.length === 1 && !earlierInCopy ? [copy('officePage.restAsWas')] : [],
                ...office.earlierVersionGone ? [copy('word.noUndo')] : [],
                ...keptFrom ? [copy(earlierInCopy ? 'word.keepReturnsAll' : 'word.keepReturns')] : [],
            ] : []}
            onPrevious={() => { void office.previousChange(); }} onNext={() => { void office.nextChange(); }}
            onChoose={index => { void office.showChange(index); }}
            onShow={() => { const delta = review.change?.changes[review.index]; if (delta) void office.goTo(delta.place); }}
            onUndo={() => { answered.current = 'undo'; void office.undo(); }} onKeep={() => { answered.current = review.state === 'prepared' ? 'keep' : null; void office.keep(); }}
            onApplyAgain={() => { void office.applyAgain(); }} onCheckAgain={() => { void office.checkReview(); }} /> : null}
    </div>;
}

/** What the hosted entry mounts: the page inside Happier's own provider, theme and words. */
export const officeSurface = (props: Omit<OfficePageProps, 'context'>) => defineUiSurface(context => <OfficePage context={context} {...props} />);
