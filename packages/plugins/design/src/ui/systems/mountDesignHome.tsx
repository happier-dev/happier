import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { computeSha256HexDigest, isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import type { DesignSystemV1 } from '../../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { extractDesignEvidence } from '../../sources/extractDesignEvidence.js';
import { useDesignAppearance, type DesignAppearanceSource } from '../designAppearance.js';
import { listDesignArtifacts, readDesignSystemDocument, readDesignWorkDocument, type DesignArtifactBinary } from '../designArtifactReads.js';
import { DesignForm } from '../DesignForm.js';
import { DesignFramePreview, designImageResolver } from '../designPanelCard.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignIcon } from '../editor/designIcons.js';
import { DesignMenu } from '../editor/DesignMenu.js';
import { listDesignProjects } from '../editor/DesignWorkTitle.js';
import { frameIdsUnder } from '../editor/designWorkProjection.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import { errorMessage, readBlendResult, type DesignBlendOutcome, type ExecuteDesignAction } from './DesignSystemCreate.js';
import { SpecimenCover } from './designSystemSpecimens.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import { designMarkdownSections, readWebsiteUrl, savedDesignSystemOutcome, specimenPalette } from './designSystemsModel.js';
import { refineOutcome } from './ProjectDesignPage.js';

type HomeProps = Readonly<{
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    /** The hosted page's Artifact byte carrier, for Works and systems saved as Design packages. */
    binary?: DesignArtifactBinary;
    serverId: string;
    phone: boolean;
    /** The host's current colour scheme (`surface.colorScheme`). */
    mode: 'light' | 'dark';
    systemId?: string;
    onOpenWork(id: string): Promise<void>;
    replaceLocation(subPath: string, backLocation?: string): Promise<boolean>;
}>;

type CatalogRow = Readonly<{ id: string; title: string; project?: string; team: boolean; updatedAt: number }>;
type CatalogKind = 'work' | 'system';
type CatalogFilter = 'all' | 'team' | 'project' | 'system';

function useCatalog({ executeAction, signal }: Pick<HomeProps, 'executeAction' | 'signal'>, kind: string, title: string) {
    const [rows, setRows] = useState<readonly CatalogRow[]>([]);
    const [cursor, setCursor] = useState<string>();
    const [pending, setPending] = useState(true);
    const [error, setError] = useState<string>();

    async function load(after?: string) {
        setPending(true);
        setError(undefined);
        try {
            const result = await listDesignArtifacts(executeAction, kind, after ? { cursor: after } : {}, { signal });
            if (signal.aborted) return;
            if (!isRecord(result) || !Array.isArray(result.items)) throw new Error(`${title} could not be listed.`);
            const items = result.items.flatMap((item: unknown): CatalogRow[] =>
                isRecord(item) && typeof item.artifactId === 'string' && isRecord(item.header)
                    && typeof item.header.title === 'string' ? [{
                        id: item.artifactId, title: item.header.title,
                        project: typeof item.header.projectKey === 'string' ? item.header.projectKey : undefined,
                        team: isRecord(item.sharedWithTeamScope),
                        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
                    }] : []);
            setRows(previous => after ? [...previous, ...items] : items);
            setCursor(typeof result.nextCursor === 'string' ? result.nextCursor : undefined);
        } catch (reason) {
            if (!signal.aborted) setError(errorMessage(reason, `${title} could not be listed.`));
        } finally {
            if (!signal.aborted) setPending(false);
        }
    }

    useEffect(() => { void load(); }, []); // One page read on opening this catalog.
    return { rows, cursor, pending, error, load };
}

function readSystem({ executeAction, binary, signal }: Pick<HomeProps, 'executeAction' | 'binary' | 'signal'>, artifactId: string) {
    return readDesignSystemDocument(executeAction, binary, artifactId, {}, { signal });
}

type CatalogCover =
    | { kind: 'work'; work: DesignWorkV1; frameIds: readonly string[]; resolveAsset: (assetId: string) => string | null }
    | { kind: 'system'; system: DesignSystemV1; tokenCount: number };

/**
 * The page's Artifact byte carrier holds one opened Artifact at a time: opening another releases a pending byte read.
 * Covers therefore open and read one after another, each read completing before the next cover opens (R4 M-N2).
 */
type CoverReads = <T>(read: () => Promise<T>) => Promise<T>;
function createCoverReads(): CoverReads {
    let tail: Promise<unknown> = Promise.resolve();
    return read => {
        const next = tail.then(read, read);
        tail = next.catch(() => undefined);
        return next;
    };
}
const CoverReadsContext = createContext<CoverReads>(read => read());

/** A linked Work names its Project as the host's Project list does; it never prints the Project's key. */
const LINKED_PROJECT = 'Linked to a Project';

function CatalogCard({ row, kind, executeAction, binary, signal, mode, projectLabel, visible, opening, onOpen }: Pick<HomeProps, 'executeAction' | 'binary' | 'signal' | 'mode'> & {
    row: CatalogRow; kind: CatalogKind; projectLabel?: string; visible: boolean; opening: boolean; onOpen(id: string): void;
}) {
    const coverRef = useRef<HTMLSpanElement>(null);
    const readCover = useContext(CoverReadsContext);
    const [cover, setCover] = useState<CatalogCover>();
    const [unavailable, setUnavailable] = useState(false);
    const metaId = useId();
    useEffect(() => {
        const element = coverRef.current;
        if (!element) return;
        const request = new AbortController();
        const readSignal = AbortSignal.any([signal, request.signal]);
        const loadCover = async () => {
            try {
                if (kind === 'system') {
                    const { system } = await readCover(() => readSystem({ executeAction, binary, signal: readSignal }, row.id));
                    const tokenCount = new Set(system.tokenModes.flatMap(mode => Object.keys(mode.tokens))).size;
                    if (!readSignal.aborted) setCover({ kind, system, tokenCount });
                } else {
                    // The stored Work, as the Studio opens it: the host's Artifact read settles without a Machine receiver.
                    // Its packaged images draw as data URLs, the same way the Studio draws them.
                    const { work, media } = await readCover(() => readDesignWorkDocument(executeAction, binary, row.id, {}, { signal: readSignal }));
                    const frameIds = work.roots.flatMap(id => frameIdsUnder(work, id));
                    if (!readSignal.aborted) setCover({ kind, work, frameIds, resolveAsset: designImageResolver(() => media?.assets) });
                }
            } catch {
                if (!readSignal.aborted) setUnavailable(true);
            }
        };
        // The list provides headers. Only a visible cover needs to resolve its saved body.
        const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer?.disconnect();
            void loadCover();
        });
        if (observer) observer.observe(element);
        else void loadCover();
        return () => { observer?.disconnect(); request.abort(); };
    }, [binary, executeAction, kind, row.id, signal]);
    const count = cover?.kind === 'work' ? cover.frameIds.length : cover?.tokenCount;
    const unit = kind === 'work' ? 'frame' : 'token';
    const frameId = cover?.kind === 'work' ? cover.frameIds[0] : undefined;
    return <button type="button" className="dss-home-card" hidden={!visible} disabled={opening}
        aria-label={row.title} aria-describedby={metaId} onClick={() => onOpen(row.id)}>
        <span className="dss-home-cover" ref={coverRef} aria-hidden="true" inert>
            {cover?.kind === 'system' ? <SpecimenCover palette={specimenPalette(cover.system.tokenModes, mode)} />
                : cover?.kind === 'work' && frameId ? <DesignFramePreview work={cover.work} frameId={frameId} fit="content"
                    resolveAsset={cover.resolveAsset} modeId={cover.work.themeModes.find(theme => theme.kind === mode)?.id ?? null} height={0} />
                : <DesignIcon name={kind === 'system' ? 'palette' : 'frame'} />}
        </span>
        <b>{row.title}</b>
        <span id={metaId} className="dss-home-meta">
            {row.project ? <span>{projectLabel ?? LINKED_PROJECT}</span> : kind === 'work' ? <span>Not linked to a Project</span> : null}
            {count !== undefined ? <span>{count} {unit}{count === 1 ? '' : 's'}</span> : null}
            {cover?.kind === 'system' && cover.system.designMarkdown.trim() ? <span>from DESIGN.md</span> : null}
            {row.team ? <span>Shared with Team</span> : null}
            {unavailable ? <span>Preview unavailable</span> : null}
        </span>
    </button>;
}

