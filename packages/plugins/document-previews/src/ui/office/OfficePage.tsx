import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { defineUiSurface, ErrorState, HappierBodyEdgeContext, LoadingState, formatHappierDataBytes, usePluginHostReadiness, usePluginSurfaceActivity, useSurfaceContext, type HappierSelectionActionBarAction, type PassiveDocumentProps } from '@happier-dev/plugin-ui';
import { buildArtifactHtmlDocumentV1, HARD_OPENABLE_CONTENT_MAX_BYTES_V1, type ComposerRefV1, type RenderContext } from '@happier-dev/plugin-sdk/ui';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { OfficeSource } from '../../office/address.js';
import { addOfficeSelectionToMessage } from '../../office/composer/addOfficeSelectionToMessage.js';
import { useOfficeAnswer } from '../../office/page/useOfficeAnswer.js';
import { useOfficeDocument, type OfficeDocumentOptions } from '../../office/page/useOfficeDocument.js';
import { hasTypingSeat, useOfficeTypingState } from '../../office/typing/useOfficeTyping.js';
import type { OfficeRect, OfficeSelection } from '../../office/viewer/adapter.js';
import { DocumentPreviewContents } from '../DocumentPreview.js';
import { officePlaceKey, readOfficeOpening, type OfficePlace } from '../../office/address.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeAnswerLeft } from './OfficeAnswerLeft.js';
import { OfficeChangeCard } from './OfficeChangeCard.js';
import { OfficeParagraphFrame } from './OfficeWord.js';
import { OfficeParts } from './OfficeParts.js';
import { OfficeSelectionBar } from './OfficeSelectionBar.js';
import { OfficeTypingActions, OfficeTypingInPlace, OfficeTypingNotice, OfficeTypingSeat } from './OfficeTyping.js';
import { OfficeShut } from './OfficeShut.js';
import { OfficeSlides } from './OfficeSlides.js';
import { OfficePictureBefore, OfficeSlideTextBefore } from './OfficeSlideBefore.js';
import { OfficePictureChoice } from './OfficePictureChoice.js';
import { OfficePictureWords } from './OfficePictureWords.js';
import { pictureProblemWords } from './pictureProblemWords.js';
import { useDeckPictures } from '../../office/page/useDeckPictures.js';
import { OfficeGlyph, useNarrowOfficePage } from './officeUi.js';
import { officeChangeWords, officeFileWords, officePlaceWords, officeUnreadWords, paragraphWords } from './placeWords.js';
import { useOfficeHead } from './useOfficeHead.js';
import { usePointedPlaceForHost } from './usePointedPlaceForHost.js';
import { useWordMenu } from './useWordMenu.js';
import { OfficeRemarksMenu } from './OfficeRemarksMenu.js';
import { OfficeWorkbookFindBar } from './OfficeWorkbookFindBar.js';

export type OfficePageProps = Readonly<{
    context: RenderContext;
    file: OfficeDocumentOptions['file'];
    loadAdapter: OfficeDocumentOptions['loadAdapter'];
    watchFile?: OfficeDocumentOptions['watchFile'];
    makeTrackedCopy?: OfficeDocumentOptions['makeTrackedCopy'];
}>;

/** The bar and, under it, where another picture comes from. */
const CHOICE_ROOM = 160;

/** On a wide page the bar stands at the selection; on a narrow one it keeps the bottom, under the thumb. */
function selectionSeat(selection: OfficeSelection, container: HTMLElement) {
    const rect = selection.rects[0];
    if (!rect) return undefined;
    const gap = 10, bar = 44;
    if (selection.place.format === 'pptx') {
        // A slide stays free: the bar stands in the room above it, and under it for what its layout holds at the lower edge.
        const free = 6;
        const room = container.getBoundingClientRect().top - bar - free;
        const stands = selection.readOnlyReason === 'layout' && rect.y > container.clientHeight / 2 ? { top: container.clientHeight + free, bottom: 'auto' }
            // Scrolled down, the room above is out of sight.
            : room < 0 ? { top: free - container.getBoundingClientRect().top, bottom: 'auto' } : { top: 'auto', bottom: container.clientHeight + free };
        const seat = { ...stands, left: 0, right: 0, '--office-selection-x': `${Math.max(0, rect.x)}px` };
        return seat as CSSProperties;
    }
    const under = rect.y + rect.height + gap;
    const above = rect.y - bar - gap;
    // Over a paragraph, whose further lines stand below; under cells, whose names stand above.
    // Cells that fill the page have the bar on them, below the letters that say which columns they are.
    const top = selection.kind === 'paragraph' && above >= 0 || under + bar >= container.clientHeight ? Math.max(selection.kind === 'cells' ? bar : gap, above) : under;
    return { top, bottom: 'auto', '--office-selection-x': `${Math.max(0, rect.x - gap)}px` } as CSSProperties;
}

