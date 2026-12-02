import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';

import { computeSha256HexDigest, isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { ArtifactDocumentV1Schema } from '@happier-dev/plugin-sdk/resources';
import { ProjectsListOutputV1Schema, type ProjectsListOutputV1 } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignSystemV1Schema, type DesignSystemV1 } from '../../artifacts/designSystemV1.js';
import { DesignWorkV1Schema, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { extractDesignEvidence } from '../../sources/extractDesignEvidence.js';
import { DesignFramePreview } from '../designPanelCard.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignIcon } from '../editor/designIcons.js';
import { frameIdsUnder } from '../editor/designWorkProjection.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import { errorMessage, readBlendResult, type DesignBlendOutcome, type ExecuteDesignAction } from './DesignSystemCreate.js';
import { SpecimenCover } from './designSystemSpecimens.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import { designMarkdownSections, savedDesignSystemOutcome, specimenPalette } from './designSystemsModel.js';

type HomeProps = Readonly<{
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    serverId: string;
    phone: boolean;
    mode: 'light' | 'dark';
    systemId?: string;
    onOpenWork(id: string): Promise<void>;
    replaceLocation(subPath: string, backLocation?: string): Promise<boolean>;
}>;

type CatalogRow = Readonly<{ id: string; title: string; project?: string; team: boolean; updatedAt: number }>;
type CatalogKind = 'work' | 'system';
type CatalogFilter = 'all' | 'team' | 'project' | 'system';

function useCatalog({ executeAction, signal }: Pick<HomeProps, 'executeAction' | 'signal'>, action: string, title: string) {
    const [rows, setRows] = useState<readonly CatalogRow[]>([]);
    const [cursor, setCursor] = useState<string>();
    const [pending, setPending] = useState(true);
    const [error, setError] = useState<string>();

    async function load(after?: string) {
        setPending(true);
        setError(undefined);
        try {
            const result = await executeAction(action, after ? { cursor: after } : {}, { signal });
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

async function readSystem({ executeAction, signal }: Pick<HomeProps, 'executeAction' | 'signal'>, artifactId: string) {
    const result = await executeAction('artifact.get', { artifactId }, { signal });
    const artifact = ArtifactDocumentV1Schema.parse(isRecord(result) ? result.artifact : undefined);
    if (artifact.artifactId !== artifactId || artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1 || typeof artifact.body !== 'string') {
        throw new Error('The design system could not be opened.');
    }
    const { title } = artifact.header;
    return { title: typeof title === 'string' ? title : 'Design system', system: DesignSystemV1Schema.parse(JSON.parse(artifact.body)) };
}

type CatalogCover =
    | { kind: 'work'; work: DesignWorkV1; frameIds: readonly string[] }
    | { kind: 'system'; system: DesignSystemV1; tokenCount: number };

function CatalogCard({ row, kind, executeAction, signal, serverId, mode, visible, opening, onOpen }: Pick<HomeProps, 'executeAction' | 'signal' | 'serverId' | 'mode'> & {
    row: CatalogRow; kind: CatalogKind; visible: boolean; opening: boolean; onOpen(id: string): void;
}) {
    const coverRef = useRef<HTMLSpanElement>(null);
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
                    const { system } = await readSystem({ executeAction, signal: readSignal }, row.id);
                    const tokenCount = new Set(system.tokenModes.flatMap(mode => Object.keys(mode.tokens))).size;
                    if (!readSignal.aborted) setCover({ kind, system, tokenCount });
                } else {
                    const result = await executeAction(DESIGN_ACTION_IDS.read, { ref: { serverId, artifactId: row.id } }, { signal: readSignal });
                    const work = DesignWorkV1Schema.parse(isRecord(result) ? result.work : undefined);
                    const frameIds = work.roots.flatMap(id => frameIdsUnder(work, id));
                    if (!readSignal.aborted) setCover({ kind, work, frameIds });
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
    }, [executeAction, kind, row.id, serverId, signal]);
    const count = cover?.kind === 'work' ? cover.frameIds.length : cover?.tokenCount;
    const unit = kind === 'work' ? 'frame' : 'token';
    const frameId = cover?.kind === 'work' ? cover.frameIds[0] : undefined;
    return <button type="button" className="dss-home-card" hidden={!visible} disabled={opening}
        aria-label={row.title} aria-describedby={metaId} onClick={() => onOpen(row.id)}>
        <span className="dss-home-cover" ref={coverRef} aria-hidden="true" inert>
            {cover?.kind === 'system' ? <SpecimenCover palette={specimenPalette(cover.system.tokenModes, mode)} />
                : cover?.kind === 'work' && frameId ? <DesignFramePreview work={cover.work} frameId={frameId}
                    modeId={cover.work.themeModes.find(theme => theme.kind === mode)?.id ?? null} height={0} />
                : <DesignIcon name={kind === 'system' ? 'palette' : 'frame'} />}
        </span>
        <b>{row.title}</b>
        <span id={metaId} className="dss-home-meta">
            {row.project ? <span>{row.project}</span> : kind === 'work' ? <span>Personal scratch</span> : null}
            {count !== undefined ? <span>{count} {unit}{count === 1 ? '' : 's'}</span> : null}
            {row.team ? <span>Shared with Team</span> : null}
            {unavailable ? <span>Preview unavailable</span> : null}
        </span>
    </button>;
}

function CatalogSection({ catalog, kind, title, empty, props, rows, matches, shown, opening, onOpen }: {
    catalog: ReturnType<typeof useCatalog>; kind: CatalogKind; title: string; empty: string; props: HomeProps;
    rows: readonly CatalogRow[]; matches: ReadonlySet<CatalogRow>; shown: boolean; opening: boolean; onOpen(id: string): void;
}) {
    return <section className="dss-sec" hidden={!shown} aria-busy={catalog.pending}>
        <h2 className="dss-sech">{title} <span className="dss-dim">{matches.size}</span></h2>
        <div className="dss-home-grid">
            {rows.map(row => <CatalogCard key={row.id} {...props} row={row} kind={kind}
                visible={shown && matches.has(row)} opening={opening} onOpen={onOpen} />)}
        </div>
        {catalog.error ? <div className="dss-home-status"><span role="alert">{catalog.error}</span>
            <button type="button" className="dce-btn secondary" onClick={() => void catalog.load(catalog.cursor)}>Try again</button>
        </div> : !matches.size ? <p className="dss-home-status">{catalog.pending ? 'Loading…' : rows.length ? 'No matching designs.' : empty}</p> : null}
        {catalog.cursor && !catalog.error ? <div className="dss-more">
            <button type="button" className="dce-btn ghost" disabled={catalog.pending} onClick={() => void catalog.load(catalog.cursor)}>Show more</button>
        </div> : null}
    </section>;
}

function NewDesign({ executeAction, signal, serverId, onOpenWork, onCancel }: Pick<HomeProps, 'executeAction' | 'signal' | 'serverId' | 'onOpenWork'> & {
    onCancel(): void;
}) {
    const [projects, setProjects] = useState<ProjectsListOutputV1['items']>([]);
    const [projectError, setProjectError] = useState<string>();
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState<string>();

    useEffect(() => {
        void executeAction('projects.list', { serverId }, { signal }).then(result => {
            const page = ProjectsListOutputV1Schema.parse(result);
            const projects = new Map<string, ProjectsListOutputV1['items'][number]>();
            for (const item of page.items) {
                const current = projects.get(item.project.projectKey);
                if (!current || (current.sourceId === undefined && item.sourceId !== undefined)) {
                    projects.set(item.project.projectKey, item);
                }
            }
            if (!signal.aborted) {
                setProjects([...projects.values()]);
                if (page.coverage !== 'complete' || page.truncated) setProjectError('Some Projects are unavailable.');
            }
        }).catch(reason => {
            if (!signal.aborted) setProjectError(errorMessage(reason, 'Projects could not be listed.'));
        });
    }, [executeAction, serverId, signal]);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const title = String(values.get('title') ?? '').trim();
        if (!title || creating) return;
        const project = projects.find(item => item.project.projectKey === values.get('project'));
        setCreating(true);
        setError(undefined);
        try {
            const created = await executeAction(DESIGN_ACTION_IDS.create, {
                title, ...(project ? { projectKey: project.project.projectKey } : {}),
                ...(project?.sourceId ? { projectSourceId: project.sourceId } : {}),
            }, { signal });
            if (signal.aborted) return;
            if (isPluginActionApprovalRequestCreated(created)) {
                setError('Approve the request to finish creating your design.');
                return;
            }
            if (!isRecord(created) || typeof created.artifactId !== 'string') throw new Error('Design work could not be created.');
            onCancel();
            await onOpenWork(created.artifactId);
        } catch (reason) {
            if (!signal.aborted) setError(errorMessage(reason, 'Design work could not be created.'));
        } finally {
            if (!signal.aborted) setCreating(false);
        }
    }

    return <form className="dss-sheet" aria-label="New design" onSubmit={event => void submit(event)}>
        <div className="dss-row"><label htmlFor="design-title">Name</label>
            <div className="dce-f"><input id="design-title" name="title" placeholder="Untitled design" required autoFocus /></div>
        </div>
        <div className="dss-row"><label htmlFor="design-project">Project</label>
            <select id="design-project" name="project">
                <option value="">Personal scratch</option>
                {projects.map(item => <option key={item.project.projectKey} value={item.project.projectKey}>{item.label ?? item.rootPath}</option>)}
            </select>
        </div>
        {projectError ? <p className="dss-row" role="status">{projectError}</p> : null}
        {error ? <p className="dss-row" role="alert">{error}</p> : null}
        <div className="dss-row">
            <button type="submit" className="dce-btn primary" disabled={creating}>Create</button>
            <button type="button" className="dce-btn ghost" disabled={creating} onClick={onCancel}>Cancel</button>
        </div>
    </form>;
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

function HomeLibrary({ props, opening, onOpenWork, onOpenSystem, onImport }: {
    props: HomeProps; opening: boolean;
    onOpenWork(id: string): Promise<void>; onOpenSystem(id: string): void; onImport(file: File): void;
}) {
    const [creating, setCreating] = useState(false);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<CatalogFilter>('all');
    const [sort, setSort] = useState<'recent' | 'name'>('recent');
    const [view, setView] = useState<'grid' | 'list'>('grid');
    const file = useRef<HTMLInputElement>(null);
    const works = useCatalog(props, DESIGN_ACTION_IDS.list, 'Design works');
    const systems = useCatalog(props, DESIGN_ACTION_IDS.systemList, 'Design systems');
    const search = query.trim().toLowerCase();
    const searchRows = (rows: readonly CatalogRow[]) => search
        ? rows.filter(row => row.title.toLowerCase().includes(search) || row.project?.toLowerCase().includes(search)) : rows;
    const workResults = searchRows(works.rows);
    const systemResults = searchRows(systems.rows);
    const matching = (rows: readonly CatalogRow[], kind: CatalogKind, scope: CatalogFilter) => rows.filter(row =>
        scope === 'all' || (scope === 'system' && kind === 'system') || (scope === 'team' && row.team) || (scope === 'project' && row.project));
    const ordered = (catalog: typeof works) => [...catalog.rows].sort((a, b) => sort === 'name'
        ? a.title.localeCompare(b.title) : b.updatedAt - a.updatedAt);
    const filters = [['all', 'All'], ['team', 'Shared with Team'], ['project', 'Linked to a Project'], ['system', 'Design systems']] as const;
    return <div className={`dss-col dss-home ${view}`}>
        <header className="dss-sh1">
            <div className="t">
                <h1>Design</h1>
                <p>Screens and design systems you and your agents shape together</p>
            </div>
            <div className="dss-home-actions">
                <input ref={file} type="file" accept=".md,text/markdown" hidden onChange={event => {
                    const selected = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (selected) onImport(selected);
                }} />
                <button type="button" className="dce-btn secondary" disabled={opening} onClick={() => file.current?.click()}>
                    <DesignIcon name="markdown" />Import DESIGN.md
                </button>
                {!creating ? <button type="button" className="dce-btn primary" disabled={opening} onClick={() => setCreating(true)}>
                    <DesignIcon name="plus" />New Design
                </button> : null}
            </div>
        </header>
        {creating ? <NewDesign {...props} onOpenWork={onOpenWork} onCancel={() => setCreating(false)} /> : null}
        <div className="dss-home-toolbar">
            <label className="dce-f dss-home-search"><DesignIcon name="search" />
                <input type="search" aria-label="Search designs" placeholder="Search designs" value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <div className="dss-home-filters" role="group" aria-label="Filter designs">
                {filters.map(([id, label]) => <button key={id} type="button" className="dce-btn secondary" aria-pressed={id === filter} onClick={() => setFilter(id)}>
                    {label} <span>{matching(workResults, 'work', id).length + matching(systemResults, 'system', id).length}</span>
                </button>)}
            </div>
            <select aria-label="Sort designs" value={sort} onChange={event => setSort(event.target.value === 'name' ? 'name' : 'recent')}>
                <option value="recent">Recently edited</option><option value="name">Name</option>
            </select>
            <div className="dce-seg" role="group" aria-label="Catalog view">
                {(['grid', 'list'] as const).map(value => <button key={value} type="button" className={value === view ? 'on' : ''}
                    aria-label={value === 'grid' ? 'Grid view' : 'List view'} aria-pressed={value === view} onClick={() => setView(value)}>
                    <DesignIcon name={value === 'grid' ? 'frame' : 'list'} />
                </button>)}
            </div>
        </div>
        <CatalogSection catalog={works} props={props} kind="work" title="Works" empty="No design work yet." rows={ordered(works)}
            matches={new Set(matching(workResults, 'work', filter))} shown={filter !== 'system'} opening={opening} onOpen={id => void onOpenWork(id)} />
        <CatalogSection catalog={systems} props={props} kind="system" title="Design systems" empty="No design systems yet." rows={ordered(systems)}
            matches={new Set(matching(systemResults, 'system', filter))} shown opening={opening} onOpen={onOpenSystem} />
    </div>;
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
        {error ? <p className="dss-col" role="alert">{error}</p> : null}
    </div>;
}

export function mountDesignHome(input: HomeProps & { element: HTMLElement }): () => void {
    const { element, ...props } = input;
    const lifetime = new AbortController();
    const root = createRoot(element);
    root.render(<DesignHome {...props} signal={AbortSignal.any([props.signal, lifetime.signal])} />);
    return () => { lifetime.abort(); root.unmount(); };
}