type CatalogEmpty = Readonly<{ icon: 'frame' | 'palette'; title: string; line: string; action: ReactNode }>;

function CatalogSection({ catalog, kind, title, empty, props, projectLabels, rows, matches, shown, searching, opening, onOpen }: {
    catalog: ReturnType<typeof useCatalog>; kind: CatalogKind; title: string; empty: CatalogEmpty; props: HomeProps;
    projectLabels?: ReadonlyMap<string, string>;
    rows: readonly CatalogRow[]; matches: ReadonlySet<CatalogRow>; shown: boolean; searching: boolean; opening: boolean; onOpen(id: string): void;
}) {
    const loading = catalog.pending && !rows.length;
    return <section className="dss-sec dss-home-sec" hidden={!shown} aria-busy={catalog.pending} aria-label={title}>
        <h2 className="dss-sech">{title}{loading ? null : <em>{matches.size}</em>}</h2>
        {loading ? <div className="dss-home-grid" aria-hidden="true">
            {[0, 1, 2, 3].map(index => <span key={index} className="dss-home-card sk"><span className="dss-home-cover" /><i /><i /></span>)}
        </div> : null}
        <div className="dss-home-grid">
            {rows.map(row => <CatalogCard key={row.id} {...props} row={row} kind={kind}
                projectLabel={row.project ? projectLabels?.get(row.project) : undefined} visible={shown && matches.has(row)} opening={opening} onOpen={onOpen} />)}
        </div>
        {catalog.error ? <div className="dss-home-banner" role="alert"><DesignIcon name="warn" /><span>{catalog.error}</span>
            <button type="button" className="dce-btn secondary" onClick={() => void catalog.load(catalog.cursor)}>Try again</button>
        </div> : catalog.pending || matches.size ? null : rows.length || searching ? <p className="dss-home-none">No matching designs.</p>
            : <div className="dss-home-empty">
                <span className="g" aria-hidden="true"><DesignIcon name={empty.icon} /></span>
                <span className="x"><b>{empty.title}</b><span>{empty.line}</span></span>
                {empty.action}
            </div>}
        {catalog.cursor && !catalog.error ? <div className="dss-more">
            <button type="button" className="dce-btn ghost" disabled={catalog.pending} onClick={() => void catalog.load(catalog.cursor)}>Show more</button>
        </div> : null}
    </section>;
}

