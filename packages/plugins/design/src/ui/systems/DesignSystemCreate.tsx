/**
 * New design system: one calm body. A drop & paste zone that also holds what is attached, five source cards whose
 * drawer adds one reference, one optional note, then Extract. Running swaps the body for one checklist row per
 * reference (`sources/extract`, one call each) and the synthesis row (`system/blend`, once). A refused read opens its
 * row in place with the owner's message as given; nothing is saved here.
 */
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { SessionListActionResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1, type QualifiedProjectKeyV1 } from '@happier-dev/plugin-sdk/actions';
import { SESSION_MEDIA_IMAGE_MIME_TYPES_V1 } from '@happier-dev/plugin-sdk/sessions';
import { DesignSystemV1Schema, type DesignSystemV1 } from '../../artifacts/designSystemV1.js';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignEvidenceV1Schema, type DesignAspectV1, type DesignEvidenceV1 } from '../../sources/designEvidenceV1.js';
import { readRegistryDesignEvidence } from '../../sources/readRegistryDesignEvidence.js';
import { errorMessage, failureText, refusalText, type PresentDesignFailure } from '../designMessages.js';
import { DesignIcon } from '../editor/designIcons.js';
import { DesignCheckoutPicker, type DesignCheckout, type DesignCheckoutChoice } from './DesignCheckoutPicker.js';
import { SourceMark, SOURCE_GLYPH } from './SourceMark.js';
import { DesignRegistryQueryFeedback, DesignRegistrySearch, useDesignRegistryQuery, type DesignRegistryItem } from './designRegistryQuery.js';
import {
    checklistRows, routeDesignDrop, websiteReference, readWebsiteUrl,
    type DesignDrop, type DesignExtractInput, type DesignReadState, type DesignReference, type DesignSourceKind,
} from './designSystemsModel.js';
import { say, sayCount } from '../designText.js';

export type ExecuteDesignAction = (actionId: string, input: JsonValue, options: {
    signal: AbortSignal; sessionAddress?: ActionSessionAddressV1;
}) => Promise<unknown>;
/** A Session that can read a website or window for the run; `machineId` is the Machine its windows are on. */
type SourceSession = Readonly<{ address: ActionSessionAddressV1; title: string; machineId?: string }>;

export type DesignBlendResult = Readonly<{
    choices: Partial<Record<DesignAspectV1, string>>;
    system: DesignSystemV1;
    designMarkdown: string;
}>;

export type DesignBlendOutcome = Readonly<{
    result: DesignBlendResult;
    evidence: readonly DesignEvidenceV1[];
    references: readonly DesignReference[];
    /** reference id → evidence id */
    evidenceOf: Readonly<Record<string, string>>;
}>;

export function readBlendResult(value: unknown): DesignBlendResult {
    const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const plan = record.plan && typeof record.plan === 'object' ? record.plan as Record<string, unknown> : {};
    const system = DesignSystemV1Schema.safeParse(record.system);
    if (!system.success) throw new Error(say('plugins.design.ui.theProposedDesignSystemCould', 'The proposed design system could not be read.'));
    const choices = plan.choices && typeof plan.choices === 'object' ? plan.choices as Partial<Record<DesignAspectV1, string>> : {};
    return { choices, system: system.data, designMarkdown: typeof record.designMarkdown === 'string' ? record.designMarkdown : system.data.designMarkdown };
}

export async function readDesignSourceEvidence(executeAction: ExecuteDesignAction, input: DesignExtractInput,
    options: Parameters<ExecuteDesignAction>[2]) {
    if (input.kind === 'registry') {
        return readRegistryDesignEvidence(request => executeAction(REGISTRY_ITEMS_READ_ACTION_ID_V1, request, options),
            { sourceId: String(input.sourceId), itemId: String(input.itemId), version: String(input.version) });
    }
    const actionId = input.kind === 'repo' ? DESIGN_ACTION_IDS.extractCheckout : DESIGN_ACTION_IDS.extract;
    const result = await executeAction(actionId, input as JsonValue, options) as { evidence?: unknown };
    const parsed = DesignEvidenceV1Schema.safeParse(result?.evidence);
    if (!parsed.success) throw new Error(say('plugins.design.ui.theSourceReturnedEvidenceThis', 'The source returned evidence this version cannot read.'));
    return parsed.data;
}

export async function blendDesignReferences(executeAction: ExecuteDesignAction,
    sources: readonly Readonly<{ reference: DesignReference; evidence: DesignEvidenceV1 }>[],
    signal: AbortSignal): Promise<DesignBlendOutcome> {
    const evidence = sources.map(item => item.evidence);
    const result = readBlendResult(await executeAction(DESIGN_ACTION_IDS.blend, { evidence: evidence as unknown as JsonValue }, { signal }));
    return {
        result,
        evidence,
        references: sources.map(item => item.reference),
        evidenceOf: Object.fromEntries(sources.map(item => [item.reference.id, item.evidence.id])),
    };
}

