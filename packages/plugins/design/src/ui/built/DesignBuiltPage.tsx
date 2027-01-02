import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { HappierPictureComparison, resolveHappierTypeScale, type HappierPictureComparisonSide, type HappierPictureComparisonView } from '@happier-dev/plugin-ui/components';

import { designBuildPictureFailureText, errorMessage } from '../designMessages.js';
import { formatDesignDay } from '../designIntlCache.js';
import { say } from '../designText.js';
import { DESIGN_COMPARISON_COLORS } from '../editor/designCollaboration.js';
import { Segmented } from '../editor/designEffectControls.js';
import { DesignIcon } from '../editor/designIcons.js';
import { designBuiltBy, designBuiltName, designBuiltTime } from './DesignBuiltSwitch.js';
import {
    designBuiltLook, designBuiltMark, designBuiltSeen, designDrawingLook, designDrawingPlace,
    type DesignBuiltAudience, type DesignBuiltSide, type DesignBuiltControls, type DesignBuiltDrawing, type DesignBuiltObservation, type DesignBuiltOpened, type DesignBuiltPair, type DesignBuiltPicture,
} from './designBuiltView.js';

const FAILED = () => say('plugins.design.built.failed', 'That didn’t work. Try again.');
const VIEWS = () => [['side', say('plugins.design.ui.sideBySide', 'Side by side'), 'split'], ['slider', say('plugins.design.ui.slider', 'Slider'), 'slider']] as const;

type PageProps = Readonly<{
    controls: DesignBuiltControls;
    number: number | undefined;
    onNumber: (number: number) => void;
    /** The size to open at, from a link to one picture. */
    viewId?: string;
    frameId?: string;
    followNewest: boolean;
    onPictureTarget?: (target: Readonly<{ number: number; viewId: string }> | undefined) => void;
    /** The design's version now. */
    designVersion: number;
    /** The design as it is today, drawn in the frame of one pair; nothing when that screen is gone. */
    drawToday: (pair: DesignBuiltPair) => Readonly<{ size: DesignBuiltPicture; picture: ReactNode }> | null;
    placement: 'page' | 'phone';
    /** The person asked for this version to go, in the list of versions. */
    deleting: boolean;
    onDeletingChange: (deleting: boolean) => void;
    /** Says over the page what just happened. */
    onNotice?: (message: string) => void;
}>;

/** What stays as the person set it from one version to the next. */
type LookedAt = Pick<DesignBuiltPair, 'id' | 'frameId' | 'viewportId' | 'modeId'> & Readonly<{ number: number; link?: string }>;
type Looking = Readonly<{ pair?: LookedAt; view?: HappierPictureComparisonView }>;
const sameSize = (left: DesignBuiltPair, right: LookedAt) =>
    left.frameId === right.frameId && left.viewportId === right.viewportId && left.modeId === right.modeId;

/** What was built of the design, beside the design it was made from. */
export function DesignBuiltPage(props: PageProps) {
    const { controls, number } = props;
    const version = controls.versions.find((item) => item.number === number);
    const page = useRef<HTMLElement>(null);
    useLayoutEffect(() => { page.current?.focus({ preventScroll: true }); }, [number]);
    const [looking, setLooking] = useState<Looking>({});
    const [drawing, setDrawing] = useState(false);
    // An announced version only comes into view when following, and never under a drawing.
    const newest = controls.versions[0];
    const seen = useRef(newest?.number ?? 0);
    useEffect(() => {
        if (drawing || !newest) return;
        const previous = seen.current;
        seen.current = newest.number;
        if (newest.number <= previous) return;
        if (props.followNewest && number === previous) props.onNumber(newest.number);
        props.onNotice?.(newest.added && newest.by?.you ? say('plugins.design.built.yourPictureIs', 'Your picture is {built}', { built: designBuiltName(newest.number) })
            : say('plugins.design.built.isHere', '{built} is here', { built: designBuiltName(newest.number) }));
    }, [newest?.number, drawing]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new number, or the end of a drawing, moves the page
    return <section ref={page} className={`dce-propview dce-builtview ${props.placement}`} tabIndex={-1}
        aria-label={number === undefined ? say('plugins.design.built.built', 'Built') : designBuiltName(number)}
        // The canvas behind moves and deletes layers on the same keys.
        onKeyDown={(event) => event.stopPropagation()}>
        {version ? <BuiltVersion key={version.number} {...props} number={version.number} version={version} looking={looking} onLooking={setLooking} onDrawing={setDrawing} />
            : number !== undefined && number <= controls.lastNumber ? <Empty icon="trash" title={say('plugins.design.built.wasDeleted', '{built} was deleted', { built: designBuiltName(number) })}
                text={say('plugins.design.built.wasDeletedText', 'Its pictures are gone. The number isn’t used again, so no link leads to another one.')}>
                {controls.versions[0] ? <button type="button" className="dce-btn secondary" onClick={() => props.onNumber(controls.versions[0]!.number)}>{say('plugins.design.built.openNumber', 'Open {built}', { built: designBuiltName(controls.versions[0].number) })}</button> : null}
            </Empty>
                : <NothingBuilt {...props} />}
    </section>;
}

function Empty(props: Readonly<{ icon: 'split' | 'trash' | 'alert'; title: string; text: string; status?: string | null; children?: ReactNode }>) {
    return <div className="dce-builtempty">
        <span className="em"><DesignIcon name={props.icon} size={30} /></span>
        <h3>{props.title}</h3><p>{props.text}</p>
        <div className="ac">{props.children}</div>
        {props.status ? <p role="alert" className="er">{props.status}</p> : null}
    </div>;
}

/** One operation at a time; its failure stays on the page until the next one. */
function useOperation() {
    const [busy, setBusy] = useState<string | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const run = async (id: string, operation: () => Promise<unknown>) => {
        if (busy) return false;
        setBusy(id);
        setFailure(null);
        try {
            await operation();
            return true;
        } catch (error) {
            const words = id === 'add' ? await designBuildPictureFailureText(error) : errorMessage(error, FAILED());
            if (mounted.current) setFailure(words);
            return false;
        } finally {
            if (mounted.current) setBusy(null);
        }
    };
    return { busy, failure, run };
}

function AddPicture(props: Readonly<{ className: string; disabled?: boolean; onFile: (file: File) => void }>) {
    const input = useRef<HTMLInputElement>(null);
    return <>
        <button type="button" className={`dce-btn ${props.className}`} disabled={props.disabled} onClick={() => input.current?.click()}>{say('plugins.design.built.addPicture', 'Add a picture')}</button>
        <input ref={input} type="file" accept="image/*" hidden onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) props.onFile(file);
        }} />
    </>;
}

function NothingBuilt({ controls }: PageProps) {
    const { busy, failure, run } = useOperation();
    const { working } = controls;
    if (working) return <Empty icon="split" title={say('plugins.design.built.isBuilding', '{agent} is building it', { agent: working.agent })}
        text={say('plugins.design.built.isBuildingText', 'The first pictures come here as soon as the agent has looked at its own work.')}>
        {working.onOpen ? <button type="button" className="dce-btn secondary" onClick={working.onOpen}>{say('plugins.design.built.seeItWork', 'See it work')}</button> : null}
    </Empty>;
    return <Empty icon="split" status={failure} title={controls.missed?.title ?? say('plugins.design.built.nothingYet', 'Nothing built yet')}
        text={controls.missed?.reason ?? say('plugins.design.built.nothingYetText', 'An agent builds it in your project, looks at it and puts the pictures here, beside the design.')}>
        {controls.missed && controls.onTryAgain ? <button type="button" className="dce-btn primary" disabled={Boolean(busy)} onClick={() => void run('again', controls.onTryAgain!)}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button>
            : controls.onBuild ? <button type="button" className="dce-btn primary" disabled={Boolean(busy)} onClick={() => void run('build', controls.onBuild!)}>{say('plugins.design.built.buildThis', 'Build this')}</button> : null}
        {controls.canAddCurrentPicture && controls.onAddPicture ? <AddPicture className="secondary" disabled={Boolean(busy)} onFile={(file) => void run('add', () => controls.onAddPicture!(file, undefined))} /> : null}
    </Empty>;
}