/** New design creates an Untitled Work at once and opens it in the Studio; a failure stays on screen with Retry. */
function useNewDesign({ executeAction, signal }: Pick<HomeProps, 'executeAction' | 'signal'>, onOpenWork: (id: string) => Promise<void>) {
    const [creating, setCreating] = useState(false);
    const [problem, setProblem] = useState<Readonly<{ message: string; retry: boolean }>>();
    async function create() {
        if (creating) return;
        setCreating(true);
        setProblem(undefined);
        try {
            const created = await executeAction(DESIGN_ACTION_IDS.create, { title: UNTITLED_DESIGN }, { signal });
            if (signal.aborted) return;
            if (isPluginActionApprovalRequestCreated(created)) {
                setProblem({ message: 'Approve the request to finish creating your design.', retry: false });
                return;
            }
            if (!isRecord(created) || typeof created.artifactId !== 'string') throw new Error('Design work could not be created.');
            await onOpenWork(created.artifactId);
        } catch (reason) {
            if (!signal.aborted) setProblem({ message: errorMessage(reason, 'Design work could not be created.'), retry: true });
        } finally {
            if (!signal.aborted) setCreating(false);
        }
    }
    return { creating, problem, create };
}

const UNTITLED_DESIGN = 'Untitled design';

/**
 * A Project without its own label is listed by its checkout path; like the host's Project list, a card names it by
 * the checkout folder. A label the person gave the Project is shown as it is.
 */
function projectCardLabel(label: string) {
    if (!/^(?:[/\\~]|[A-Za-z]:[/\\])/u.test(label)) return label;
    return label.split(/[/\\]+/u).filter(Boolean).at(-1) ?? label;
}

/**
 * The host's Project list names linked Works (the Studio title's owner, `listDesignProjects`). It is read once, and
 * only when a listed Work is linked to a Project; an unnamed Project stays "Linked to a Project".
 */