/** The comments stand under their words, or over them where the page has more room there, and never leave it. */
function remarksPlace(rects: readonly OfficeRect[], container: HTMLElement) {
    const rect = rects[0];
    if (!rect) return undefined;
    const gap = 10;
    const last = rects.at(-1)!;
    const under = last.y + last.height + gap, over = container.clientHeight - rect.y + gap;
    const below = container.clientHeight - under, above = rect.y;
    const room = below >= 200 || below >= above
        ? { top: Math.max(gap, under), bottom: 'auto', '--w-room': `${Math.max(120, below - gap)}px` }
        : { bottom: over, '--w-room': `${Math.max(120, above - 2 * gap)}px` };
    const seat = { ...room, '--office-selection-x': `${Math.max(0, rect.x - gap)}px` };
    return seat as CSSProperties;
}

/** One field over everything a selection covers: a paragraph can stand in several boxes. */
function around(rects: OfficeSelection['rects']): OfficeRect {
    const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
    return { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x, height: Math.max(...rects.map(rect => rect.y + rect.height)) - y };
}

/** What Copy takes along: cells as rows and columns, so they land in cells again; a paragraph as its words. */
function selectedText({ place, cells }: OfficeSelection): string | null {
    if (place.format !== 'xlsx') return place.text || null;
    if (!cells?.length) return null;
    const rows = new Map<string, Map<string, string>>();
    for (const { ref, text } of cells) {
        const [, column, row] = /^([A-Z]+)(\d+)$/u.exec(ref) ?? [];
        if (column && row) rows.set(row, (rows.get(row) ?? new Map<string, string>()).set(column, text));
    }
    const columns = [...new Set([...rows.values()].flatMap(row => [...row.keys()]))].sort((a, b) => a.length - b.length || a.localeCompare(b));
    return [...rows.values()].map(row => columns.map(column => row.get(column) ?? '').join('\t')).join('\n');
}