const SOURCE_CARDS: readonly Readonly<{ kind: DesignSourceKind; title: string; short: string; line: string; see?: boolean }>[] = [
    { kind: 'repo', title: say('plugins.design.ui.repo', 'Repo'), short: say('plugins.design.ui.repo', 'Repo'), line: say('plugins.design.ui.thisProjectsFiles', 'This Project’s files') },
    { kind: 'website', title: say('plugins.design.ui.website', 'Website'), short: say('plugins.design.ui.website', 'Website'), line: say('plugins.design.ui.anySiteOrPage', 'Any site or page') },
    { kind: 'window', title: say('plugins.design.ui.appOnThisMachine', 'App on this Machine'), short: say('plugins.design.ui.app', 'App'), line: say('plugins.design.ui.oneWindowSeeOnly', 'One window, see only'), see: true },
    { kind: 'screenshot', title: say('plugins.design.ui.screenshots', 'Screenshots'), short: say('plugins.design.ui.images2', 'Images'), line: say('plugins.design.ui.pngOrJpegImages', 'PNG or JPEG images') },
    { kind: 'registry', title: say('plugins.design.ui.registry2', 'Registry'), short: say('plugins.design.ui.registry2', 'Registry'), line: say('plugins.design.ui.curatedSystems', 'Curated systems') },
];

function readScreenshotFile(file: File): Promise<{ name: string; imageDataUrl?: string }> {
    if (!SESSION_MEDIA_IMAGE_MIME_TYPES_V1.some(mime => mime === file.type)) return Promise.resolve({ name: file.name });
    return new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: file.name, ...(typeof reader.result === 'string' ? { imageDataUrl: reader.result } : {}) });
        reader.onerror = reader.onabort = () => resolve({ name: file.name });
        reader.readAsDataURL(file);
    });
}

function Thumb({ reference }: { reference: DesignReference }) {
    const colours = reference.colours ?? [];
    return (
        <span className="dss-tn" aria-hidden="true">
            {reference.previewUrl ? <img src={reference.previewUrl} alt="" />
                : reference.kind === 'website' ? <div className="tn-web"><span className="nv"><i /><span className="sp" /></span><b /><b className="s" /><span className="pn" /></div>
                : reference.kind === 'window' && colours.length ? <div className="tn-win" style={{ background: colours[0] }}><span className="tb"><i /><i /><i /></span>
                    <span className="bd"><span className="sd" style={{ background: colours[1] }}><b style={{ background: colours[2] }} /><b /><b /></span><span className="mn">{[70, 54, 62].map((width, index) => <b key={index} style={{ width: `${width}%` }} />)}</span></span></div>
                : reference.kind === 'screenshot' && colours.length ? <div className="tn-fan">{[0, 1, 2].map(index => <span key={index} className="p" style={{ background: colours[index % 2 === 0 ? 0 : 1] }}><b style={{ background: colours[index % 2 === 0 ? 1 : 0] }} /><u style={{ background: colours[3] ?? colours[1] }} /></span>)}</div>
                : reference.kind === 'registry' && colours.length ? <div className="tn-cov"><span className="aa">Aa</span><span className="sws">{colours.slice(0, 4).map(colour => <i key={colour} style={{ background: colour }} />)}</span><u style={{ background: colours[0] }} /></div>
                    : <div className="tn-src"><i className="hd" />{[64, 48, 56].map((width, index) => <span key={index} className="ln"><i style={colours[index] ? { background: colours[index] } : undefined} /><b style={{ width: `${width}%` }} /></span>)}</div>}
            <span className="bdg"><SourceMark kind={reference.kind} /></span>
        </span>
    );
}

type WindowTarget = Readonly<{ displayId: string; pid: number; windowId: number | string; title: string }>;

function windowTargetKey(window: WindowTarget) {
    return JSON.stringify([window.displayId, window.pid, window.windowId]);
}

export function pinnedRegistryInput({ sourceId, itemId, version }: DesignRegistryItem) {
    if (!version) throw new Error(say('plugins.design.ui.thisListingHasNoPinned', 'This listing has no pinned version yet.'));
    return { sourceId, itemId, version };
}

export type DesignSystemCreateProps = Readonly<{
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    serverId: string;
    projectName?: string;
    project?: QualifiedProjectKeyV1;
    checkout?: DesignCheckout;
    machineId?: string;
    phone: boolean;
    initialReferences?: readonly DesignReference[];
    presentFailure?: PresentDesignFailure;
    onClose(): void;
    onBrowseRegistry?(): void;
    onBlended(outcome: DesignBlendOutcome): void;
}>;

export function repoReference(projectName: string, checkout?: DesignCheckout): DesignReference {
    return { id: `repo-${checkout?.workspace.workspaceId ?? projectName}`, kind: 'repo', name: projectName, detail: say('plugins.design.ui.repoDesignMdTokensCss', 'Repo · DESIGN.md, tokens.css, Tailwind config'),
        input: { kind: 'repo', ...(checkout ? { checkout } : {}) } };
}