function useProjectLabels({ executeAction, serverId, signal }: Pick<HomeProps, 'executeAction' | 'serverId' | 'signal'>, wanted: boolean) {
    const [labels, setLabels] = useState<ReadonlyMap<string, string>>();
    const requested = useRef(false);
    useEffect(() => {
        if (!wanted || requested.current) return;
        requested.current = true;
        void listDesignProjects(executeAction, serverId, signal).then(
            ({ projects }) => { if (!signal.aborted) setLabels(new Map(projects.map(project => [project.projectKey, projectCardLabel(project.label)]))); },
            () => { if (!signal.aborted) setLabels(new Map()); });
    }, [executeAction, serverId, signal, wanted]);
    return labels;
}

/** Design Lab library-empty "Or start from": each starter is one press into an existing owner. */
function HomeStarters({ phone, busy, onImport, onBlank, onRedesign }: {
    phone: boolean; busy: boolean; onImport(): void; onBlank(): void; onRedesign(url: URL): Promise<string>;
}) {
    const [asking, setAsking] = useState(false);
    const [draft, setDraft] = useState('');
    const [outcome, setOutcome] = useState<string>();
    const [sending, setSending] = useState(false);
    const url = readWebsiteUrl(draft);
    const send = () => {
        if (!url || sending) return;
        setSending(true);
        setOutcome(undefined);
        void onRedesign(url).then(setOutcome, reason => setOutcome(errorMessage(reason, 'The request could not be sent.')))
            .finally(() => setSending(false));
    };
    return <section className="dss-home-starts" aria-label="Or start from">
        {phone ? null : <h2>Or start from</h2>}
        <div className="row">
            <button type="button" className="dss-home-start" disabled={busy} onClick={onImport}>
                <span className="g" aria-hidden="true"><DesignIcon name="markdown" /></span>
                <span className="x"><b>From a Project’s DESIGN.md</b><span>Bring in its tokens, type and voice</span></span>
            </button>
            <button type="button" className="dss-home-start" disabled={busy} aria-expanded={asking} onClick={() => setAsking(true)}>
                <span className="g" aria-hidden="true"><DesignIcon name="globe" /></span>
                <span className="x"><b>Redesign a live page</b><span>Paste a URL; your agent rebuilds it as frames</span></span>
            </button>
            <button type="button" className="dss-home-start" disabled={busy} onClick={onBlank}>
                <span className="g" aria-hidden="true"><DesignIcon name="frame" /></span>
                <span className="x"><b>Blank canvas</b><span>Desktop and phone frames, ready to sketch</span></span>
            </button>
        </div>
        {asking ? <DesignForm className="dss-home-url" onSubmit={send}>
            <label className="dce-f"><input type="text" inputMode="url" autoComplete="url" aria-label="Page URL" placeholder="example.com/pricing" autoFocus value={draft}
                onChange={event => setDraft(event.target.value)} /></label>
            <button type="submit" className="dce-btn primary" disabled={!url || sending}>{sending ? 'Sending…' : 'Redesign'}</button>
        </DesignForm> : null}
        {outcome ? <p className="dss-home-none" role="status">{outcome}</p> : null}
    </section>;
}
const SORTS = [['recent', 'Recently edited'], ['name', 'Name']] as const;

/** The first-run invitation (Design Lab library-empty): the agent's hand sketching between two frames. */
function HomeInvitation({ actions }: { actions: ReactNode }) {
    return <div className="dss-home-invite">
        <div className="art" aria-hidden="true">
            <span className="lbl">Home · Desktop</span>
            <span className="f f1"><i style={{ top: 18, width: '40%' }} /><i style={{ top: 30, right: 60 }} /><i className="blk" /></span>
            <span className="f f2"><i style={{ top: 14, left: 8, right: 16 }} /><i style={{ top: 24, left: 8, right: 8 }} /></span>
            <svg className="sk" width="340" height="150" viewBox="0 0 340 150">
                <path d="M58 112 C 90 96, 120 124, 156 104 S 196 92, 212 84" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="2 5" />
                <path d="M212 76 l0 14 l4 -4 l3 6 l2 -1 l-3 -6 l5 0 z" fill="currentColor" />
            </svg>
        </div>
        <h2>Design right next to your code</h2>
        <p>Sketch screens with your agents, tune the tokens, and hand finished frames to a session that builds them.</p>
        <div className="acts">{actions}</div>
    </div>;
}