/** A phone's bar has room for a few words beside Add to message; the frame in the file shows the rest. */
function briefly(place: OfficeSelection['place']): OfficeSelection['place'] {
    return place.format === 'pptx' && place.text ? { ...place, text: undefined } : place;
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
    const reviewReadiness = usePluginHostReadiness();
    const readAnswer = useRef<NonNullable<OfficeDocumentOptions['readAnswer']>>(async () => []);
    const office = useOfficeDocument({ host: context.hostApi, file, container, readAnswer: change => readAnswer.current(change), beforeLabel: copy('officePage.before'), remarksLabel: copy('word.comments'),
        loadAdapter, makeTrackedCopy, watchFile, locale, reviewReadiness: file.inspectArtifactReview ? reviewReadiness : undefined });
    const { content, viewer, selection, parts, missingFonts, fontSubstitutions, review } = office;
    const [message, setMessage] = useState<{ of: OfficeSelection; adding: boolean; status: string | null } | null>(null);
    // The viewer reports the same place anew whenever it moves on the screen: a place stays dismissed until somebody points again.
    const [dismissed, setDismissed] = useState<string | null>(null);
    useEffect(() => {
        if (!container) return;
        const point = () => setDismissed(null);
        // The deck's viewer lets no click out of the slide.
        container.addEventListener('click', point, true);
        return () => container.removeEventListener('click', point, true);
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
    const opening = useMemo(() => {
        const read = readOfficeOpening(context.launchInput);
        return read?.place.format === file.format ? read : null;
    }, [context.launchInput, file.format]);
    const openedPlace = useRef<typeof opening>(null);
    // Whether the file is still what the edit made is asked once, of the version that opens: what is changed here afterwards doesn't count.
    const [compared, setCompared] = useState<Readonly<{ opening: typeof opening; changedSince: boolean }> | null>(null);
    const openedSha256 = content.status === 'ready' ? content.sha256 : null;
    useEffect(() => {
        if (!opening || openedSha256 === null) return;
        setCompared(last => last?.opening === opening ? last
            : { opening, changedSince: opening.sha256 !== undefined && opening.sha256 !== openedSha256 });
    }, [opening, openedSha256]);
    const changedSince = opening !== null && compared?.opening === opening && compared.changedSince;
    const goTo = office.goTo;
    const workbookFind = office.find?.kind === 'workbook' ? office.find : null;
    // The card goes once the answer is in; a short word says so where it stood.
    const answered = useRef<'keep' | 'undo' | null>(null);
    const [said, setSaid] = useState<Readonly<{ text: string; turn: number; stays?: boolean; kept?: boolean }> | null>(null);
    const say = useCallback((text: string, stays = false) => setSaid(last => ({ text, stays, turn: (last?.turn ?? 0) + 1 })), []);
    // What is said when a whole answer is settled; nothing where files were left, which the bar says.
    const answerSaid = useRef<string | null>(null);
    const { active } = usePluginSurfaceActivity();
    const several = useOfficeAnswer({ host: context.hostApi, surface: context.surface, signal: context.signal, office, source: file.source, opening, active,
        onDone(kind, files, last) {
            const text = files === 0 ? '' : kind === 'keep' ? copy('officePage.kept')
                : last ? copy('officePage.fileAsWas', { name: officeFileWords(last.name) }) : files === 1 ? copy('officePage.undone') : copy('officePage.filesAsWere', { count: files });
            // The other file comes to the front, so the App says it.
            if (last?.leaving) { void context.hostApi.notify(text).catch(() => undefined); return; }
            if (review) answerSaid.current = text;
            else if (text) setSaid({ text, turn: 0, kept: true });
        } });
    readAnswer.current = several.readAnswer;
    const settleAll = (kind: 'undo' | 'keep', settle: () => Promise<void>) => { answered.current = kind; answerSaid.current = ''; void settle(); };
    useEffect(() => {
        // This file can be back on the page before the computer has answered for the others.
        if (several.settling) return;
        if (review) { setSaid(last => last?.kept ? null : last); if (review.busy !== answered.current) answered.current = null; }
        else if (answered.current) {
            const text = answerSaid.current ?? copy(answered.current === 'keep' ? 'officePage.kept' : 'officePage.undone');
            if (text) setSaid({ text, turn: 0, kept: true });
            answered.current = null;
            answerSaid.current = null;
        }
    }, [copy, review, several.settling]);
    useEffect(() => {
        if (!ready || !opening || compared?.opening !== opening || opening === openedPlace.current) return;
        openedPlace.current = opening;
        // The same cell or paragraph of a later version isn't what this edit made.
        if (compared.changedSince) return;
        // A workbook draws the place without its bar: nobody selected it here.
        void (workbookFind?.reveal(opening.place) ?? goTo(opening.place)).catch(() => undefined);
    }, [compared, goTo, opening, ready, workbookFind]);
    const deck = ready && file.format === 'pptx' ? parts : null;
    const shownEntry = several.answer && !several.answer.drawn ? several.answer.entries[several.answer.index] : undefined;
    const slideDelta = shownEntry ? shownEntry.delta : delta;
    const slideBefore = deck && slideDelta?.place.format === 'pptx' && slideDelta.place.slide === deck.current && typeof slideDelta.before === 'string' ? slideDelta.before : null;
    const pictures = useDeckPictures({
        host: context.hostApi, file: { ...file, source: office.source }, content, review, signal: context.signal,
        earlier: shownEntry?.change && shownEntry.delta ? { change: shownEntry.change, delta: shownEntry.delta } : undefined, name: place => officePlaceWords(copy, place, 'picture'),
    });
    const [choosing, setChoosing] = useState<OfficeSelection | null>(null);
    const closeChoice = useCallback(() => setChoosing(null), []);
    const [wording, setWording] = useState<OfficeSelection | null>(null);
    const pictureDelta = slideDelta && (slideDelta.part === 'picture' || slideDelta.part === 'pictureDescription') ? slideDelta : null;
    const notices = (shownEntry?.change ?? review?.change)?.notices ?? [];
    const stillOn = pictureDelta?.part === 'picture' ? pictureDelta.pictureBefore?.slides ?? [] : [];
    const fromLayout = deck && pointed?.readOnlyReason ? copy('typing.whyLayout') : null;
    const picturePointed = deck && pointed?.kind === 'picture' && !pointed.readOnlyReason ? pointed : null;
    const pictureWaits = picturePointed !== null && pictures.waitsAt(picturePointed.place);
    const pictureSaid = !picturePointed || !pictures.problem ? null : pictureWaits
        ? copy('officePage.pictureWaits', { reason: 'words' in pictures.problem ? pictures.problem.words
            : copy(pictures.problem.copy === 'typing.unreachable' ? 'officePage.noAnswer' : pictures.problem.copy) })
        : pictureProblemWords(copy, pictures.problem);
    const pictureActions: HappierSelectionActionBarAction[] = [];
    if (pictureWaits) pictureActions.push({ id: 'again', label: copy('typing.tryAgain'), emphasis: 'primary', busy: pictures.busy, testID: 'office-picture-again',
        renderIcon: () => null, onPress: () => { void pictures.again(); } });
    // A phone's bar holds the sentence and the one press that helps.
    const onePress = narrow && pictureSaid !== null;
    if (!pictureWaits || !narrow) pictureActions.push(
        { id: 'picture', label: `${copy('officePage.anotherPicture')}…`, busy: pictures.busy, testID: 'office-another-picture', expanded: choosing !== null && choosing === picturePointed,
            renderIcon: (color, size) => narrow ? null : <OfficeGlyph name="picture" color={color} size={size} />, onPress: () => setChoosing(now => now === picturePointed ? null : picturePointed) });
    if (!onePress) pictureActions[narrow ? 'unshift' : 'push'](
        { id: 'words', label: copy('officePage.pictureShows'), presentation: 'glyph', testID: 'office-picture-describe',
            renderIcon: (color, size) => <OfficeGlyph name="pencil" color={color} size={size} />, onPress: () => setWording(picturePointed) });
    const { remarks } = office;
    const remarksSeat = useMemo(() => remarks && container && !narrow ? remarksPlace(remarks.rects, container) : undefined, [container, narrow, remarks]);
    const seat = useMemo(() => pointed && container && !narrow ? selectionSeat(pointed, container) : undefined, [container, narrow, pointed]);

    // A change that waits is answered first; until then nobody types over it.
    // A copy of a kept letter goes back whole, also with what was changed in it before this.
    const keptFrom = review?.change?.source.kind === 'workspaceFile' ? review.change.source.keptFrom : undefined;
    const { answer, outcome } = several;
    const newSlideText = !answer && delta?.place.format === 'pptx' && !pictureDelta && review?.change?.changes.length === 1;
    const standing = answer?.entries[answer.index];
    /** The change stands on another sheet or slide than the one that shows. */
    const where = !answer || !standing || !parts || answer.moving ? undefined
        : standing.place.format === 'xlsx' && parts.labels[parts.current] !== standing.place.sheet
            ? copy('officePage.ofChangesInSheet', { number: answer.index + 1, count: answer.entries.length, sheet: standing.place.sheet })
        : standing.place.format === 'pptx' && parts.current !== standing.place.slide
            ? copy('officePage.ofChangesOnSlide', { number: answer.index + 1, count: answer.entries.length, slide: standing.place.slide + 1 }) : undefined;
    const notOpened = (problem: typeof several.problem) => problem ? problem.words ?? copy('officePage.notOpened', { name: officeFileWords(problem.name) }) : undefined;
    const earlierInCopy = keptFrom !== undefined && review?.change?.before.sha256 !== keptFrom.sha256;
    const { computerAway } = office;
    const typeable = useOfficeTypingState(ready ? office.typing : null);
    const reviewBlocksTyping = review !== null && !(file.source?.kind === 'artifact'
        && review.state === 'could_not_check' && !review.change && !review.checkingChangeId);
    const typed = reviewBlocksTyping || computerAway ? null : typeable;
    const { typing } = office;
    // A save is said once the file holds it. Words where a number is counted have their card instead, until the number is back.
    const typingPhase = typed?.phase;
    const uncounted = useRef(false);
    useEffect(() => {
        if (!typingPhase || typingPhase.kind === 'saving') return;
        const countsAgain = uncounted.current;
        uncounted.current = typingPhase.kind === 'saved' && typingPhase.broken !== undefined;
        if (typingPhase.kind !== 'saved' || typingPhase.copyName) return;
        if (uncounted.current) setSaid(null);
        else setSaid(last => ({ text: copy(countsAgain ? 'typing.countsAgain' : 'typing.saved'), turn: (last?.turn ?? 0) + 1, kept: true }));
    }, [typingPhase]);
    // While a workbook's next version opens, its cells can't be searched.
    const find = ready && !(file.format === 'xlsx' && viewer.opening) ? office.find : null;
    const [findingWorkbook, setFindingWorkbook] = useState(false);
    const wordMenu = useWordMenu(office, say);
    const { hosted: hostedHead, head } = useOfficeHead(context.hostApi, typing, review?.refusal ? null : typeable, { computerAway, ownAnswers: narrow, say, waits: reviewBlocksTyping, opening: content.status !== 'failed' && (viewer.status === 'loading' || viewer.status === 'ready' && viewer.opening === true) }, find ? () => {
        if (find.kind === 'document') void find.open().catch(() => undefined);
        else setFindingWorkbook(true);
    } : undefined, wordMenu);
    // On a phone the pencil beside the file's name types here; the bar keeps its room for Copy. A letter's bar keeps the pencil, as its words are mostly typed.
    const typesFromHead = narrow && hostedHead && file.format !== 'docx' && !typeable?.viewOnly;
    // Somebody types into one cell; several are for a message.
    const severalCells = pointed?.place.format === 'xlsx' && pointed.place.range.includes(':');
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
        const fileSource = office.source;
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

    usePointedPlaceForHost(context.hostApi, head, !!typeable?.drafts.length, office.source && pointed && !fromLayout && content.status === 'ready' ? {
        source: office.source, sha256: content.sha256, pointed, outline: parts?.labels,
        label: officePlaceWords(copy, pointed.place, pointed.kind, pointed.paragraph),
    } : null);

    const copyable = pointed ? selectedText(pointed) : null;
    const { hostApi } = context;
    const { drawing } = deck ?? {};
    // Only where this App has a clipboard that takes a picture.
    const copyPicture = deck && pointed?.kind === 'picture' && drawing && hostApi.writeClipboardImage
        ? async (place: OfficePlace) => hostApi.writeClipboardImage!(encodeBase64(new Uint8Array(await (await drawing(place)).arrayBuffer()), 'base64')) : null;
    const dismiss = useCallback(() => unselect.current(), []);

    const failed = content.status === 'failed' ? content : null;
    const tooLarge = failed?.code === 'tooLarge' && failed.sizeBytes !== undefined;
    const password = failed?.code === 'office_password';
    const unsupported = failed?.code === 'unsupported';
    const tooLargeWords = tooLarge ? copy('tooLargeDescription', {
        size: formatHappierDataBytes(failed.sizeBytes!, { kind: 'storage', locale }),
        limit: formatHappierDataBytes(HARD_OPENABLE_CONTENT_MAX_BYTES_V1, { kind: 'storage', locale }),
    }) : null;
    const failure = tooLargeWords ? <OfficeShut format={file.format} badge="arrows-down-up" testID="document-preview-tooLarge" title={copy('tooLarge')} words={tooLargeWords} />
        : password ? <OfficeShut format={file.format} badge="lock" testID="office-unavailable" title={copy('officePage.password')} words={copy('officePage.withoutPassword')} />
        : failed ? <ErrorState kind="unavailable" accessibilitySemantics="status" testID="office-unavailable"
        title={copy(unsupported ? 'unsupported' : 'unavailable')}
        description={copy(unsupported ? 'handoff' : 'retryOrMenu')}
        onRetry={unsupported ? undefined : () => { void office.checkReview(); }} />
        // Neither the viewer nor the simple view shows this file, and nothing reads it any more.
        : viewer.status === 'failed' && content.status === 'ready' && !content.preview ? <ErrorState kind="unavailable" accessibilitySemantics="status"
            testID="office-viewer-failed" title={copy('unavailable')} description={copy('retryOrMenu')} onRetry={office.startViewer} /> : null;
    const { target } = context.surface;
    const checkout = (target.kind === 'session' ? target.project : target.kind === 'project' ? target : undefined)?.checkout;
    const choice = choosing && choosing === picturePointed && !computerAway ? <OfficePictureChoice
        files={file.source?.kind === 'workspaceFile' || file.source?.kind === 'artifact' && !reviewReadiness.pending && reviewReadiness.ready !== false}
        folder={checkout?.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? null} above={!narrow && seat !== undefined && container !== null && Number(seat.top) + CHOICE_ROOM > container.clientHeight}
        onClose={closeChoice} onDevice={picture => { closeChoice(); void pictures.fromDevice(choosing.place, picture); }}
        onFiles={() => { closeChoice(); void pictures.fromFiles(choosing.place); }} /> : null;
    return <div className="office-page" data-testid="office-page" data-format={file.format} data-theme={colorScheme} data-viewer={viewer.status}
        data-previous-picture-may-remain={office.previousPictureMayRemain}
        style={parts?.shape ? { '--office-slide-shape': parts.shape } as CSSProperties : undefined}>
        <OfficeTypingNotice state={typed} sheet={parts?.labels[parts.current]} />
        {ready && ((!deck && parts && parts.labels.length > 0) || localTyping) ? <div className="office-top">
            {ready && !deck && parts && parts.labels.length > 0 ? <OfficeParts labels={parts.labels} current={parts.current} onShow={index => { void office.showPart(index); }} /> : null}
            {localTyping ? <OfficeTypingActions {...localTyping} narrow={narrow} /> : null}
        </div> : null}
        {findingWorkbook && find?.kind === 'workbook' && !editing
            ? <OfficeWorkbookFindBar key={content.status === 'ready' ? content.sha256 : undefined} find={find} onClose={() => setFindingWorkbook(false)} /> : null}
        <div className="office-document" data-slide={deck ? true : undefined}>
            {/* The viewer starts behind today's preview and takes its place in one step. */}
            <div ref={setContainer} className="office-viewer" data-ready={ready || undefined} aria-hidden={!ready} />
            {failure ?? (ready ? null : content.status !== 'ready' || !content.preview
                ? <LoadingState title={copy('reading')} testID="document-preview-loading" />
                : <div className="office-quick"><DocumentPreviewContents preview={content.preview} format={file.format}
                    DocumentPage={HostedOfficeQuickDocument} signal={context.signal} /></div>)}
            {ready && file.format !== 'xlsx' && framed && (!editing || narrow) && !fieldInPlace ? <OfficeParagraphFrame rects={framed.rects} kind={framed.kind} /> : null}
            {/* While somebody reads what others wrote here, the bar waits. */}
            {remarks ? <div className="office-selection-place" style={remarksSeat} data-floating={remarksSeat ? true : undefined}>
                <OfficeRemarksMenu pressed={remarks} menu={wordMenu} locale={locale} onClose={office.closeRemarks} />
            </div> : null}
            <div className="office-selection-place" style={seat} data-floating={seat ? true : undefined} hidden={remarks !== null}>
                {choice && narrow ? choice
                    : wording && wording === picturePointed && !review && !computerAway ? <OfficePictureWords read={() => pictures.description(wording.place)}
                        onSave={text => pictures.describe(wording.place, text)} onClose={() => setWording(null)} /> : <OfficeSelectionBar place={ready && pointed && !editing ? officePlaceWords(copy, narrow ? briefly(pointed.place) : pointed.place, pointed.kind, pointed.paragraph) : null} adding={current?.adding ?? false}
                    actions={picturePointed ? review || computerAway || file.readOnlySnapshot ? [] : pictureActions : typed && typing && pointed && !pointed.readOnlyReason && !typesFromHead && !severalCells ? [{ id: 'type', label: copy('typing.type'), testID: 'office-type', ...narrow && { presentation: 'glyph' },
                        renderIcon: (color, size) => <OfficeGlyph name="pencil" color={color} size={size} />,
                        onPress: () => { void typing.begin(pointed.place, officePlaceWords(copy, pointed.place, undefined, pointed.paragraph)); } }] : []}
                    status={fromLayout ?? pictureSaid ?? current?.status}
                    onAdd={computerAway || fromLayout || file.readOnlySnapshot || onePress ? undefined : () => { void add(); }} onCopy={!pointed || copyable === null && !copyPicture ? undefined : () => {
                        const copied = (key: 'officePage.copied' | 'officePage.notCopied') => () => setMessage({ of: pointed, adding: false, status: copy(key) });
                        void (copyPicture ? copyPicture(pointed.place) : context.hostApi.writeClipboard(copyable!)).then(copied('officePage.copied'), copied('officePage.notCopied'));
                    }} onDismiss={dismiss}>{choice}</OfficeSelectionBar>}
            </div>
            {typed && typing && pointed && fieldInPlace ? <OfficeTypingInPlace key={editingKey}
                typing={typing} state={typed} rect={pointed.look?.rect ?? around(pointed.rects)} look={pointed.look} onField={office.followField} /> : null}
        </div>
        {slideBefore === null ? null : pictureDelta ? <OfficePictureBefore key={`before:${(shownEntry ?? review?.change)?.changeId}`} picture={pictures.before}
            description={String(pictureDelta.after ?? '')} edited={pictureDelta.after !== pictureDelta.before}
            readOnly={computerAway || shownEntry !== undefined} onDescribe={text => pictures.describe(pictureDelta.place, text)} /> : <OfficeSlideTextBefore text={slideBefore} />}
        {deck ? <OfficeSlides parts={deck} version={content.status === 'ready' ? content.sha256 : ''} onShow={index => { void office.showPart(index); }} /> : null}
        {office.unshown && !failure ? <div className="office-note"><HappierBodyEdgeContext.Provider value><ErrorState layout="line" kind="unavailable" accessibilitySemantics="status" testID="office-newer-not-shown"
            title={copy('officePage.newerNotShown')} onRetry={() => { void office.checkReview(); }} /></HappierBodyEdgeContext.Provider></div> : null}
        {viewer.status === 'failed' && !failure ? <div className="office-note"><HappierBodyEdgeContext.Provider value><ErrorState layout="line" kind="unavailable" accessibilitySemantics="status" testID="office-viewer-failed"
            title={copy(viewer.code === 'office_viewer_slow' ? 'officePage.viewerSlow' : 'officePage.quickView')} onRetry={office.startViewer} /></HappierBodyEdgeContext.Provider></div>
            : fontSubstitutions.length > 0 ? <p className="office-note" data-testid="office-missing-fonts">{file.format === 'docx' ? <OfficeGlyph name="info" size={16} /> : null}<span>{fontSubstitutions.length === 1
                ? copy('officePage.fontShown', { font: fontSubstitutions[0]!.wanted, shown: fontSubstitutions[0]!.shown })
                : copy('officePage.fonts', { fonts: new Intl.ListFormat(locale).format(fontSubstitutions.map(font => font.wanted)) })}</span></p>
            : missingFonts.length > 0 ? <p className="office-note" data-testid="office-missing-fonts">{file.format === 'docx' ? <OfficeGlyph name="info" size={16} /> : null}<span>{missingFonts.length === 1
                ? copy('officePage.font', { font: missingFonts[0]! })
                : copy('officePage.fonts', { fonts: new Intl.ListFormat(locale).format(missingFonts) })}</span></p> : null}
        {typing && hasTypingSeat(typed) ? <OfficeTypingSeat typing={typing} state={typed} narrow={narrow} localControls={narrow || !hostedHead} inPlace={file.format === 'docx'} onField={office.followField} slide={deck?.current} /> : null}
        <div role="status" className="office-said">{said ? <p key={said.turn} className="office-done" data-testid={said.kept ? 'office-kept' : 'office-said'} data-kept={said.kept} data-stays={said.stays || undefined}
            onAnimationEnd={() => { if (!said.stays) setSaid(null); }}>{said.text}</p> : null}</div>
        {/* A kept file's own page says it beside Download. */}
        {office.previousPictureMayRemain && !pictureDelta && file.source?.kind !== 'artifact' ? <p className="office-note" data-testid="office-previous-picture">{copy('officePage.mayRemain')}</p> : null}
        {/* The card of a change says it too, where the change can no longer be undone. */}
        {changedSince && review?.state !== 'changed' ? <p role="status" className="office-note" data-testid="office-changed-since-edit">{copy('officePage.changedSinceEdit')}</p> : null}
        {outcome ? <OfficeAnswerLeft outcome={outcome} busy={several.settling !== null} readOnly={office.reviewReadOnly} problem={notOpened(several.problem)}
            onOpen={several.openLeft} onLeave={() => { answered.current = null; several.leave(); }} onAgain={() => settleAll(outcome.kind, several.again)} />
            : review?.refusal ? <p role="status" className="office-note">{review.refusal}</p>
            : review ? <OfficeChangeCard answer={answer && { entries: answer.entries, index: answer.index, where, problem: notOpened(several.problem) }} readOnly={office.reviewReadOnly} key={review.change?.changeId} review={pictures.busy ? { ...review, busy: 'picture' } : review}
            notes={[...answer?.unread ? [officeUnreadWords(copy, answer.unread)] : [], ...paragraph ? [
                ...notices.includes('table_of_contents_present') ? [copy('word.contents')]
                    : !answer && review.change?.changes.length === 1 && !earlierInCopy ? [copy('officePage.restAsWas')] : [],
                ...office.earlierVersionGone ? [copy('word.noUndo')] : [],
                ...keptFrom ? [copy(earlierInCopy ? 'word.keepReturnsAll' : 'word.keepReturns')] : [],
            ] : pictureDelta ? [
                ...pictureDelta.part === 'picture' ? [copy('officePage.croppedSame')] : [],
                ...office.previousPictureMayRemain ? [{ code: 'previousPictureMayRemain' as const, text: stillOn.length === 0 ? copy('officePage.mayRemain')
                    : copy(stillOn.length === 1 ? 'officePage.stillOnSlide' : 'officePage.stillOnSlides', { slides: new Intl.ListFormat(locale).format(stillOn.map(String)) }) }] : [],
                ...notices.includes('pictureEffectsRemoved') ? [copy('officePage.effectsGone')] : [],
            ] : newSlideText && !earlierInCopy ? [copy('officePage.otherSlidesAsWere')] : []]}
            head={answer && standing && !answer.drawn ? officeChangeWords(copy, standing) : paragraph ? paragraphNamed ? copy('officePage.paragraphNew', { paragraph: paragraphNamed }) : copy('officePage.newWords') : pictureDelta ? copy(pictureDelta.part === 'picture' ? 'officePage.anotherPicture' : 'officePage.pictureShows')
                : newSlideText ? copy('officePage.textIsNew') : deck && delta?.place.format === 'pptx' ? copy('officePage.newText', { number: delta.place.slide + 1 }) : undefined}
            onPrevious={() => { if (answer) several.show(answer.index - 1); else void office.previousChange(); }} onNext={() => { if (answer) several.show(answer.index + 1); else void office.nextChange(); }}
            onChoose={index => { if (answer) several.show(index); else void office.showChange(index); }}
            onList={several.readAllWords}
            onShow={() => { const delta = review.change?.changes[review.index]; if (delta) void office.goTo(delta.place); }}
            onUndo={() => { if (answer) { settleAll('undo', () => several.settle('undo')); return; } answered.current = 'undo'; void office.undo(); }} onKeep={() => { if (answer) { settleAll('keep', () => several.settle('keep')); return; } answered.current = review.state === 'prepared' ? 'keep' : null; void office.keep(); }}
            onApplyAgain={() => { void office.applyAgain(); }} onCheckAgain={() => { void office.checkReview(); }} /> : null}
    </div>;
}

/** What the hosted entry mounts: the page inside Happier's own provider, theme and words. */
export const officeSurface = (props: Omit<OfficePageProps, 'context'>) => defineUiSurface(context => <OfficePage context={context} {...props} />);