function Drawer({ kind, props, machineId, sourceSession, onAdd, onFiles }: {
    kind: DesignSourceKind; props: DesignSystemCreateProps;
    /** The Machine whose windows are listed: the Project's, or the chosen source Session's. */
    machineId: string | undefined;
    sourceSession: ActionSessionAddressV1 | undefined;
    onAdd(references: readonly DesignReference[]): void; onFiles(files: readonly File[]): void;
}) {
    const { executeAction, signal, phone, presentFailure } = props;
    const [url, setUrl] = useState('');
    const [message, setMessage] = useState<string>();
    const [checkout, setCheckout] = useState<DesignCheckoutChoice>();
    const needsCheckout = kind === 'repo' && !props.checkout;
    const [windows, setWindows] = useState<readonly WindowTarget[] | null>(null);
    const registry = useDesignRegistryQuery({ executeAction, signal, enabled: kind === 'registry' });
    const [picked, setPicked] = useState<string>();
    const files = useRef<HTMLInputElement>(null);
    const index = SOURCE_CARDS.findIndex(card => card.kind === kind);

    useEffect(() => {
        if (kind !== 'window' || !sourceSession) return;
        if (!machineId) {
            setMessage(props.machineId ? say('plugins.design.ui.chooseASessionOnThis', 'Choose a Session on this Project’s Machine.')
                : say('plugins.design.ui.thisSessionIsntOnA', 'This Session isn’t on a Machine with windows. Choose another Session.'));
            return;
        }
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        void executeAction('computer.targets.list', { machineId }, { signal: active, sessionAddress: sourceSession }).then((result) => {
            if (active.aborted) return;
            const targets = (result as { targets?: { target: { kind: string; displayId: string; pid?: number; windowId?: number | string }; title?: string; appName?: string }[] }).targets ?? [];
            setWindows(targets.flatMap(entry => entry.target.kind === 'window' && entry.target.pid && entry.target.windowId !== undefined
                ? [{ displayId: entry.target.displayId, pid: entry.target.pid, windowId: entry.target.windowId, title: entry.appName ?? entry.title ?? say('plugins.design.ui.window', 'Window') }] : []));
        }, async (error) => {
            if (active.aborted) return;
            const message = await failureText(error, say('plugins.design.ui.theOpenWindowsCouldNot', 'The open windows could not be listed.'), presentFailure, active);
            if (!active.aborted) setMessage(message);
        });
        return () => controller.abort();
    }, [kind, executeAction, signal, machineId, props.machineId, sourceSession, presentFailure]);

    const addWebsite = () => {
        const parsed = readWebsiteUrl(url);
        if (!parsed) { setMessage(say('plugins.design.ui.enterAWebsiteAddressLike', 'Enter a website address, like example.studio.')); return; }
        onAdd([websiteReference(parsed)]);
        setUrl('');
    };
    const addRegistry = async (item: DesignRegistryItem) => {
        try {
            const input = { kind: 'registry' as const, ...pinnedRegistryInput(item) };
            onAdd([{ id: `registry-${JSON.stringify([input.sourceId, input.itemId, input.version])}`, kind: 'registry', name: item.title, detail: say('plugins.design.ui.registry3', 'Registry · {sourceId}', { sourceId: registry.sourceTitle(item.sourceId) }), input }]);
        } catch (error) {
            const reason = await refusalText(error, say('plugins.design.ui.thisListingCouldNotBe', 'This listing could not be added.'));
            if (!signal.aborted) setMessage(reason);
        }
    };
    const add = () => {
        if (kind === 'website') return addWebsite();
        if (kind === 'repo') {
            if (props.checkout) return onAdd([repoReference(props.projectName ?? say('plugins.design.ui.thisProject', 'This Project'), props.checkout)]);
            if (!checkout) return;
            return onAdd([repoReference(checkout.label, checkout.checkout)]);
        }
        if (kind === 'window') {
            const window = windows?.find(entry => windowTargetKey(entry) === picked);
            if (!window || !machineId || !sourceSession) { setMessage(say('plugins.design.ui.pickOneWindowToRead', 'Pick one window to read.')); return; }
            return onAdd([{ id: `window-${JSON.stringify([machineId, windowTargetKey(window)])}`, sourceSession, kind: 'window', name: window.title, detail: say('plugins.design.ui.appOneWindowSeeOnly', 'App · one window · see only'),
                input: { kind: 'window', machineId, displayId: window.displayId, pid: window.pid, windowId: window.windowId } }]);
        }
        if (kind === 'registry') {
            const item = registry.items.find(entry => `${entry.sourceId}:${entry.itemId}` === picked);
            if (!item) { setMessage(say('plugins.design.ui.pickOneDesignSystemTo', 'Pick one design system to add.')); return; }
            return void addRegistry(item);
        }
        files.current?.click();
    };
    const footnote = kind === 'website' ? say('plugins.design.ui.readInTheManagedBrowser', 'Read in the Managed Browser: one capture of the page and its measured styles.')
        : kind === 'repo' ? say('plugins.design.ui.readsDesignMdTokensCss', 'Reads DESIGN.md, tokens.css and the Tailwind config from the selected checkout.')
            : kind === 'window' ? say('plugins.design.ui.happierSeesTheOneWindow', 'Happier sees the one window you pick. It never clicks or types in it.')
                : kind === 'screenshot' ? say('plugins.design.ui.dropOrPasteImagesAnywhere', 'Drop or paste images anywhere in this dialog too.') : say('plugins.design.ui.eachListingIsReadAt', 'Each listing is read at its pinned version.');
    return (
        <div className="dss-drw" style={{ '--nx': `${(index + 0.5) * 20}%` } as React.CSSProperties}>
            {kind === 'website' ? (
                <div className="rw">
                    <label className="dss-fld"><DesignIcon name="globe" /><input aria-label={say('plugins.design.ui.websiteAddress', 'Website address')} placeholder="https://" value={url} autoFocus
                        onChange={event => setUrl(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addWebsite(); } }} />
                        {phone ? null : <span className="dss-k">↵</span>}</label>
                    {phone ? null : <button type="button" className="dce-btn secondary add" onClick={addWebsite}><DesignIcon name="plus" />{say('plugins.design.ui.add', 'Add')}</button>}
                </div>
            ) : null}
            {needsCheckout ? (
                <DesignCheckoutPicker executeAction={executeAction} serverId={props.serverId} projectKey={props.project?.projectKey}
                    signal={signal} selected={checkout} onSelect={setCheckout} />
            ) : null}
            {kind === 'window' && windows ? (
                <div className="dss-opt" role="group" aria-label={say('plugins.design.ui.openWindows', 'Open windows')}>
                    {windows.length ? windows.map(window => {
                        const key = windowTargetKey(window);
                        return <button key={key} type="button" aria-pressed={picked === key} onClick={() => setPicked(key)}><DesignIcon name="desktop" /><span>{window.title}</span></button>;
                    }) : <button type="button" disabled><span>{say('plugins.design.ui.noWindowsAreOpenOn', 'No windows are open on this Machine.')}</span></button>}
                </div>
            ) : null}
            {kind === 'registry' ? (
                <>
                    <DesignRegistrySearch className="rw" fieldClassName="dss-fld" onSearch={query => {
                        setPicked(undefined);
                        setMessage(undefined);
                        registry.search(query);
                    }} />
                    {registry.items.length ? (
                        <div className="dss-opt" role="group" aria-label={say('plugins.design.ui.designSystems', 'Design systems')}>
                            {registry.items.map(item => {
                                const key = `${item.sourceId}:${item.itemId}`;
                                return <button key={key} type="button" aria-pressed={picked === key} onClick={() => setPicked(key)}><DesignIcon name="swatch" /><span>{item.title}</span><em>{registry.sourceTitle(item.sourceId)}</em></button>;
                            })}
                        </div>
                    ) : null}
                    {registry.state === 'ready' && !registry.items.length && !registry.sourceErrors.length
                        ? <p className="dss-dim">{say('plugins.design.ui.noDesignSystemsMatch', 'No design systems match.')}</p> : null}
                    <DesignRegistryQueryFeedback registry={registry} />
                </>
            ) : null}
            <input ref={files} type="file" accept={SESSION_MEDIA_IMAGE_MIME_TYPES_V1.join(',')} multiple hidden onChange={event => {
                onFiles([...(event.target.files ?? [])]);
                event.target.value = '';
            }} />
            <p className="ft"><DesignIcon name={SOURCE_GLYPH[kind]} /><span>{footnote}</span></p>
            {message ? <p className="dss-err" role="alert">{message}</p> : null}
            {kind !== 'website' || phone ? (
                <button type="button" className={`dce-btn secondary${phone ? ' wide' : ''}`} style={phone ? undefined : { alignSelf: 'flex-start' }} onClick={add} disabled={needsCheckout && !checkout}>
                    <DesignIcon name="plus" />{kind === 'screenshot' ? say('plugins.design.ui.chooseFiles', 'Choose files') : say('plugins.design.ui.add', 'Add')}
                </button>
            ) : null}
        </div>
    );
}