function HomeLibrary({ props, opening, onOpenWork, onOpenSystem, onImport }: {
    props: HomeProps; opening: boolean;
    onOpenWork(id: string): Promise<void>; onOpenSystem(id: string): void; onImport(file: File): void;
}) {
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<CatalogFilter>('all');
    const [sort, setSort] = useState<'recent' | 'name'>('recent');
    const [view, setView] = useState<'grid' | 'list'>('grid');
    const file = useRef<HTMLInputElement>(null);
    const works = useCatalog(props, DESIGN_WORK_ARTIFACT_KIND_V1, 'Design works');
    const systems = useCatalog(props, DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Design systems');
    const projectLabels = useProjectLabels(props, works.rows.some(row => row.project));
    const newDesign = useNewDesign(props, onOpenWork);
    const busy = opening || newDesign.creating;
    const search = query.trim().toLowerCase();
    const searchRows = (rows: readonly CatalogRow[]) => search
        ? rows.filter(row => row.title.toLowerCase().includes(search)
            || (row.project && projectLabels?.get(row.project)?.toLowerCase().includes(search))) : rows;
    const workResults = searchRows(works.rows);
    const systemResults = searchRows(systems.rows);
    const matching = (rows: readonly CatalogRow[], kind: CatalogKind, scope: CatalogFilter) => rows.filter(row =>
        scope === 'all' || (scope === 'system' && kind === 'system') || (scope === 'team' && row.team) || (scope === 'project' && row.project));
    const ordered = (catalog: typeof works) => [...catalog.rows].sort((a, b) => sort === 'name'
        ? a.title.localeCompare(b.title) : b.updatedAt - a.updatedAt);
    const filters = [['all', 'All'], ['team', 'Shared with Team'], ['project', 'Linked to a Project'], ['system', 'Design systems']] as const;
    const sortLabel = SORTS.find(([id]) => id === sort)![1];
    const firstRun = !works.pending && !systems.pending && !works.error && !systems.error && !works.rows.length && !systems.rows.length;
    const newButton = (className: string) => <button type="button" className={`dce-btn ${className}`} disabled={busy}
        aria-busy={newDesign.creating} onClick={() => void newDesign.create()}>
        {newDesign.creating ? <i className="dce-spin" aria-hidden="true" /> : <DesignIcon name="plus" />}
        {newDesign.creating ? 'Creating…' : 'New design'}
    </button>;
    const importButton = (className: string) => <button type="button" className={`dce-btn ${className}`} disabled={busy} onClick={() => file.current?.click()}>
        <DesignIcon name="markdown" />Import DESIGN.md
    </button>;
    const { phone } = props;
    // Phone (Design Lab library-all-390): the title row keeps only "…" (Import); the floating + creates a Work.
    const phoneActions = <DesignMenu label="More actions" triggerClassName="dce-ib dss-home-more" align="end" trigger={<DesignIcon name="more" />}>
        {close => <button type="button" role="menuitem" className="dce-mi2" disabled={busy} onClick={() => { close(); file.current?.click(); }}>
            <DesignIcon name="markdown" /><span className="t">Import DESIGN.md</span>
        </button>}
    </DesignMenu>;
    const redesign = async (url: URL) => refineOutcome(await props.executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
        v: 1, sessionChoice: { kind: 'configured' }, delivery: 'configured',
        input: { text: `Redesign ${url.href} as frames in a new Design work.` },
        idempotencyKey: `design-redesign:${globalThis.crypto.randomUUID()}`,
    }, { signal: props.signal }));
    return <div className={`dss-col dss-home ${view}`}>
        <header className="dss-sh1">
            <div className="t">
                <h1>Design</h1>
                <p>Screens and design systems you and your agents shape together, next to the code.</p>
            </div>
            <input ref={file} type="file" accept=".md,text/markdown" hidden onChange={event => {
                const selected = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (selected) onImport(selected);
            }} />
            {firstRun ? null : phone ? phoneActions : <div className="dss-home-actions">{importButton('secondary')}{newButton('primary')}</div>}
        </header>
        {newDesign.problem ? <div className="dss-home-banner" role={newDesign.problem.retry ? 'alert' : 'status'}>
            <DesignIcon name={newDesign.problem.retry ? 'warn' : 'clip'} /><span>{newDesign.problem.message}</span>
            {newDesign.problem.retry ? <button type="button" className="dce-btn secondary" disabled={busy} onClick={() => void newDesign.create()}>Retry</button> : null}
        </div> : null}
        {firstRun ? <>
            <HomeInvitation actions={<>{newButton('primary')}{importButton('ghost')}</>} />
            <HomeStarters phone={phone} busy={busy} onImport={() => file.current?.click()} onBlank={() => void newDesign.create()} onRedesign={redesign} />
        </> : <>
            <div className="dss-home-toolbar">
                <label className="dss-home-search"><DesignIcon name="search" />
                    <input type="search" aria-label="Search designs" placeholder="Search designs" value={query} onChange={event => setQuery(event.target.value)} />
                </label>
                <div className="dss-home-filters" role="group" aria-label="Filter designs">
                    {filters.map(([id, label]) => <button key={id} type="button" className="dss-home-chip" aria-pressed={id === filter} onClick={() => setFilter(id)}>
                        {label} <em>{matching(workResults, 'work', id).length + matching(systemResults, 'system', id).length}</em>
                    </button>)}
                </div>
                <span className="sp" />
                <DesignMenu label="Sort designs" triggerLabel={`Sort designs: ${sortLabel}`} triggerClassName="dss-home-sel" menuClassName="dss-home-sortmenu" align="end"
                    trigger={<><span>{sortLabel}</span><DesignIcon name="chevUD" /></>}>
                    {close => SORTS.map(([id, label]) => <button key={id} type="button" role="menuitemradio" aria-checked={id === sort}
                        className={`dce-mi2${id === sort ? ' on' : ''}`} onClick={() => { setSort(id); close(); }}>
                        <span className="t">{label}</span>{id === sort ? <DesignIcon name="check" /> : null}
                    </button>)}
                </DesignMenu>
                <div className="dce-seg" role="group" aria-label="Catalog view">
                    {(['grid', 'list'] as const).map(value => <button key={value} type="button" className={value === view ? 'on' : ''}
                        aria-label={value === 'grid' ? 'Grid view' : 'List view'} aria-pressed={value === view} onClick={() => setView(value)}>
                        <DesignIcon name={value === 'grid' ? 'grid' : 'list'} />
                    </button>)}
                </div>
            </div>
            <CatalogSection catalog={works} props={props} projectLabels={projectLabels} kind="work" title="Works" rows={ordered(works)} searching={!!search}
                empty={{ icon: 'frame', title: 'No designs yet', line: 'Start a canvas and sketch screens with your agents.', action: newButton('secondary') }}
                matches={new Set(matching(workResults, 'work', filter))} shown={filter !== 'system'} opening={busy} onOpen={id => void onOpenWork(id)} />
            <CatalogSection catalog={systems} props={props} kind="system" title="Design systems" rows={ordered(systems)} searching={!!search}
                empty={{ icon: 'palette', title: 'No design systems yet', line: 'Import a DESIGN.md to bring your tokens and voice along.', action: importButton('secondary') }}
                matches={new Set(matching(systemResults, 'system', filter))} shown opening={busy} onOpen={onOpenSystem} />
            {phone ? <button type="button" className="dss-home-fab" aria-label="New design" aria-busy={newDesign.creating} disabled={busy}
                onClick={() => void newDesign.create()}>
                {newDesign.creating ? <i className="dce-spin" aria-hidden="true" /> : <DesignIcon name="plus" />}
            </button> : null}
        </>}
    </div>;
}