type Pictures = Readonly<{ design?: string; built?: string; failed?: boolean }>;

/** The two pictures of the pair in view, and nothing else, are read. */
function usePictures(controls: DesignBuiltControls, number: number, pair: DesignBuiltPair | undefined): readonly [Pictures, () => void] {
    const read = useRef(new Map<string, Pictures>());
    const [, show] = useState(0);
    const [attempt, setAttempt] = useState(0);
    const { picture } = controls;
    const load = useRef({ picture, references: pair?.references });
    load.current = { picture, references: pair?.references };
    const id = pair?.id;
    const hasDesign = pair?.design !== undefined;
    const hasBuilt = pair?.built !== undefined;
    useEffect(() => {
        if (id === undefined || read.current.get(id)) return;
        const stop = new AbortController();
        const keep = (part: Pictures) => {
            if (stop.signal.aborted) return;
            read.current.set(id, { ...read.current.get(id), ...part });
            show((count) => count + 1);
        };
        const fetch = async (side: DesignBuiltSide) => {
            const { picture, references } = load.current;
            const reference = references?.[side];
            try {
                const address = await (reference ? picture(number, id, side, stop.signal, reference)
                    : picture(number, id, side, stop.signal));
                keep({ [side]: address });
            } catch { keep({ failed: true }); }
        };
        if (hasDesign) void fetch('design');
        if (hasBuilt) void fetch('built');
        return () => {
            stop.abort();
            const kept = read.current.get(id);
            if ((hasDesign && !kept?.design) || (hasBuilt && !kept?.built)) read.current.delete(id);
        };
    }, [number, id, hasDesign, hasBuilt, attempt]);
    return [id === undefined ? {} : read.current.get(id) ?? {}, () => { if (id !== undefined) read.current.delete(id); setAttempt((count) => count + 1); }];
}

/** “Two things”, the way a person says a small number. */
const things = (count: number) => count === 2 ? say('plugins.design.built.twoThings', 'Two things')
    : count === 3 ? say('plugins.design.built.threeThings', 'Three things')
        : count === 4 ? say('plugins.design.built.fourThings', 'Four things') : say('plugins.design.built.manyThings', '{count} things', { count });

/** “on 31 March”, “today at 14:05”, “just now”: how long ago the design was changed, inside a sentence. */
function changedWhen(at: number) {
    if (Date.now() - at < 120_000) return say('plugins.design.built.justNow', 'just now');
    return new Date(at).toDateString() === new Date().toDateString() ? designBuiltTime(at) : say('plugins.design.built.onDay', 'on {date}', { date: formatDesignDay(at) });
}

