import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';

import { isRecord } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ProjectsListOutputV1Schema, type ProjectsListOutputV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignSystemV1Schema } from '../../artifacts/designSystemV1.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignIcon } from '../editor/designIcons.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import { errorMessage, type DesignBlendOutcome, type ExecuteDesignAction } from './DesignSystemCreate.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import { savedDesignSystemOutcome } from './designSystemsModel.js';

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

type CatalogRow = Readonly<{ id: string; title: string }>;

function Catalog({ executeAction, signal, action, title, empty, icon, onOpen, opening }: Pick<HomeProps, 'executeAction' | 'signal'> & {
    action: string; title: string; empty: string; icon: 'frame' | 'palette'; opening: boolean; onOpen(id: string): void;
}) {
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
            const items = result.items.flatMap((item: unknown) =>
                isRecord(item) && typeof item.artifactId === 'string' && isRecord(item.header)
                    && typeof item.header.title === 'string' ? [{ id: item.artifactId, title: item.header.title }] : []);
            setRows(previous => after ? [...previous, ...items] : items);
            setCursor(typeof result.nextCursor === 'string' ? result.nextCursor : undefined);
        } catch (reason) {
            if (!signal.aborted) setError(errorMessage(reason, `${title} could not be listed.`));
        } finally {
            if (!signal.aborted) setPending(false);
        }
    }

    useEffect(() => { void load(); }, []); // One page read on opening this catalog.
    return <section className="dss-sec">
        <h2 className="dss-sech">{title}</h2>
        <div className="dss-sheet" aria-busy={pending}>
            {rows.map(row => (
                <button key={row.id} type="button" className="dss-row" disabled={opening} onClick={() => onOpen(row.id)}>
                    <span className="th none"><DesignIcon name={icon} /></span>
                    <span className="x"><b>{row.title}</b></span>
                    <DesignIcon name="chevR" className="cv" />
                </button>
            ))}
            {!rows.length && !error ? <p className="dss-row">{pending ? 'Loading…' : empty}</p> : null}
            {error ? <div className="dss-row"><span role="alert" className="x">{error}</span>
                <button type="button" className="dce-btn secondary" onClick={() => void load(cursor)}>Try again</button>
            </div> : null}
        </div>
        {cursor && !error ? <div className="dss-more">
            <button type="button" className="dce-btn ghost" disabled={pending} onClick={() => void load(cursor)}>Show more</button>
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
        void executeAction('artifact.get', { artifactId }, { signal: readSignal }).then(result => {
            const artifact = ArtifactDocumentV1Schema.parse(isRecord(result) ? result.artifact : undefined);
            if (artifact.artifactId !== artifactId || artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1 || typeof artifact.body !== 'string') {
                throw new Error('The design system could not be opened.');
            }
            const system = DesignSystemV1Schema.parse(JSON.parse(artifact.body));
            if (!readSignal.aborted) setOpened({ title: String(artifact.header.title ?? 'Design system'), outcome: savedDesignSystemOutcome(system) });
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
    const [creating, setCreating] = useState(false);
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
    return <div className={`dce dss${props.phone ? ' ph' : ''}`}>
        <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_SYSTEMS_CSS} />
        {systemId ? <OpenedSystem key={systemId} {...props} artifactId={systemId} onBack={() => void navigate(async () => {
            if (await replaceLocation('')) setSystemId(undefined);
        })} /> : <div className="dss-col">
            <header className="dss-sh1">
                <div className="t">
                    <h1>Design</h1>
                    <p>Screens and design systems you and your agents shape together</p>
                </div>
                {!creating ? <button type="button" className="dce-btn primary" disabled={opening} onClick={() => setCreating(true)}>
                    <DesignIcon name="plus" />New Design
                </button> : null}
            </header>
            {creating ? <NewDesign {...props} onOpenWork={id => navigate(() => onOpenWork(id))} onCancel={() => setCreating(false)} /> : null}
            <Catalog executeAction={executeAction} signal={signal} title="Recent design works" empty="No design work yet." icon="frame"
                action={DESIGN_ACTION_IDS.list} opening={opening} onOpen={id => void navigate(() => onOpenWork(id))} />
            <Catalog executeAction={executeAction} signal={signal} title="Design systems" empty="No design systems yet." icon="palette"
                action={DESIGN_ACTION_IDS.systemList} opening={opening} onOpen={id => void navigate(async () => {
                    if (await replaceLocation(`system/${encodeURIComponent(id)}`, '')) setSystemId(id);
                })} />
        </div>}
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