function OpenedSystem({ executeAction, signal, phone, mode, artifactId, onBack }: Pick<HomeProps, 'executeAction' | 'signal' | 'phone' | 'mode'> & {
    artifactId: string; onBack(): void;
}) {
    const [opened, setOpened] = useState<{ title: string; outcome: DesignBlendOutcome }>();
    const [error, setError] = useState<string>();
    useEffect(() => {
        const request = new AbortController();
        const readSignal = AbortSignal.any([signal, request.signal]);
        void readSystem({ executeAction, signal: readSignal }, artifactId).then(({ title, system }) => {
            if (!readSignal.aborted) setOpened({ title, outcome: savedDesignSystemOutcome(system) });
        }).catch(reason => {
            if (!readSignal.aborted) setError(errorMessage(reason, 'The design system could not be opened.'));
        });
        return () => request.abort();
    }, [artifactId, executeAction, signal]);
    return opened ? <DesignSoulPreview {...opened} executeAction={executeAction} signal={signal}
        phone={phone} initialMode={mode} saveLabel="Save design system" onBack={onBack} />
        : <div className="dss-col"><button type="button" className="dce-btn ghost" onClick={onBack}>Back to Design</button>
            <p role={error ? 'alert' : 'status'}>{error ?? 'Loading design system…'}</p></div>;
}