function BuiltVersion(props: PageProps & Readonly<{
    number: number; version: DesignBuiltControls['versions'][number];
    looking: Looking; onLooking: (looking: Looking) => void; onDrawing: (drawing: boolean) => void;
}>) {
    const { controls, version, number, looking } = props;
    const phone = props.placement === 'phone';
    const newest = controls.versions[0]!.number;
    const older = number < newest;
    const [opened, setOpened] = useState<DesignBuiltOpened | null>(null);
    const [unread, setUnread] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    // The owner hands out a new `open` when this version's answers changed.
    useEffect(() => {
        const stop = new AbortController();
        setUnread(null);
        controls.open(number, stop.signal).then((next) => { if (!stop.signal.aborted) setOpened(next); },
            (error: unknown) => { if (!stop.signal.aborted) setUnread(errorMessage(error, say('plugins.design.built.couldNotOpen', 'It couldn’t be opened.'))); });
        return () => stop.abort();
    }, [controls.open, number, attempt]); // eslint-disable-line react-hooks/exhaustive-deps -- `open` is the subscription's identity
    const repair = controls.working?.repair;
    const repairingObservationId = repair?.number === number ? repair.observationId : undefined;
    const observations = useMemo(() => (opened?.observations ?? []).flatMap((item): DesignBuiltObservation[] => {
        if (item.state === 'fine') return [];
        if (item.state === 'open' && item.rightSince === undefined && item.id === repairingObservationId) {
            return [{ ...item, state: 'repairing' }];
        }
        return [item];
    }), [opened, repairingObservationId]);
    const fine = opened?.observations.filter(({ state }) => state === 'fine') ?? [];
    const { onLooking, viewId: link } = props;
    const previous = looking.pair;
    const picked = previous?.number === number && previous.link === link ? previous.id : link;
    const pair = opened?.pairs.find(({ id }) => id === picked)
        ?? (props.frameId === undefined ? undefined : opened?.pairs.find(({ frameId }) => frameId === props.frameId))
        ?? (previous && opened?.pairs.find((item) => sameSize(item, previous)))
        ?? opened?.pairs.find(({ id }) => id === observations[0]?.viewId)
        ?? opened?.pairs[0];
    const lookAt = ({ id, frameId, viewportId, modeId }: DesignBuiltPair) =>
        onLooking({ ...looking, pair: { number, link, id, frameId, viewportId, modeId } });
    // The exact picture stays in this Built. Another Built starts at a comparable size.
    useEffect(() => {
        if (pair && (previous?.id !== pair.id || previous.number !== number || previous.link !== link)) lookAt(pair);
    }, [pair, previous, number, link]); // eslint-disable-line react-hooks/exhaustive-deps -- remember the selected picture
    // Small differences can't be seen in a whole page: a phone starts each size at its first one, and so does somebody's own picture.
    const startsAtFirst = phone || version.added === true;
    const [chosen, setChosen] = useState<string | null>();
    const selected = chosen === undefined && startsAtFirst ? observations.find((item) => designBuiltSeen(item, pair?.id)) : observations.find(({ id }) => id === chosen);
    const [view, setView] = useState<HappierPictureComparisonView | undefined>(phone ? undefined : looking.view);
    const showView = (next: HappierPictureComparisonView | undefined) => { setView(next); if (!phone) props.onLooking({ ...looking, view: next }); };
    const [pictures, readAgain] = usePictures(controls, number, pair);
    const [today, setToday] = useState(false);
    const [drawing, setDrawing] = useState(false);
    const [drawn, setDrawn] = useState<DesignBuiltDrawing | null>(null);
    const drawButton = useRef<HTMLButtonElement>(null);
    const { onDrawing } = props;
    useEffect(() => { onDrawing(drawing); return () => onDrawing(false); }, [drawing, onDrawing]);
    const { busy, failure, run } = useOperation();
    const body = useRef<HTMLDivElement>(null);
    const [room, setRoom] = useState(584);
    useLayoutEffect(() => {
        const element = body.current;
        if (!element || typeof ResizeObserver !== 'function') return;
        const observer = new ResizeObserver(([entry]) => { if (entry) setRoom(entry.contentRect.height); });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const missed = !older ? controls.missed : undefined;
    const mayDecide = Boolean(controls.onFine || controls.onRepair || controls.onChangeDesign);
    const missing = Boolean(pair && (!pair.built || !pair.design));
    const own = pair?.built?.source?.kind === 'added';
    // The page may have been turned from a phone into a wide window since: only the divider is a choice in both, a wide page always has both pictures.
    const shown: HappierPictureComparisonView = view === 'slider' && !missing ? 'slider' : !phone ? 'side' : view === 'before' ? 'before' : 'after';
    const changed = version.designVersion !== undefined && version.designVersion !== props.designVersion;
    const stopDrawing = () => { setDrawing(false); setDrawn(null); drawButton.current?.focus({ preventScroll: true }); };
    // Nothing is picked: each width starts at what it opens with. All of a picture somebody added stays.
    const unpicked = phone || !version.added ? undefined : null;
    const pickSize = (next: DesignBuiltPair) => { lookAt(next); setChosen(unpicked); setDrawn(null); };
    const choose = (item: DesignBuiltObservation) => {
        setChosen(selected?.id === item.id ? null : item.id);
        const home = opened?.pairs.find(({ id }) => id === item.viewId);
        if (home && !designBuiltSeen(item, pair?.id)) lookAt(home);
        setDrawing(false);
        setDrawn(null);
        if (view === 'before') setView(undefined);
    };
    const { onAddPicture } = controls;
    const { onPictureTarget } = props;
    const pictureViewId = onAddPicture && pair?.design ? pair.id : undefined;
    useLayoutEffect(() => {
        onPictureTarget?.(pictureViewId === undefined ? undefined : { number, viewId: pictureViewId });
        return () => onPictureTarget?.(undefined);
    }, [number, onPictureTarget, pictureViewId]);
    const addPicture = onAddPicture && pictureViewId !== undefined ? (file: File) => void run('add', async () => {
        await onAddPicture(file, { number, viewId: pictureViewId });
    }) : undefined;

    const count = observations.length;
    // After a failed look only a repair that was under way waits for a look. All other marks are left.
    const left = observations.filter(({ state }) => state !== 'repaired').length;
    const unseen = !count && (pair?.missing?.design || pair?.missing?.built);
    // Nobody compared a picture that a person only added, so nothing is said about it.
    const heading = !opened || version.added && !count && !fine.length ? designBuiltName(number)
        : !older && count && !left ? count === 1 ? say('plugins.design.built.1Repaired', 'One thing is repaired, not looked at yet') : say('plugins.design.built.manyRepaired', '{things} are repaired, not looked at yet', { things: things(count), count })
            : count && older ? count === 1 ? say('plugins.design.built.1Different', 'One thing was different') : say('plugins.design.built.manyDifferent', '{things} were different', { things: things(count), count })
                : count && observations.every(({ state }) => state === 'repairing') ? count === 1 ? say('plugins.design.built.1Repairing', 'One thing is being repaired') : say('plugins.design.built.manyRepairing', '{things} are being repaired', { things: things(count), count })
                    : count ? left === 1 ? say('plugins.design.built.1Left', 'One thing is left') : say('plugins.design.built.manyLeft', '{things} are left', { things: things(left), count: left })
                        : unseen ? say('plugins.design.built.notSeen', 'Not seen')
                            : fine.length ? say('plugins.design.built.asYouWanted', 'As you wanted it') : say('plugins.design.built.looksLikeIt', 'Looks like the design');
    const sizes = opened && opened.pairs.length > 1 && pair ? <Segmented name={say('plugins.design.built.size', 'Size')} value={pair.id}
        options={opened.pairs.map((item) => [item.id, item.label, phone ? undefined : item.screen.width < 700 ? 'phone' : 'desktop'] as const)}
        onPick={(id) => pickSize(opened.pairs.find((item) => item.id === id)!)} /> : null;

    const read = (address: string | undefined) => address ? { picture: address } : { placeholder: <div className="dce-builtwait" role={pictures.failed ? 'alert' : 'status'}>
        {pictures.failed ? <>
            <b>{say('plugins.design.built.pictureUnread', 'The picture couldn’t be read')}</b>
            <button type="button" className="dce-btn secondary" onClick={readAgain}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button>
        </> : say('plugins.design.built.readingPicture', 'Opening the picture…')}
    </div> };
    const nothing = (why: string | undefined, children?: ReactNode) => <div className="dce-builtwait" role="group" aria-label={say('plugins.design.built.noPictureOfSize', 'No picture of this size yet')}>
        <span className="em"><DesignIcon name="look" size={22} /></span>
        <b>{say('plugins.design.built.noPictureOfSize', 'No picture of this size yet')}</b>
        {why ? <span>{why}</span> : null}
        {children ? <span className="ac">{children}</span> : null}
    </div>;
    const now = pair && today ? props.drawToday(pair) : null;
    // A comment keeps its place on the design, whichever picture it was drawn on.
    const commentPins = (of: DesignBuiltPair) => opened?.comments?.filter((comment) => comment.viewId === of.id)
        .map((pin) => <span key={pin.id} className={`dce-builtpin${pin.cleared ? ' off' : ''}`} role="img"
            aria-label={pin.cleared ? say('plugins.design.built.clearedCommentPin', 'Cleared comment: {text}', { text: pin.text }) : say('plugins.design.built.commentPin', 'Comment: {text}', { text: pin.text })}
            style={{ left: `${(pin.place.x + pin.place.width / 2) * 100}%`, top: `${(pin.place.y + pin.place.height / 2) * 100}%` }}><DesignIcon name="said" size={13} /></span>);
    const designSide = (of: DesignBuiltPair): HappierPictureComparisonSide => {
        const { width, height } = of.design ?? of.screen;
        const of_ = today ? props.designVersion : version.designVersion;
        const revision = of_ === undefined ? undefined : say('plugins.design.ui.revision', 'version {revision}', { revision: of_ });
        return {
            label: say('plugins.design.built.design', 'Design'),
            detail: !of.design && !today ? say('plugins.design.built.noPicture', 'no picture yet') : revision === undefined ? undefined
                : today ? say('plugins.design.built.versionToday', '{version}, as it is today', { version: revision })
                    : changed ? say('plugins.design.built.versionBuiltFrom', '{version}, the one it was built from', { version: revision }) : revision,
            ...(phone && shown !== 'slider' ? { caption: null } : {}),
            size: now?.size ?? { width, height, screen: width * of.screen.height / of.screen.width },
            ...(today ? { picture: { draw: () => now?.picture ?? <div className="dce-builtwait">{say('plugins.design.built.screenGone', 'This screen isn’t in the design any more.')}</div> } } : of.design ? read(pictures.design)
                : { placeholder: nothing(of.missing?.design) }),
            overlay: today ? undefined : commentPins(of),
        };
    };
    const builtSide = (of: DesignBuiltPair): HappierPictureComparisonSide => {
        const { built } = of;
        const label = designBuiltName(number);
        const caption = phone && shown !== 'slider' ? { caption: null } : {};
        if (!built) return { label, detail: say('plugins.design.built.noPicture', 'no picture yet'), size: of.screen, ...caption,
            placeholder: nothing(of.missing?.built ?? (version.added ? say('plugins.design.built.addedFromPhone', 'You added one from a phone.') : undefined),
                addPicture ? <AddPicture className="secondary" disabled={Boolean(busy)} onFile={addPicture} /> : null) };
        const { source } = built;
        const name = source?.name;
        const drawings = drawn ? [drawn] : drawing ? [] : observations.flatMap(({ viewId, drawing: lines }) => viewId === of.id && lines ? [lines] : []);
        return {
            label, ...caption,
            detail: !source ? undefined : source.kind === 'browser' ? say('plugins.design.built.inTheBrowser', 'in the Browser')
                : own ? name ? say('plugins.design.built.yourPictureFrom', 'your picture, {name}', { name }) : version.by?.you ? say('plugins.design.built.yourPicture', 'your picture') : say('plugins.design.built.addedPicture', 'added picture')
                    : source.kind === 'simulator' ? name ? say('plugins.design.built.inNamedSimulator', 'in the {name} Simulator', { name }) : say('plugins.design.built.inTheSimulator', 'in the Simulator')
                        : say('plugins.design.built.inItsWindow', 'in the app’s own window'),
            size: { width: built.width, height: built.height, top: built.top },
            ...(own ? { apart: true } : {}),
            ...read(pictures.built),
            ...(built.wholePage ? {} : { uncovered: say('plugins.design.built.notSeen', 'Not seen') }),
            ...(drawing ? { ring: DESIGN_COMPARISON_COLORS.mark } : {}),
            ...(pictures.built && (drawing || drawings.length) ? { overlay: <DrawingLayer drawings={drawings} active={drawing && !busy} width={of.screen.width} height={of.screen.width * built.height / built.width}
                onStart={() => setDrawn(null)} onLine={(line) => setDrawn([line])} onWhole={() => setDrawn([])} /> } : {}),
        };
    };
    const seen = selected && pair ? designBuiltSeen(selected, pair.id) : undefined;
    const screen = now?.size ?? pair?.screen;
    const natural = screen ? screen.width / screen.height : 1;
    const lookShape = Math.max(natural, phone ? 1 : 0.8);
    const look = drawn ? drawn.length && pair?.built ? designDrawingLook(drawn, pair.built) : undefined : seen && pair ? designBuiltLook(seen, pair, lookShape) : undefined;
    const looks = !look ? {} : own ? { before: seen?.designLook, after: look } : { before: look, after: look };
    const canDraw = Boolean(controls.prepareSay && pair?.built && !own && !missed);
    // Under the pictures stays room for the first difference and its answers, and above them for a note.
    const tall = Math.min(640, Math.max(340, room - (missed || drawn && older ? 244 : 164)));
    const comments = opened?.comments?.filter(({ viewId }) => viewId === pair?.id) ?? [];
    const agent = controls.working?.agent ?? version.by?.name;
    const repairing = !missed && Boolean(controls.working || observations.some(({ state }) => state === 'repairing'));
    const changedBy = controls.designChanged;
    // It is looked at beside the version it was built from.
    const lookAgain = fine.length && controls.onFine ? <button type="button" className="dce-btn ghost" disabled={Boolean(busy)} onClick={() => void run('look', async () => {
        for (const { id } of fine) await controls.onFine!(number, id, false);
        setToday(false);
    })}>{say('plugins.design.built.lookAgain', 'Look again')}</button> : null;
    const status = failure && !drawn ? <span className="st warn" role="alert"><DesignIcon name="alert" size={15} />{failure}</span>
        : repairing ? <><span className="st" role="status"><i className="dce-spin" />{controls.working?.anew ? say('plugins.design.built.isBuilding', '{agent} is building it', { agent: controls.working.agent }) : agent ? say('plugins.design.built.isRepairing', '{agent} is repairing it', { agent }) : say('plugins.design.built.repairing', 'Being repaired')}</span>
            {controls.working?.onOpen ? <button type="button" className="dce-btn ghost" onClick={controls.working.onOpen}>{say('plugins.design.built.seeItWork', 'See it work')}</button> : null}</>
            : changed && !older ? <><span className="st"><DesignIcon name="clock" size={15} />{!changedBy ? say('plugins.design.built.designChanged', 'The design has changed since')
                : changedBy.by?.you ? say('plugins.design.built.youChangedDesign', 'You changed the design {when}', { when: changedWhen(changedBy.at) })
                    : changedBy.by ? say('plugins.design.built.someoneChangedDesign', '{name} changed the design {when}', { name: changedBy.by.name, when: changedWhen(changedBy.at) })
                        : say('plugins.design.built.designChangedWhen', 'The design was changed {when}', { when: changedWhen(changedBy.at) })}</span>
                {pair ? <button type="button" className="dce-btn ghost" onClick={() => setToday(!today)}>{today ? say('plugins.design.built.builtFrom', 'The one it was built from') : say('plugins.design.built.seeToday', 'See today’s design')}</button> : null}{lookAgain}</>
                : fine.length ? <><span className="st"><DesignIcon name="check" size={15} />{fine.length === 1 ? say('plugins.design.built.1Fine', 'One thing is fine as built') : say('plugins.design.built.manyFine', '{things} are fine as built', { things: things(fine.length), count: fine.length })}</span>
                    {lookAgain}</>
                    : opened && controls.onlyLook ? <span className="st">{say('plugins.design.built.onlyEditors', 'Only people who can edit this design decide.')}</span>
                        : older ? <><span className="st">{say('plugins.design.built.newerOne', 'There is a newer one')}</span><button type="button" className="dce-btn ghost" onClick={() => props.onNumber(newest)}>{designBuiltName(newest)}</button></>
                            : drawing && !drawn ? <span className="st" role="status">{say('plugins.design.built.drawAround', 'Draw around what you mean, on the built picture')}</span> : null;

    return <>
        <header className="dce-propbar">
            <div className="x"><b role="heading" aria-level={2}>{heading}</b><span>{unseen || <>{designBuiltName(number)} · {designBuiltBy(version)}</>}</span></div>
            {phone ? null : <>{sizes}<Segmented name={say('plugins.design.ui.compare', 'Compare')} value={shown === 'slider' ? 'slider' : 'side'} options={VIEWS()} onPick={(next) => { showView(next); setDrawing(false); setDrawn(null); }} /></>}
        </header>
        {phone && pair ? <div className="dce-builtsizes">{sizes}<span className="sp" />
            {missing ? null : <button type="button" className={`dce-ib${shown === 'slider' ? ' on' : ''}`} aria-pressed={shown === 'slider'} aria-label={shown === 'slider' ? say('plugins.design.built.oneAtATime', 'One at a time') : say('plugins.design.built.oneOverTheOther', 'One over the other')}
                onClick={() => {
                    showView(shown === 'slider' ? 'after' : 'slider');
                    // One over the other shows all of it first.
                    if (shown !== 'slider') setChosen(null);
                    setDrawing(false); setDrawn(null);
                }}><DesignIcon name="slider" size={17} /></button>}
        </div> : null}
        <div ref={body} className="dce-propbody">
            {props.deleting && controls.onDelete ? <Note icon="trash" role="alertdialog" title={say('plugins.design.built.deleteQuestion', 'Delete {built}?', { built: designBuiltName(number) })}
                text={say('plugins.design.built.deleteText', 'Its pictures and what was said about it go for everybody who can open this design. Your project isn’t touched.')}>
                <button type="button" className="dce-btn ghost" disabled={Boolean(busy)} onClick={() => props.onDeletingChange(false)}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
                <button type="button" className="dce-btn secondary danger" autoFocus disabled={Boolean(busy)} onClick={() => void run('delete', async () => { await controls.onDelete!(number); props.onDeletingChange(false); })}>{say('plugins.design.built.deleteIt', 'Delete {built}', { built: designBuiltName(number) })}</button>
            </Note> : null}
            {missed ? <Note icon="note" role="status" title={missed.title} text={missed.reason}>
                {addPicture ? <AddPicture className="ghost" disabled={Boolean(busy)} onFile={addPicture} /> : null}
                {controls.onTryAgain ? <button type="button" className="dce-btn primary" disabled={Boolean(busy)} onClick={() => void run('again', controls.onTryAgain!)}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button> : null}
            </Note> : null}
            {opened?.answersMissing && observations.length && !drawn ? <Note icon="note" role="status" text={say('plugins.design.built.answersMissing', 'Answers from other versions could not all be read. Something accepted or repaired may show as open.')} /> : null}
            {unread && !opened ? <Empty icon="alert" title={say('plugins.design.built.couldNotOpenIt', '{built} couldn’t be opened', { built: designBuiltName(number) })} text={unread}>
                <button type="button" className="dce-btn secondary" onClick={() => setAttempt((value) => value + 1)}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button>
            </Empty> : null}
            {pair ? <div className={`dce-builtpair${shown === 'slider' ? ' over' : ''}`}>
                <HappierPictureComparison testID="design-built" view={shown} colors={DESIGN_COMPARISON_COLORS}
                    before={{ ...designSide(pair), look: looks.before }} after={{ ...builtSide(pair), look: looks.after }}
                    marks={!pair.built || today && shown === 'before' ? [] : observations.flatMap((item, index) => {
                        const here = designBuiltSeen(item, pair.id);
                        const at = here && designBuiltMark(here);
                        return at ? [{ id: item.id, label: String(index + 1), accessibilityLabel: `${index + 1}: ${item.text}`, at, quiet: item.state !== 'open' && item.rightSince === undefined }] : [];
                    })}
                    selectedMarkId={selected?.id} marksQuiet={drawing} onMarkPress={(id) => { const item = observations.find((observation) => observation.id === id); if (item) choose(item); }}
                    narrowestLook={0.8} narrowestFrame={phone ? 1 : own ? 0.8 : undefined}
                    maxHeight={phone ? undefined : shown === 'slider' ? room - 154 : natural < 1 ? tall : undefined}
                    sliderLabel={say('plugins.design.built.compareWith', 'Compare the design and {built}', { built: designBuiltName(number) })} />
                {phone && shown !== 'slider' && !drawing && !missing ? <button type="button" className="dce-flt dce-builtflip" onClick={() => setView(shown === 'before' ? 'after' : 'before')}>
                    <DesignIcon name="split" size={15} />{shown === 'before' ? designBuiltName(number) : say('plugins.design.built.design', 'Design')}</button> : null}
            </div> : !unread ? <div className="dce-builtwait" role="status">{say('plugins.design.built.opening', 'Opening {built}…', { built: designBuiltName(number) })}</div> : null}
            {drawn && pair ? <SayIt part={drawn.length ? controls.partAt?.(pair, designDrawingPlace(drawn)) : undefined} audiences={controls.audiences ?? ['agent', 'design']} busy={busy === 'say'} failure={failure}
                older={older ? { number, next: newest + 1, newest } : undefined} onClose={() => setDrawn(null)}
                onPrepare={(text, to) => controls.prepareSay!(number, { viewId: pair.id, drawing: drawn, place: designDrawingPlace(drawn), text, to })}
                onSend={(post, to) => run('say', post).then((sent) => {
                    if (!sent) return;
                    stopDrawing();
                    if (to === 'design') props.onNotice?.(say('plugins.design.built.commentIsThere', 'Your comment is on the design'));
                })} />
                : count || comments.length ? <ul className="dce-builtleft">
                    {observations.map((item, index) => {
                        const on = selected?.id === item.id;
                        const elsewhere = pair && !designBuiltSeen(item, pair.id) ? opened?.pairs.find(({ id }) => id === item.viewId)?.label : undefined;
                        const act = (id: string, operation: (() => Promise<void>) | undefined, text: string, className: string) => operation
                            ? <button key={id} type="button" className={`dce-btn ${className}`} disabled={Boolean(busy)} aria-busy={busy === `${id}:${item.id}`} onClick={() => void run(`${id}:${item.id}`, operation)}>
                                {id === 'repair' && busy === `repair:${item.id}` ? <i className="dce-spin" aria-hidden="true" /> : null}{text}
                            </button> : null;
                        return <li key={item.id} className={on ? 'on' : ''}>
                            <button type="button" className="chg" aria-pressed={on} onClick={() => choose(item)}>
                                <span className="num">{index + 1}</span><span><b>{item.text}</b>{item.reason ? <em>{item.reason}</em> : null}
                                    {item.fineBefore ? <em>{say('plugins.design.built.fineBefore', 'It was fine in {built}. It looks different now.', { built: designBuiltName(item.fineBefore.number) })}{item.fineBefore.note ? ` ${item.fineBefore.note}` : ''}</em> : null}
                                    {item.words ? <em>{say('plugins.design.built.youDrewOnIt', 'You drew on it: “{words}”', { words: item.words })}</em> : null}
                                    {elsewhere ? <em>{elsewhere}</em> : null}</span>
                            </button>
                            {older ? item.rightSince !== undefined ? <span className="rpn"><DesignIcon name="check" size={15} />{say('plugins.design.built.rightSince', 'Right since {built}', { built: designBuiltName(item.rightSince) })}</span>
                                : item.state === 'repairing' ? <span className="rpn"><i className="dce-spin" />{say('plugins.design.built.repairingInNewest', 'Being repaired in the newest, {built}', { built: designBuiltName(newest) })}</span> : null
                                : item.state === 'repairing' || item.state === 'repaired' ? <span className="rpn">{item.state === 'repaired' ? say('plugins.design.built.repairedNotLooked', 'Repaired, not looked at yet')
                                    : <><i className="dce-spin" />{say('plugins.design.built.repairing', 'Being repaired')}</>}</span>
                                    : mayDecide && (!phone || on) ? <span className="ac">
                                        {act('repair', controls.onRepair && (() => controls.onRepair!(number, item.id)), say('plugins.design.built.repair', 'Repair'), 'secondary')}
                                        {act('fine', controls.onFine && (async () => { await controls.onFine!(number, item.id, true); setChosen(unpicked); }), say('plugins.design.built.fineSo', 'It’s fine so'), 'ghost')}
                                        {act('change', controls.onChangeDesign && (() => controls.onChangeDesign!(number, item.id)), say('plugins.design.built.changeTheDesign', 'Change the design'), 'ghost')}
                                    </span> : null}
                        </li>;
                    })}
                    {comments.map((comment) => <li key={comment.id} className={comment.cleared ? 'said off' : 'said'}>
                        <span className="chg"><span className="num cm"><DesignIcon name="said" size={11} /></span><span><b>{comment.text}</b>
                            <em>{comment.cleared ? say('plugins.design.built.commentCleared', 'Cleared. Its place on the design stays.') : comment.mine ? say('plugins.design.built.yourComment', 'Your comment on the design') : say('plugins.design.built.aComment', 'A comment on the design')}</em></span></span>
                        {controls.onClearComment && comment.canClear ? <span className="ac"><button type="button" className="dce-btn ghost" disabled={Boolean(busy)} onClick={() => void run(`clear:${comment.id}`, () => controls.onClearComment!(comment.id, !comment.cleared))}>
                            {comment.cleared ? say('plugins.design.built.bringItBack', 'Bring it back') : say('plugins.design.ui.clear', 'Clear')}</button></span> : null}
                    </li>)}
                </ul> : null}
        </div>
        {phone && drawn ? null : <footer className="dce-propfoot">
            {status}
            <span className="sp" />
            {look && !drawn ? <button type="button" className="dce-btn ghost" onClick={() => setChosen(null)}>{say('plugins.design.built.seeAll', 'See all of it')}</button> : null}
            {canDraw ? <button ref={drawButton} type="button" className={`dce-btn draw ${drawing ? 'primary' : 'secondary'}`} aria-pressed={drawing} onClick={() => {
                if (drawing) return stopDrawing();
                setChosen(null);
                if (shown === 'slider' || shown === 'before') showView(undefined);
                setDrawing(true);
                body.current?.scrollTo?.({ top: 0 });
            }}><DesignIcon name="draw" size={15} />{say('plugins.design.built.drawOnIt', 'Draw on it')}</button> : null}
        </footer>}
    </>;
}

function Note(props: Readonly<{ icon: 'note' | 'trash'; role: 'status' | 'alertdialog'; title?: string; text: string; children?: ReactNode }>) {
    return <div className="dce-builtnote" role={props.role} aria-label={props.title}><DesignIcon name={props.icon} size={18} /><p>{props.title ? <b>{props.title}</b> : null}{props.text}</p>{props.children ? <div className="ac">{props.children}</div> : null}</div>;
}

/** What is drawn on the built picture, in shares of it, so it stays on its place when the picture moves. The pen is as wide as the picture is large. */
function DrawingLayer({ drawings, active, width, height, onStart, onLine, onWhole }: Readonly<{ drawings: readonly DesignBuiltDrawing[]; active: boolean; width: number; height: number;
    onStart: () => void; onLine: (line: DesignBuiltDrawing[number]) => void; onWhole: () => void }>) {
    const [live, setLive] = useState<DesignBuiltDrawing[number] | null>(null);
    const points = useRef<(readonly [number, number])[]>([]);
    const at = useCallback((event: React.PointerEvent<SVGSVGElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        const share = (value: number) => Math.min(1, Math.max(0, value));
        points.current = [...points.current, [share((event.clientX - box.left) / box.width), share((event.clientY - box.top) / box.height)]];
        setLive(points.current);
    }, []);
    const path = (line: DesignBuiltDrawing[number]) => line.map(([x, y], index) => `${index ? 'L' : 'M'}${x * width} ${y * height}`).join('');
    const end = () => {
        const place = designDrawingPlace([points.current]);
        // A press without a line around anything is no drawing.
        if (Math.max(place.width * width, place.height * height) >= 12) onLine(points.current);
        points.current = [];
        setLive(null);
    };
    return <svg className={`dce-builtink${active ? ' on' : ''}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
        {...(active ? {
            tabIndex: 0, role: 'button',
            'aria-label': say('plugins.design.built.drawOrWrite', 'Draw around what you mean, or press Enter to write about the whole picture'),
            onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onWhole(); } },
            onPointerDown: (event: React.PointerEvent<SVGSVGElement>) => { if (event.button) return; event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); points.current = []; onStart(); at(event); },
            onPointerMove: (event: React.PointerEvent<SVGSVGElement>) => { if (points.current.length) at(event); },
            onPointerUp: end,
            onPointerCancel: () => { points.current = []; setLive(null); },
        } : { 'aria-hidden': true })}>
        {[...drawings.flat(), ...(live ? [live] : [])].map((line, index) => <path key={index} d={path(line)} stroke={BUILT_PEN} />)}
    </svg>;
}

function SayIt(props: Readonly<{ part: string | undefined; audiences: readonly DesignBuiltAudience[]; busy: boolean; failure: string | null; older: Readonly<{ number: number; next: number; newest: number }> | undefined;
    onClose: () => void; onPrepare: (text: string, to: DesignBuiltAudience) => () => Promise<void>;
    onSend: (post: () => Promise<void>, to: DesignBuiltAudience) => Promise<void> }>) {
    const [draft, setDraft] = useState<{ text: string; to: DesignBuiltAudience; commentPost?: () => Promise<void> }>({
        text: '', to: props.audiences[0] ?? 'design',
    });
    const { text, to } = draft;
    const agent = to === 'agent';
    const title = props.part ?? say('plugins.design.built.whatYouMarked', 'What you marked');
    const send = () => {
        if (!text.trim() || props.busy) return;
        void props.onSend(async () => {
            const commentPost = agent ? undefined : draft.commentPost;
            const post = commentPost ?? props.onPrepare(text, to);
            // Retry an unchanged comment with its original Action input and identity.
            if (!agent && !commentPost) setDraft({ ...draft, commentPost: post });
            await post();
        }, to);
    };
    return <div className="dce-flt dce-builtsay" role="dialog" aria-label={title}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); props.onClose(); } }}>
        <header><DesignIcon name="draw" size={15} /><b>{title}</b><span className="sp" />
            <button type="button" className="dce-ib" aria-label={say('plugins.design.built.takeBack', 'Take the drawing back')} onClick={props.onClose}><DesignIcon name="x" size={18} /></button></header>
        {props.audiences.length > 1 ? <Segmented<DesignBuiltAudience> name={say('plugins.design.built.whoReads', 'Who reads it')} value={to} onPick={(next) => { if (to !== next) setDraft({ ...draft, to: next }); }}
            options={[['agent', say('plugins.design.ui.tellTheAgent', 'Tell the agent')], ['design', say('plugins.design.ui.commentOnDesign', 'Comment on design')]]} /> : null}
        <div className="compose">
            <textarea rows={1} autoFocus value={text} readOnly={props.busy} aria-label={say('plugins.design.ui.whatShouldChange', 'What should change?')}
                placeholder={agent ? say('plugins.design.ui.whatShouldChange', 'What should change?') : say('plugins.design.built.whatToSay', 'What do you want to say?')}
                onChange={(event) => setDraft({ text: event.target.value, to })}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
            <button type="button" className="dce-btn primary" disabled={!text.trim() || props.busy} aria-busy={props.busy} onClick={send}>{agent ? say('plugins.design.built.repair', 'Repair') : say('plugins.design.ui.comment', 'Comment')}</button>
        </div>
        {props.failure ? <p role="alert" className="er">{props.failure}</p>
            : !agent ? <p>{say('plugins.design.built.everybodyReads', 'Everybody who can open this design can read it.')}</p>
                : props.older ? <p>{say('plugins.design.built.markStays', 'Your mark stays on {built}. The repair goes into the newest, {newest}, and comes back as {next}.', {
                    built: designBuiltName(props.older.number), newest: designBuiltName(props.older.newest), next: designBuiltName(props.older.next) })}</p> : null}
    </div>;
}

/** What is drawn on a built picture, on every picture and in both themes. */
const BUILT_PEN = '#e0452f';
const BODY_TRACKING = resolveHappierTypeScale('body', 'web').letterSpacing;

export const DESIGN_BUILT_CSS = `
.dce-builtswitch{flex:none}
.dce-builtswitch button,.dce-builtview .dce-seg button,.dce-builtswitch button.on,.dce-builtview .dce-seg button.on{font-weight:var(--dce-medium)}
.dce-builtswitch .dce-crumbw{display:contents}
.dce-builtswitch button svg{color:var(--dce-text3)}
/* The edge the app draws around its own floating pieces (edge.default); plugins get only the fainter line. */
:is(.dce-builtview,.dce-touch[data-built],.dce-builtmenu){--dce-builtedge:color-mix(in srgb,var(--dce-text) 13%,transparent)}
/* What floats over the pictures: the lab's wide, light shadow. */
:is(.dce-builtsay,.dce-builtflip,.dce-flt.dce-builtmenu,.dce-sheet:has(.dce-builtlist)){box-shadow:0 0 0 1px var(--dce-builtedge),0 24px 90px rgba(0,0,0,.1),0 8px 30px rgba(0,0,0,.05)}
.dce[data-appearance=dark] :is(.dce-builtsay,.dce-builtflip,.dce-flt.dce-builtmenu,.dce-sheet:has(.dce-builtlist)){box-shadow:0 0 0 1px var(--dce-builtedge),0 24px 90px rgba(0,0,0,.22),0 8px 30px rgba(0,0,0,.12)}
.dce[data-appearance=dark] .dce-flt.dce-builtmenu{box-shadow:inset 0 1px 0 var(--dce-builtedge),0 0 0 1px var(--dce-builtedge),0 24px 90px rgba(0,0,0,.22),0 8px 30px rgba(0,0,0,.12)}
.dce-builtmenu{min-width:270px;margin-top:2px;padding:5px}
.dce-builtlist{display:flex;flex-direction:column}
.dce-builtlist .dce-mi2{height:auto;min-height:44px;padding:7px 9px;align-items:center;white-space:normal;justify-content:flex-start;color:var(--dce-text);background:none;box-shadow:none;flex:none}
.dce-builtlist .dce-mi2:hover{background:var(--dce-row-sel)}
.dce-builtlist .dce-mit{flex:1}
.dce-builtlist .dce-builtversion .dce-mit span{contain:inline-size;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-builtlist .dce-mit b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi)}
.dce-builtlist .dce-mit span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);font-weight:var(--dce-regular)}
.dce-builtlist .danger .dce-mit b{color:inherit}
.dce-builtlist hr{width:calc(100% - 8px);border:0;border-top:1px solid var(--dce-divider);margin:5px 4px}
.dce-builtshut{position:absolute;inset:0;z-index:30}
.dce-sheet:has(.dce-builtlist){left:8px;right:8px;bottom:calc(8px + env(safe-area-inset-bottom,0px));padding:7px 7px 6px;border-radius:14px}
.dce-sheet:has(.dce-builtlist) .grab{display:none}
.dce-sheet:has(.dce-builtlist) .sbody{padding:0;overflow-y:auto;scrollbar-width:none}
.dce-sheet:has(.dce-builtlist) .dce-sheethead{min-height:0;padding:6px 10px 5px}
.dce-sheet:has(.dce-builtlist) h2{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-sheet:has(.dce-builtlist) .dce-sheethead .dce-ib:not(:focus-visible){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.dce-sheet .dce-builtlist .dce-mi2{min-height:46px;padding:6px 9px}
.dce-builtlist .dce-mi2>svg:first-child{margin:0 1px 0 0}
.dce-sheet .dce-builtlist .dce-mi2>svg:first-child{margin-inline-end:3px}
.dce-builtlist .dce-mit+svg{color:var(--dce-text)}
.dce-ttop>.dce-tcenter:has(>.dce-builtswitch){flex:1;margin-inline:0}
.dce-tcenter .dce-builtswitch{width:100%;gap:0;padding-inline:var(--dce-seg-pad);background:none}
.dce-tcenter .dce-builtswitch>:is(button,.dce-crumbw){flex:1 1 0;height:36px;padding-inline:2px;border-radius:18px;font-size:var(--dce-body-size)}
.dce-tcenter .dce-builtswitch>:first-child{flex-grow:1.21}
/* The longest translated names still stand clear of Back and More on the narrowest phones. */
@media (max-width:374px){.dce-ttop:has(.dce-builtswitch){gap:4px}}
.dce-touch[data-built] .dce-ttop{padding:12px calc(12px + var(--dce-ttop-end,0px)) 12px 12px;border:0}
.dce-touch[data-built] .dce-ttop>.dce-flt{box-shadow:0 0 0 1px var(--dce-builtedge),0 1px 2px rgba(0,0,0,.05)}
.dce-band.built .dce-band-secondary{display:none}
.dce-band:has(.dce-builtswitch) .dce-title:not(button){padding:0 6px 0 8px}
.dce-band.built>.dce-crumbw:has(>.dce-band-more){display:inline-flex}
.dce-builtview{letter-spacing:${BODY_TRACKING}px}
.dce-builtview button{letter-spacing:inherit}
.dce-builtview .dce-propbar span{line-height:18px}
.dce-builtview .dce-propbar{gap:10px;padding:0 16px 0 20px}
.dce-builtview .dce-propbody{justify-content:safe center;gap:20px;padding:18px 24px;scrollbar-width:none}
.dce-builtpair{position:relative;width:100%}
.dce-builtleft{display:flex;flex-wrap:wrap;gap:12px 24px;width:100%;max-width:900px;margin:0;padding:0;list-style:none;font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-builtleft>li{flex:1 1 0;min-width:260px;max-width:438px;border-top:1px solid var(--dce-divider);padding-top:24px}
.dce-builtleft>li:only-child{margin:0 auto}
.dce-builtleft>li.on{border-top-color:var(--dce-mark)}
.dce-builtleft .chg{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:start}
.dce-builtleft .num{display:grid;place-items:center;flex:none;width:18px;height:18px;margin-top:1px;border-radius:9px;background:var(--dce-mark);color:var(--dce-on-accent);font-size:11px;font-weight:650;font-variant-numeric:tabular-nums}
.dce-builtleft .num.cm{background:var(--dce-well);color:var(--dce-text)}
.dce-builtleft b,.dce-builtleft em{display:block;text-wrap:pretty}
.dce-builtleft b{font-weight:var(--dce-medium);color:var(--dce-text)}
.dce-builtleft em{font-style:normal;color:var(--dce-text2)}
.dce-builtleft .off b{color:var(--dce-text2);font-weight:var(--dce-regular)}
.dce-builtleft .ac,.dce-builtleft .rpn{display:flex;gap:2px;margin:8px 0 0 28px}
.dce-builtleft .ac .dce-btn:first-child{margin-right:4px}
.dce-builtleft .rpn{gap:8px;align-items:center;height:28px;color:var(--dce-text2)}
.dce-builtview .dce-btn{font-size:var(--dce-body-size);line-height:18px;font-weight:var(--dce-semi)}
.dce-builtview :is(.dce-btn,.dce-seg button) svg{width:15px;height:15px}
.dce-band:has(.dce-builtswitch){gap:6px}
.dce-band .dce-builtswitch{margin-inline-start:8px}
.dce-band:has(.dce-builtswitch) .dce-btn svg{width:15px;height:15px}
.dce-band:has(.dce-builtswitch)>.dce-ib,.dce-band:has(.dce-builtswitch) .dce-band-more{width:32px;height:32px}
.dce-band:has(.dce-builtswitch) .dce-btn{padding:0 10px;font-size:var(--dce-body-size);line-height:18px;font-weight:var(--dce-semi)}
.dce-band:has(.dce-builtswitch) .dce-btn.primary{padding:0 12px}
.dce-band:has(.dce-builtswitch) .dce-btn.ghost{color:var(--dce-text2)}
.dce-band:has(.dce-builtswitch) .dce-btn.ghost:hover{color:var(--dce-text)}
.dce[data-appearance=dark]{--dce-lift:color-mix(in srgb,var(--dce-text) 3%,var(--dce-float))}
.dce[data-appearance=dark] .dce-builtview{--dce-well:color-mix(in srgb,var(--dce-text) 1.4%,var(--dce-canvas))}
.dce[data-appearance=dark] :is(.dce-builtview,.dce-band) .dce-seg{background:color-mix(in srgb,var(--dce-text) 1.4%,var(--dce-canvas))}
.dce[data-appearance=dark] :is(.dce-builtview,.dce-band,.dce-ttop) .dce-seg button.on,.dce[data-appearance=dark] :is(.dce-builtsay,.dce-builtflip,.dce-builtmenu,.dce-sheet:has(.dce-builtlist)),.dce[data-appearance=dark].dce-touch[data-built] .dce-ttop>.dce-flt:not(.primary){background:var(--dce-lift)}
.dce[data-appearance=dark] .dce-ttop .dce-builtswitch button.on{background:none;box-shadow:none}
.dce-touch[data-built] .dce-ttop>.dce-flt.primary{background:var(--dce-accent);color:var(--dce-on-accent)}
.dce-touch[data-built] .dce-ttop>.dce-flt.primary svg{width:18.7px;height:18.7px}
.dce[data-appearance=dark] .dce-ttop .dce-builtswitch{background:none}
.dce-builtview .dce-btn.secondary:not(.danger){color:var(--dce-text)}
.dce-builtview .dce-btn.secondary{background:var(--dce-float);box-shadow:0 0 0 1px var(--dce-builtedge),0 1px 2px rgba(0,0,0,.05)}
.dce-builtview .dce-btn.ghost{color:var(--dce-text2)}
.dce-builtview .dce-btn.ghost:hover{color:var(--dce-text)}
.dce-builtview :is(.dce-builtleft,.dce-builtwait,.dce-builtnote) .dce-btn{height:28px;padding:0 10px;font-size:var(--dce-meta-size)}
.dce-builtview :is(.st,.rpn,.em)>svg,.dce-builtnote>svg,.dce-builtlist svg{stroke-width:1.75}
/* A button that waits keeps its size: the ring stands where its words were. */
.dce-builtview .dce-builtleft .dce-btn:has(>.dce-spin){position:relative;color:transparent;opacity:1}
.dce-builtleft .dce-btn>.dce-spin{position:absolute;inset:0;margin:auto}
.dce-builtview .dce-spin{width:14px;height:14px;border:1.75px solid var(--dce-builtedge);border-top-color:var(--dce-text2);flex:none}
.dce-builtview .dce-propfoot{padding:8px 16px 8px 20px}
.dce-builtview .dce-propfoot .st{gap:7px;font-variant-numeric:normal}
.dce-builtview .dce-propfoot .dce-btn{padding:0 12px}
.dce-builtview .dce-propfoot .dce-btn.ghost{padding:0 8px}
.dce-builtwait{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:20px;text-align:center;color:var(--dce-text2);font-size:var(--dce-body-size);line-height:var(--dce-body-line);text-wrap:pretty}
.dce-propbody>.dce-builtwait{position:static;flex:1}
.dce-builtwait b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-builtwait .em{display:grid;place-items:center;width:44px;height:44px;margin-bottom:8px;border-radius:22px;background:var(--dce-base)}
.dce-builtwait .ac{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:12px}
.dce-builtwait>.dce-btn{margin-top:12px}
.dce-builtempty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 24px 80px;text-align:center}
.dce-builtempty .em{display:grid;place-items:center;width:64px;height:64px;margin-bottom:18px;border-radius:18px;background:var(--dce-well);color:var(--dce-text2)}
.dce-builtempty h3{margin:0;font-size:20px;line-height:26px;letter-spacing:-.3px;font-weight:var(--dce-semi);color:var(--dce-text)}
.dce-builtempty p{max-width:380px;margin:6px 0 18px;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2);text-wrap:pretty}
.dce-builtempty .ac{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
.dce-builtview .er{color:var(--happier-plugin-color-danger,#E5484D)}
.dce-builtnote{display:flex;align-items:center;gap:12px;width:100%;max-width:900px;padding:10px 12px 10px 14px;border-radius:12px;background:var(--dce-well)}
.dce-builtnote>svg{flex:none;align-self:flex-start;margin-top:1px;color:var(--dce-text2)}
.dce-builtnote p{flex:1;min-width:0;margin:0;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2);text-wrap:pretty}
.dce-builtnote p b{display:block;color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-builtnote .ac{display:flex;flex:none;gap:6px}
.dce-builtview .danger{color:var(--happier-plugin-color-danger,#E5484D)}
.dce-builtpin{position:absolute;z-index:3;display:grid;place-items:center;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:13px 13px 13px 3px;background:var(--dce-accent);color:var(--dce-on-accent);box-shadow:0 0 0 2px var(--dce-base)}
.dce-builtpin.off{background:var(--dce-base);color:var(--dce-text2);box-shadow:0 0 0 1px var(--dce-builtedge)}
.dce-builtink{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;outline:none}
.dce-builtink.on{pointer-events:auto;cursor:crosshair;touch-action:none}
.dce-builtink.on:focus-visible{outline:var(--dce-focus-w) solid var(--dce-mark);outline-offset:-4px}
.dce-builtink path{fill:none;stroke-width:4px;stroke-linecap:round;stroke-linejoin:round}
.dce-builtsay{position:relative;display:flex;flex-direction:column;gap:10px;width:min(100%,460px);padding:10px 12px 12px;border-radius:14px}
.dce-builtsay header{display:flex;align-items:center;gap:7px;font-size:var(--dce-body-size)}
.dce-builtsay header>svg{color:${BUILT_PEN}}
.dce-builtsay header b{font-weight:var(--dce-semi)}
.dce-builtsay .sp,.dce-builtsizes .sp{flex:1}
.dce-builtsay .compose{display:flex;align-items:flex-end;gap:8px;padding:6px 6px 6px 12px;border-radius:12px;background:var(--dce-input);box-shadow:0 0 0 1px var(--dce-builtedge)}
.dce-builtsay textarea{flex:1;min-width:0;max-height:100px;padding:5px 0;border:0;outline:none;background:none;resize:none;field-sizing:content;color:var(--dce-text);font:inherit;font-size:var(--dce-body-size);line-height:20px}
.dce-builtsay p{margin:0;font-size:var(--dce-meta-size);line-height:18px;color:var(--dce-text2);text-wrap:pretty}
.dce-builtsizes{display:flex;align-items:center;flex:none;padding:0 12px 10px 16px}
.dce-builtsizes .dce-ib{width:36px;height:36px}
.dce-builtsizes .dce-ib.on{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-builtflip{position:absolute;right:10px;bottom:10px;z-index:6;display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 14px 0 12px;border-radius:18px;color:var(--dce-text);font-size:var(--dce-body-size);font-weight:var(--dce-semi)}
.dce-builtview.phone .dce-seg button{height:28px;padding:0 12px;font-size:var(--dce-body-size)}
.dce-builtview.phone .dce-builtpair.over{padding-bottom:8px}
.dce-builtview.phone{position:relative;inset:auto;z-index:auto;padding-top:0}
.dce-builtview.phone .dce-propbar{padding:2px 16px 8px}
.dce-builtview.phone .dce-propbody{justify-content:flex-start;gap:16px;padding:0 16px 16px}
.dce-builtview.phone .dce-builtleft{flex-direction:column;gap:4px}
.dce-builtview.phone .dce-builtleft>li{flex:none;min-width:0;max-width:none;margin:0;padding:26px 0 8px}
.dce-builtview.phone .dce-builtleft .ac{gap:4px;margin-left:0}
.dce-builtview.phone .dce-builtleft .ac .dce-btn{flex:1 1 auto;height:40px;padding:0 8px;justify-content:center}
.dce-builtview.phone .dce-propfoot{flex-flow:row wrap;align-items:center;padding:10px 12px 14px 16px;padding-bottom:max(14px,env(safe-area-inset-bottom,0px))}
.dce-builtview.phone .dce-propfoot .sp{display:block}
.dce-builtview.phone .dce-propfoot .dce-btn{height:32px;border-radius:var(--dce-control-r);font-size:var(--dce-body-size)}
.dce-builtview.phone .dce-propfoot :is(.st,.ghost,.primary,.secondary){order:0}
.dce-builtview.phone .dce-propfoot .st{justify-content:flex-start;flex:0 1 auto}
.dce-builtview.phone .dce-propfoot>.draw{margin-left:auto}
.dce-builtview.phone .dce-builtempty{padding-bottom:60px}
.dce-builtview.phone .dce-builtnote{flex-wrap:wrap}
.dce-builtview.phone .dce-builtnote p{flex:1 0 calc(100% - 40px)}
.dce-builtview.phone .dce-builtnote .ac{width:100%}
.dce-builtview.phone .dce-builtnote .dce-btn{flex:1;height:40px;justify-content:center}
.dce-builtview.phone .dce-builtsay textarea{font-size:16px}
`;