type SourceRun = {
    controller: AbortController;
    signal: AbortSignal;
    references: readonly DesignReference[];
    reads: Readonly<Record<string, DesignReadState>>;
    sessionAddress?: ActionSessionAddressV1;
    windowReads: Map<string, Promise<DesignEvidenceV1>>;
    order: number;
    synthesis: 'waiting' | 'running' | 'done' | 'blocked';
};

export function DesignSystemCreate(props: DesignSystemCreateProps) {
    const { executeAction, signal, phone, project, serverId } = props;
    const [references, setReferences] = useState<readonly DesignReference[]>(props.initialReferences ?? []);
    const [open, setOpen] = useState<DesignSourceKind | null>(props.initialReferences?.length ? null : 'website');
    const [over, setOver] = useState(false);
    const [refused, setRefused] = useState<string>();
    const [phase, setPhase] = useState<'compose' | 'run'>('compose');
    const [reads, setReads] = useState<Readonly<Record<string, DesignReadState>>>({});
    const [synthesis, setSynthesis] = useState<'waiting' | 'running' | 'done' | 'blocked'>('waiting');
    const [blendError, setBlendError] = useState<string>();
    const run = useRef<SourceRun | null>(null);
    const [sessionPage, setSessionPage] = useState<{ sessions: readonly SourceSession[]; nextCursor: string | null }>();
    const [requestedCursor, setRequestedCursor] = useState<string>();
    const sourceSessions = sessionPage?.sessions;
    const [sessionError, setSessionError] = useState<string>();
    const [selectedSessionId, setSelectedSessionId] = useState('');
    const needsSession = references.some(reference => reference.kind === 'website'
        || (reference.kind === 'window' && !reference.sourceSession));
    const windowDrawerOpen = open === 'window';
    const listsSessions = needsSession || windowDrawerOpen;
    const sessionScopeLabel = project ? say('plugins.design.ui.inThisProject', 'in this Project') : say('plugins.design.ui.onThisHome', 'on this Home');
    const chosenSource = sourceSessions?.length === 1 ? sourceSessions[0]
        : sourceSessions?.find(session => session.address.sessionId === selectedSessionId);
    const chosenSession = chosenSource?.address;
    const sourceMachine = chosenSource?.machineId;
    const windowMachine = !props.machineId || sourceMachine === props.machineId ? sourceMachine : undefined;

    const shouldReadSessions = (listsSessions && !sessionPage && !sessionError) || requestedCursor !== undefined;
    useEffect(() => {
        if (!shouldReadSessions) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        void (async () => {
            try {
                const result = SessionListActionResultV1Schema.parse(await executeAction('session.list', {
                    ...(project ? { project } : {}), ...(requestedCursor === undefined ? {} : { cursor: requestedCursor }),
                }, { signal: active }));
                if (active.aborted) return;
                setSessionError(undefined);
                const sessions = 'view' in result ? [] : result.sessions.flatMap(row =>
                    'serverId' in row && row.serverId === serverId
                        ? [{ address: { serverId: row.serverId, sessionId: row.id }, title: row.title ?? row.id,
                            ...('machineId' in row && typeof row.machineId === 'string' && row.machineId ? { machineId: row.machineId } : {}) }] : []);
                setSessionPage(previous => ({
                    sessions: requestedCursor === undefined ? sessions : [...(previous?.sessions ?? []), ...sessions],
                    nextCursor: 'view' in result ? null : result.nextCursor ?? null,
                }));
            } catch (error) {
                if (!active.aborted) setSessionError(errorMessage(error, say('plugins.design.ui.couldNotListSessions', 'Could not list Sessions {sessionScopeLabel}.', { sessionScopeLabel })));
            } finally {
                if (!active.aborted) setRequestedCursor(undefined);
            }
        })();
        return () => controller.abort();
    }, [executeAction, project, requestedCursor, serverId, sessionScopeLabel, shouldReadSessions, signal]);

    useEffect(() => () => run.current?.controller.abort(), []);

    const add = useCallback((added: readonly DesignReference[]) => {
        if (!added.length) return;
        setReferences(current => [...current, ...added.filter(item => !current.some(existing => existing.id === item.id))]);
        setOpen(null);
    }, []);
    const accept = (drop: DesignDrop) => {
        const routed = routeDesignDrop(drop);
        setRefused(routed.refused);
        add(routed.added);
    };
    const acceptFiles = (files: readonly File[]) => {
        void Promise.all(files.map(readScreenshotFile)).then(images => {
            if (!signal.aborted) accept({ files: images });
        });
    };
    const onDrop = (event: DragEvent) => {
        event.preventDefault();
        setOver(false);
        const files = [...event.dataTransfer.files];
        if (files.length) acceptFiles(files);
        else accept({ text: event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain') });
    };
    const onPaste = (event: ClipboardEvent) => {
        if (event.target instanceof HTMLInputElement) return;
        const files = [...event.clipboardData.files];
        const text = event.clipboardData.getData('text/plain');
        if (!files.length && !text) return;
        event.preventDefault();
        if (files.length) acceptFiles(files);
        else accept({ text });
    };

    function publishSynthesis(active: SourceRun, next: SourceRun['synthesis']) {
        active.synthesis = next;
        setSynthesis(next);
    }

    async function blend(active: SourceRun) {
        if (active.signal.aborted || active.synthesis === 'running' || active.synthesis === 'done') return;
        const read = active.references.flatMap(reference => {
            const item = active.reads[reference.id];
            return item?.status === 'done' ? [{ reference, evidence: item.evidence }] : [];
        });
        if (!read.length) { publishSynthesis(active, 'blocked'); return; }
        publishSynthesis(active, 'running');
        setBlendError(undefined);
        try {
            const outcome = await blendDesignReferences(executeAction, read, active.signal);
            if (active.signal.aborted) return;
            publishSynthesis(active, 'done');
            props.onBlended(outcome);
        } catch (error) {
            if (active.signal.aborted) return;
            publishSynthesis(active, 'blocked');
            setBlendError(errorMessage(error, say('plugins.design.ui.theDesignSystemCouldNotBeSynthesized', 'The design system could not be synthesized.')));
        }
    }

    function finishReads(active: SourceRun) {
        if (active.signal.aborted || active.synthesis === 'running' || active.synthesis === 'done') return;
        const states = active.references.map(reference => active.reads[reference.id]?.status);
        if (states.some(state => state === undefined || state === 'pending' || state === 'running')) return;
        if (states.includes('failed')) publishSynthesis(active, 'blocked');
        else void blend(active);
    }

    async function readOne(reference: DesignReference, active: SourceRun) {
        const status = active.reads[reference.id]?.status;
        if (active.signal.aborted || (status !== undefined && status !== 'failed')) return;
        const publish = (next: DesignReadState) => {
            active.reads = { ...active.reads, [reference.id]: next };
            setReads(active.reads);
        };
        if (!reference.input) {
            publish({ status: 'failed', message: reference.missing ?? say('plugins.design.ui.thisReferenceCannotBeRead', 'This reference cannot be read here.') });
            finishReads(active);
            return;
        }
        try {
            const address = reference.kind === 'window' ? reference.sourceSession ?? active.sessionAddress
                : reference.kind === 'website' ? active.sessionAddress : undefined;
            const input = address ? { ...reference.input, sessionId: address.sessionId } : reference.input;
            const read = () => {
                active.signal.throwIfAborted();
                publish({ status: 'running' });
                return readDesignSourceEvidence(executeAction, input, {
                    signal: active.signal, ...(address ? { sessionAddress: address } : {}),
                });
            };
            let pending: Promise<DesignEvidenceV1>;
            if (reference.kind === 'window' && address) {
                // Capture and style queries use the selected target on this Session.
                const key = JSON.stringify([address.serverId, address.sessionId]);
                const previous = active.windowReads.get(key);
                if (previous) publish({ status: 'pending' });
                pending = previous ? previous.catch(() => undefined).then(read) : read();
                active.windowReads.set(key, pending);
            } else {
                pending = read();
            }
            const evidence = await pending;
            if (active.signal.aborted) return;
            publish({ status: 'done', evidence, order: ++active.order });
        } catch (error) {
            if (active.signal.aborted) return;
            const message = await failureText(error, say('plugins.design.ui.thisReferenceCouldNotBe', 'This reference could not be read.'), props.presentFailure, active.signal);
            if (active.signal.aborted) return;
            publish({ status: 'failed', message });
        }
        finishReads(active);
    }

    const start = () => {
        if (signal.aborted || (needsSession && !chosenSession)) return;
        run.current?.controller.abort();
        const controller = new AbortController();
        const active: SourceRun = { controller, signal: AbortSignal.any([signal, controller.signal]), references, reads: {}, windowReads: new Map(), order: 0, synthesis: 'waiting',
            ...(chosenSession ? { sessionAddress: chosenSession } : {}) };
        run.current = active;
        setReads(active.reads);
        setBlendError(undefined);
        publishSynthesis(active, 'waiting');
        setPhase('run');
        for (const reference of references) void readOne(reference, active);
    };
    const continueWithout = (id: string) => {
        const active = run.current;
        if (!active || active.signal.aborted) return;
        active.references = active.references.filter(reference => reference.id !== id);
        setReferences(active.references);
        if (active.references.length === 0) stop();
        else finishReads(active);
    };
    const retry = (id: string) => {
        const active = run.current;
        const reference = active?.references.find(item => item.id === id);
        if (active && reference) void readOne(reference, active);
    };
    const stop = () => {
        run.current?.controller.abort();
        run.current = null;
        setPhase('compose');
        setReads({});
        setSynthesis('waiting');
        setBlendError(undefined);
    };

    const rows = checklistRows({ references, reads, synthesis });
    const blocked = rows.find(row => row.state === 'warn');
    const sheet = phone ? ' sheet' : '';
    const label = references.length > 1 ? say('plugins.design.ui.extractBlend', 'Extract & blend') : say('plugins.design.ui.extract', 'Extract');

    if (phase === 'run') {
        return (
            <>
                <div className="dss-scrim" />
                <div className={`dss-modal run${sheet}${phone ? ' dss-sheetb' : ''}`} role="dialog" aria-label={say('plugins.design.ui.extractingYourDesignSystem', 'Extracting your design system')}>
                    {phone ? <div className="dss-grab" /> : null}
                    <div className="dss-mh">
                        <div className="x">
                            <h2>{say('plugins.design.ui.extractingYourDesignSystem', 'Extracting your design system')}</h2>
                            <p>{blocked ? <><span className="amb"><DesignIcon name="warn" /></span>{say('plugins.design.ui.oneReferenceNeedsYou', 'One reference needs you')}</>
                                : sayCount(references.length, ['plugins.design.ui.1Reference', '1 reference'], ['plugins.design.ui.references', '{count} references'])}</p>
                        </div>
                        <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.stopAndClose', 'Stop and close')} onClick={() => { stop(); props.onClose(); }}><DesignIcon name="x" /></button>
                    </div>
                    <div className="dss-cks" role="list">
                        {rows.map(row => (
                            <div key={row.id} role="listitem" className={`dss-ck ${row.state}`}>
                                <span className="st">{row.state === 'done' ? <DesignIcon name="check" /> : row.state === 'run' ? <span className="dce-spin" /> : row.state === 'warn' ? <DesignIcon name="warn" /> : <i />}</span>
                                {row.kind ? <SourceMark kind={row.kind} /> : <i className="dss-sq" aria-hidden="true"><DesignIcon name="sparkle" size={10} /></i>}
                                <span className="x">
                                    <span className="l"><b>{row.title}</b>{row.meta && row.state !== 'warn' ? <em>{row.meta}</em> : null}</span>
                                    {row.state === 'warn' ? (
                                        <div className="dss-ckx">
                                            <p role="alert">{row.message}</p>
                                            <div className="dss-acts">
                                                <button type="button" className="dce-btn primary" onClick={() => continueWithout(row.id)}>{say('plugins.design.ui.continueWithoutIt', 'Continue without it')}</button>
                                                {references.find(item => item.id === row.id)?.input ? <button type="button" className="dce-btn secondary" onClick={() => retry(row.id)}><DesignIcon name="refresh" />{say('plugins.design.ui.tryAgain2', 'Try again')}</button> : null}
                                            </div>
                                        </div>
                                    ) : null}
                                    {row.id === 'synthesis' && blendError ? <div className="dss-ckx"><p role="alert">{blendError}</p>
                                        <div className="dss-acts"><button type="button" className="dce-btn secondary" onClick={() => run.current && void blend(run.current)}><DesignIcon name="refresh" />{say('plugins.design.ui.tryAgain2', 'Try again')}</button></div></div> : null}
                                </span>
                            </div>
                        ))}
                    </div>
                    <div className="dss-mf calm">
                        <span className="dim"><DesignIcon name="lock" /><span>{phone ? say('plugins.design.ui.nothingIsSavedUntilYou', 'Nothing is saved until you save.') : say('plugins.design.ui.nothingIsSavedUntilYouChoose', 'Nothing is saved until you choose Save in the preview.')}</span></span>
                        {phone ? null : <span className="sp" />}
                        <button type="button" className="dce-btn ghost" onClick={stop}>{say('plugins.design.ui.stop', 'Stop')}</button>
                    </div>
                </div>
            </>
        );
    }

    const nextSessionCursor = sessionPage?.nextCursor;
    const sessionPicker = listsSessions ? (
        <>
            {sessionError ? <p role="alert">{sessionError}</p> : null}
            {sessionError && !sessionPage ? <button type="button" className="dce-btn secondary"
                onClick={() => setSessionError(undefined)}>{say('plugins.design.ui.retry', 'Retry')}</button> : null}
            {sourceSessions?.length ? (
                <label>{say('plugins.design.ui.sourceSession', 'Source Session')} <select aria-label={say('plugins.design.ui.sourceSession', 'Source Session')} value={chosenSession?.sessionId ?? ''} onChange={event => setSelectedSessionId(event.target.value)}>
                    {!chosenSession ? <option value="">{say('plugins.design.ui.chooseASession', 'Choose a Session')}</option> : null}
                    {sourceSessions.map(session => <option key={session.address.sessionId} value={session.address.sessionId}>{session.title}</option>)}
                </select></label>
            ) : sessionError || nextSessionCursor ? null : sourceSessions
                ? <p role="status">{say('plugins.design.ui.openASessionToRead', 'Open a Session {sessionScopeLabel} to read the website or window.', { sessionScopeLabel })}</p>
                : <p role="status">{say('plugins.design.ui.findingSessions', 'Finding Sessions {sessionScopeLabel}…', { sessionScopeLabel })}</p>}
            {nextSessionCursor ? <button type="button" className="dce-btn secondary" disabled={requestedCursor !== undefined} onClick={() => {
                if (chosenSession) setSelectedSessionId(chosenSession.sessionId);
                setRequestedCursor(nextSessionCursor);
            }}>{requestedCursor === undefined ? say('plugins.design.ui.loadMore', 'Load more') : say('plugins.design.ui.loading2', 'Loading…')}</button> : null}
        </>
    ) : null;
    return (
        <>
            <div className="dss-scrim" />
            <div className={`dss-modal${sheet}${phone ? ' large dss-sheetb' : ''}`} role="dialog" aria-label={say('plugins.design.ui.newDesignSystem', 'New design system')} onPaste={onPaste}>
                {phone ? <div className="dss-grab" /> : null}
                <div className="dss-mh">
                    <div className="x">
                        <h2>{say('plugins.design.ui.newDesignSystem', 'New design system')}</h2>
                        <p>{references.length
                            ? phone ? say('plugins.design.ui.referencesEachIsReadOn', '{count} references · each is read on its own', { count: references.length }) : `${sayCount(references.length, ['plugins.design.ui.1Reference', '1 reference'], ['plugins.design.ui.references', '{count} references'])}. ${say('plugins.design.ui.eachIsReadOnIts', 'Each is read on its own, then one source is proposed per aspect; you can swap any of them in the preview.')}`
                            : phone ? say('plugins.design.ui.bringWhatYouLoveTry', 'Bring what you love; try it before saving.') : say('plugins.design.ui.bringWhatYouLoveEach', 'Bring what you love. Each reference is read, then you try the result on your own screens before anything is saved.')}</p>
                    </div>
                    <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} onClick={props.onClose}><DesignIcon name="x" /></button>
                </div>
                <div className="dss-cb">
                    <div className={`dss-dz${references.length ? ' has' : ''}${over ? ' over' : ''}`} aria-label={say('plugins.design.ui.dropOrPasteReferences', 'Drop or paste references')}
                        onDragOver={event => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
                        {references.length ? (
                            <>
                                <div className="dss-atts">
                                    {references.map(reference => (
                                        <div key={reference.id} className="dss-att">
                                            <Thumb reference={reference} />
                                            <span className="x"><b>{reference.name}</b><span>{phone ? reference.detail.split(' · ')[0] : reference.detail}</span></span>
                                            {phone ? null : reference.colours?.length ? <span className="dss-read">{reference.colours.map(colour => <i key={colour} style={{ background: colour }} />)}</span>
                                                : <span className="dss-read q">{say('plugins.design.ui.onExtract', 'on Extract')}</span>}
                                            <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.remove2', 'Remove {name}', { name: reference.name })} onClick={() => setReferences(current => current.filter(item => item.id !== reference.id))}><DesignIcon name="x" /></button>
                                        </div>
                                    ))}
                                </div>
                                <div className="dss-more2"><DesignIcon name="drop" /><span>{phone ? say('plugins.design.ui.addMore', 'Add more') : say('plugins.design.ui.dropOrPasteToAdd', 'Drop or paste to add more')}{phone ? null : <> · <button type="button" onClick={() => setOpen('screenshot')}>{say('plugins.design.ui.chooseFiles', 'Choose files')}</button></>}</span></div>
                            </>
                        ) : (
                            <>
                                <span className="ic"><DesignIcon name="drop" /></span>
                                <b>{phone ? say('plugins.design.ui.addScreenshotsOrALink', 'Add screenshots or a link') : say('plugins.design.ui.dropScreenshotsOrPasteA', 'Drop screenshots, or paste a URL')}</b>
                                <span className="s">{say('plugins.design.ui.orPickASourceBelow', 'or pick a source below')}{phone ? null : <> · <button type="button" onClick={() => setOpen('screenshot')}>{say('plugins.design.ui.chooseFiles', 'Choose files')}</button> · <span className="dss-k">⌘V</span></>}</span>
                                {phone ? <span className="ways"><button type="button" className="w" onClick={() => setOpen('screenshot')}><DesignIcon name="image" />{say('plugins.design.ui.photos', 'Photos')}</button>
                                    <button type="button" className="w" onClick={() => setOpen('screenshot')}><DesignIcon name="file" />{say('plugins.design.ui.files', 'Files')}</button>
                                    <button type="button" className="w" onClick={() => setOpen('website')}><DesignIcon name="clip" />{say('plugins.design.ui.paste', 'Paste')}</button></span> : null}
                            </>
                        )}
                    </div>
                    {refused ? <p className="dss-err" role="alert">{refused}</p> : null}
                    <div className="dss-srch">{references.length ? say('plugins.design.ui.addFromASource', 'Add from a source') : say('plugins.design.ui.sources', 'Sources')}</div>
                    <div className="dss-scs">
                        {SOURCE_CARDS.map(card => (
                            <button key={card.kind} type="button" className="dss-sc" aria-expanded={open === card.kind} aria-label={card.title} onClick={() => setOpen(open === card.kind ? null : card.kind)}>
                                <span className="g"><DesignIcon name={SOURCE_GLYPH[card.kind]} />{card.see ? <em><DesignIcon name="eye" /></em> : null}</span>
                                <span className="x"><b>{phone ? card.short : card.title}</b><span>{card.kind === 'repo' && props.projectName ? say('plugins.design.ui.foundIn', 'Found in {projectName}', { projectName: props.projectName }) : card.line}</span></span>
                            </button>
                        ))}
                    </div>
                    {windowDrawerOpen ? sessionPicker : null}
                    {open ? <Drawer key={windowDrawerOpen ? `${open}:${chosenSession?.sessionId ?? ''}` : open}
                        kind={open} props={props} machineId={windowMachine} sourceSession={chosenSession}
                        onAdd={add} onFiles={acceptFiles} /> : null}
                    {windowDrawerOpen ? null : sessionPicker}
                </div>
                <div className="dss-mf">
                    {props.onBrowseRegistry ? <button type="button" className="dce-btn secondary" onClick={props.onBrowseRegistry}>{say('plugins.design.ui.addFromRegistry', 'Add from registry')}</button> : null}
                    {phone ? null : <><span className="sp" /><button type="button" className="dce-btn ghost" onClick={props.onClose}>{say('plugins.design.ui.cancel', 'Cancel')}</button></>}
                    <button type="button" className={`dce-btn primary${phone ? ' wide' : ''}`} disabled={!references.length || (needsSession && !chosenSession)} onClick={start}><DesignIcon name="wand" />{label}</button>
                    {phone ? <span className="dim"><DesignIcon name="lock" /><span>{say('plugins.design.ui.nothingIsSavedUntilYouSave', 'Nothing is saved until you save')}</span></span> : null}
                </div>
            </div>
        </>
    );
}