function DesignHome(props: HomeProps) {
    const { executeAction, signal, onOpenWork, replaceLocation } = props;
    const [systemId, setSystemId] = useState(props.systemId);
    const [imported, setImported] = useState<{ title: string; outcome: DesignBlendOutcome }>();
    const [opening, setOpening] = useState(false);
    const [error, setError] = useState<string>();
    async function navigate(visit: () => Promise<void>) {
        setOpening(true);
        setError(undefined);
        try {
            await visit();
        } catch (reason) {
            if (!signal.aborted) setError(errorMessage(reason, 'Design could not be opened.'));
        } finally {
            if (!signal.aborted) setOpening(false);
        }
    }
    async function importDesign(file: File) {
        await navigate(async () => {
            const markdown = await file.text();
            if (signal.aborted) return;
            const evidence = extractDesignEvidence({ source: 'repo', locator: file.name,
                revision: computeSha256HexDigest(markdown), designMarkdown: markdown });
            const result = readBlendResult(await executeAction(DESIGN_ACTION_IDS.blend, {
                evidence: [evidence] as unknown as JsonValue,
            }, { signal }));
            const title = designMarkdownSections(result.designMarkdown)[0]?.title ?? file.name;
            if (!signal.aborted) setImported({ title, outcome: savedDesignSystemOutcome(result.system, file.name) });
        });
    }

    return <div className={`dce dss${props.phone ? ' ph' : ''}`}>
        <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_SYSTEMS_CSS} />
        {systemId ? <OpenedSystem key={systemId} {...props} artifactId={systemId} onBack={() => void navigate(async () => {
            if (await replaceLocation('')) setSystemId(undefined);
        })} /> : imported ? <DesignSoulPreview {...imported} executeAction={executeAction} signal={signal}
            phone={props.phone} initialMode={props.mode} saveLabel="Save design system" onBack={() => setImported(undefined)}
            onSave={async outcome => {
                const created = await executeAction('artifact.create', {
                    header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: imported.title }, body: JSON.stringify(outcome.result.system),
                }, { signal });
                if (signal.aborted) return;
                if (isPluginActionApprovalRequestCreated(created)) throw new Error('Approve the request to finish saving the design system.');
                if (!isRecord(created) || typeof created.artifactId !== 'string') throw new Error('The design system could not be saved.');
                setImported(undefined);
            }} /> : <HomeLibrary props={props} opening={opening} onOpenWork={id => navigate(() => onOpenWork(id))}
                onImport={file => void importDesign(file)} onOpenSystem={id => void navigate(async () => {
                    if (await replaceLocation(`system/${encodeURIComponent(id)}`, '')) setSystemId(id);
                })} />}
        {error ? <div className="dss-col"><div className="dss-home-banner" role="alert"><DesignIcon name="warn" /><span>{error}</span></div></div> : null}
    </div>;
}

type MountedHomeProps = Omit<HomeProps, 'phone' | 'mode'> & Readonly<{ appearance: DesignAppearanceSource }>;

/** Home composes for the host's current appearance: a theme switch or a resize to phone width re-renders it in place. */
function MountedDesignHome({ appearance, ...props }: MountedHomeProps) {
    const { phone, mode } = useDesignAppearance(appearance);
    const coverReads = useMemo(createCoverReads, []);
    return <CoverReadsContext.Provider value={coverReads}><DesignHome {...props} phone={phone} mode={mode} /></CoverReadsContext.Provider>;
}

export function mountDesignHome(input: MountedHomeProps & { element: HTMLElement }): () => void {
    const { element, ...props } = input;
    const lifetime = new AbortController();
    const root = createRoot(element);
    root.render(<MountedDesignHome {...props} signal={AbortSignal.any([props.signal, lifetime.signal])} />);
    return () => { lifetime.abort(); root.unmount(); };
}
