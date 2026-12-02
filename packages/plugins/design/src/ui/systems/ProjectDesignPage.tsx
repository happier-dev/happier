/**
 * The Project's Design tab as a hosted page: reads each fact from its owner once on open and executes the owners'
 * Actions on a press. Facts: the Project Source (attached design system, Project breakpoints, who may change them),
 * the Account's Design preferences (`settings/read`), the design system Artifact, and the Project's works
 * (`work/list`). The create dialog, the Soul preview and the registry browser are views of this one page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PROJECT_SOURCE_READ_ACTION_ID_V1, PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectDesignSystemAttachmentV1, ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignSystemV1Schema, type DesignSystemV1, type DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import type { DesignEvidenceV1 } from '../../sources/designEvidenceV1.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignRegistryBrowser, type DesignRegistryBrowserProps } from './DesignRegistryBrowser.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import {
    DesignSystemCreate, errorMessage, readBlendResult, repoReference,
    type DesignBlendOutcome, type ExecuteDesignAction,
} from './DesignSystemCreate.js';
import { ProjectDesignTab, type ProjectDesignSkillRow, type ProjectDesignSystemCard, type ProjectDesignWorkRow } from './ProjectDesignTab.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import { designMarkdownSections, resolveBreakpointView, type DesignReference, type DesignSourceKind } from './designSystemsModel.js';

export type ProjectDesignView =
    | Readonly<{ kind: 'tab' }>
    | Readonly<{ kind: 'create'; references?: readonly DesignReference[] }>
    | Readonly<{ kind: 'preview'; outcome: DesignBlendOutcome; saved?: boolean }>
    | Readonly<{ kind: 'registry' }>;

export type ProjectDesignPageProps = Readonly<{
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    serverId: string;
    projectKey: string;
    projectName: string;
    /** The Project Source snapshot the surface was opened with (same Home only). */
    source?: ProjectSourceV1;
    machineId?: string;
    checkout?: WorkspaceAddressV1;
    phone: boolean;
    mode: 'light' | 'dark';
    onOpenWork(artifactId: string): void;
    /** Specimen and deep-link entry: which view the page opens on. */
    initialView?: ProjectDesignView;
    /** Skills only render when an owner supplies them. */
    skills?: readonly ProjectDesignSkillRow[];
    registrySeed?: DesignRegistryBrowserProps['initial'];
    /** Specimen only: a swap menu open at rest. */
    previewMenu?: Parameters<typeof DesignSoulPreview>[0]['initialMenu'];
}>;

type Preferences = Readonly<{ breakpoints?: number[]; alwaysIncludePersonalBreakpoints?: boolean }>;

function sourceKindOf(locator: string): DesignSourceKind {
    if (locator.startsWith('workspace:') || locator.startsWith('session:')) return 'repo';
    if (locator.startsWith('computer:')) return 'window';
    if (locator.startsWith('session-media:')) return 'screenshot';
    if (/^https?:/u.test(locator)) return 'website';
    return 'registry';
}

function sourceName(locator: string, projectName: string) {
    const kind = sourceKindOf(locator);
    if (kind === 'repo') return projectName;
    if (kind === 'website') { try { return new URL(locator).host; } catch { return locator; } }
    if (kind === 'registry') return locator.split('#')[1]?.split('/').filter(Boolean).at(-1) ?? locator;
    return kind === 'window' ? 'App window' : 'Screenshots';
}

export function dateLabel(epochMs: number | undefined, now = Date.now()) {
    if (!epochMs) return '';
    const day = 86_400_000;
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    if (epochMs >= start.getTime()) return 'today';
    if (epochMs >= start.getTime() - day) return 'yesterday';
    return new Date(epochMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function faceOf(modes: readonly DesignTokenModeV1[]): readonly [string, string] {
    const tokens = Object.assign({}, ...modes.map(mode => mode.tokens)) as Record<string, string>;
    const body = Object.entries(tokens).find(([key]) => /font-(?:body|family|sans)/u.test(key))?.[1];
    const mono = Object.entries(tokens).find(([key]) => /font-(?:mono|code)/u.test(key))?.[1];
    const first = (value?: string) => value?.split(',')[0]?.replace(/["']/gu, '').trim();
    return [first(body) ?? 'Product face', [first(body), first(mono)].filter(Boolean).join(' · ') || 'System type'];
}

/** The Session handoff's typed result (`session.input.handoff`), said in words; an unknown shape is reported, not guessed. */
export function refineOutcome(result: unknown): string {
    const kind = result !== null && typeof result === 'object' && 'kind' in result ? (result as { kind: unknown }).kind : undefined;
    switch (kind) {
        case 'sendResult': return 'Sent to your Session.';
        case 'creationResult': return 'Sent to a new Session.';
        case 'composed': return 'Ready in the composer; send it when you are.';
        case 'authoringResult': return 'Opened for you to finish and send.';
        case 'approvalPending': return 'Waiting for approval before it is sent.';
        case 'selectionRequired': return 'Choose where to send it.';
        case 'cancelled': return 'Not sent.';
        case 'unavailable': return 'No Session can take this request right now.';
        case 'failed': {
            const failure = (result as { failure?: { message?: unknown } }).failure;
            return typeof failure?.message === 'string' ? failure.message : 'The request could not be sent.';
        }
        default: return 'The request could not be sent.';
    }
}

export function ProjectDesignPage(props: ProjectDesignPageProps) {
    const { executeAction, signal, serverId, projectKey, projectName, phone } = props;
    const options = useMemo(() => ({ signal }), [signal]);
    const [view, setView] = useState<ProjectDesignView>(props.initialView ?? { kind: 'tab' });
    const [source, setSource] = useState<ProjectSourceV1 | undefined>(props.source);
    const [canManage, setCanManage] = useState(false);
    const [preferences, setPreferences] = useState<Preferences>({});
    const [breakpointMessage, setBreakpointMessage] = useState<string>();
    const [system, setSystem] = useState<ProjectDesignTabStateSystem>({ state: 'loading' });
    const [works, setWorks] = useState<readonly ProjectDesignWorkRow[]>([]);
    const [worksState, setWorksState] = useState<'loading' | 'ready' | 'failed'>('loading');
    const [worksMessage, setWorksMessage] = useState<string>();
    const [savedOutcome, setSavedOutcome] = useState<DesignBlendOutcome>();
    const cursor = useRef<string | undefined>(undefined);
    const [hasMore, setHasMore] = useState(false);

    const loadWorks = useCallback(async (append: boolean) => {
        setWorksState('loading');
        try {
            const result = await executeAction(DESIGN_ACTION_IDS.list, { projectKey, ...(append && cursor.current ? { cursor: cursor.current } : {}) }, options) as {
                items?: { artifactId: string; header: { title?: unknown }; updatedAt?: number }[]; nextCursor?: string | null };
            const rows = (result.items ?? []).flatMap(item => typeof item.header?.title === 'string'
                ? [{ id: item.artifactId, title: item.header.title, detail: ['Canvas', dateLabel(item.updatedAt)].filter(Boolean).join(' · ') }] : []);
            setWorks(current => append ? [...current, ...rows] : rows);
            cursor.current = typeof result.nextCursor === 'string' ? result.nextCursor : undefined;
            setHasMore(cursor.current !== undefined);
            setWorksState('ready');
        } catch (error) {
            setWorksMessage(errorMessage(error, 'Design work could not be listed.'));
            setWorksState('failed');
        }
    }, [executeAction, options, projectKey]);

    const presentSavedSystem = useCallback((current: ProjectSourceV1, attachment: ProjectDesignSystemAttachmentV1,
        title: string, parsed: DesignSystemV1, updatedAt?: number) => {
        const tokens = new Set(parsed.tokenModes.flatMap(mode => Object.keys(mode.tokens)));
        const card: ProjectDesignSystemCard = {
            title,
            tokenModes: parsed.tokenModes,
            sources: parsed.provenance.map(entry => ({ kind: sourceKindOf(entry.source), name: sourceName(entry.source, projectName) })),
            sectionCount: designMarkdownSections(parsed.designMarkdown).length,
            tokenCount: tokens.size,
            faces: faceOf(parsed.tokenModes),
            savedLabel: ['Saved', dateLabel(updatedAt), attachment.revision.kind === 'published' ? '· new sessions use the published version' : '· pinned version'].filter(Boolean).join(' '),
            ...(current.owner?.kind === 'team' ? { sharedWith: current.audienceTeams?.[0]?.name ?? 'your Team' } : {}),
        };
        setSystem({ state: 'ready', card });
        // A saved system previews as it is: its references, no plan to swap (the evidence stays with the run).
        setSavedOutcome({ result: { choices: {}, system: parsed, designMarkdown: parsed.designMarkdown }, evidence: [], evidenceOf: {},
            references: card.sources.map((item, index) => ({ id: `saved-${index}`, kind: item.kind, name: item.name, detail: item.name })) });
    }, [projectName]);

    const loadSystem = useCallback(async (current: ProjectSourceV1 | undefined) => {
        const attachment = current?.attachments?.find(entry => entry.purpose === 'design_system');
        if (!current || !attachment) { setSystem({ state: 'none' }); return; }
        try {
            const result = await executeAction('artifact.get', { artifactId: attachment.ref.artifactId, projectSourceId: current.id }, options) as {
                artifact?: { header?: { title?: unknown }; body?: unknown; updatedAt?: number } | null };
            const artifact = result.artifact;
            if (!artifact || typeof artifact.body !== 'string') throw new Error('The design system could not be opened.');
            const parsed = DesignSystemV1Schema.parse(JSON.parse(artifact.body));
            presentSavedSystem(current, attachment, typeof artifact.header?.title === 'string' ? artifact.header.title : 'Design system', parsed, artifact.updatedAt);
        } catch (error) {
            setSystem({ state: 'failed', message: errorMessage(error, 'The design system could not be opened.') });
        }
    }, [executeAction, options, presentSavedSystem]);

    useEffect(() => {
        void executeAction(DESIGN_ACTION_IDS.settings, {}, options).then(result => {
            const preferencesRead = (result as { preferences?: Preferences }).preferences;
            if (preferencesRead) setPreferences(preferencesRead);
        }, () => undefined);
        void loadWorks(false);
        if (!props.source) { void loadSystem(undefined); return; }
        void executeAction(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId: props.source.id }, options).then(result => {
            const read = result as { ok?: boolean; source?: ProjectSourceV1; canManage?: boolean };
            const current = read.ok && read.source ? read.source : props.source;
            setSource(current);
            setCanManage(read.ok === true && read.canManage === true);
            void loadSystem(current);
        }, () => { void loadSystem(props.source); });
    }, []); // eslint-disable-line react-hooks/exhaustive-deps -- one read per fact when the page opens

    const view3 = resolveBreakpointView({ project: source?.designBreakpoints, account: preferences.breakpoints, alwaysIncludePersonal: preferences.alwaysIncludePersonalBreakpoints });
    const projectWidths = view3.chips.filter(chip => !chip.personal).map(chip => chip.width);

    const updateProjectBreakpoints = async (next: number[]) => {
        if (!source) return;
        setBreakpointMessage(undefined);
        try {
            const result = await executeAction(PROJECT_SOURCE_UPDATE_ACTION_ID_V1, { serverId, sourceId: source.id, expectedRevision: source.revision, patch: { designBreakpoints: next } }, options) as { ok?: boolean; source?: ProjectSourceV1; error?: string };
            if (!result.ok || !result.source) throw new Error(result.error === 'source_conflict' ? 'This Project changed. Reload the page to edit its breakpoints.' : 'The breakpoints could not be saved.');
            setSource(result.source);
        } catch (error) { setBreakpointMessage(errorMessage(error, 'The breakpoints could not be saved.')); }
    };
    const setAlwaysInclude = async (next: boolean) => {
        const previous = preferences;
        setPreferences({ ...previous, alwaysIncludePersonalBreakpoints: next });
        setBreakpointMessage(undefined);
        try {
            const result = await executeAction(DESIGN_ACTION_IDS.updateSettings, { alwaysIncludePersonalBreakpoints: next }, options) as { preferences?: Preferences };
            if (result.preferences) setPreferences(result.preferences);
        } catch (error) {
            setPreferences(previous);
            setBreakpointMessage(errorMessage(error, 'Your Design preferences could not be saved.'));
        }
    };

    const save = async (outcome: DesignBlendOutcome) => {
        const title = `${projectName} design system`;
        const created = await executeAction('artifact.create', { header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title }, body: JSON.stringify(outcome.result.system) }, options) as {
            artifactId?: string; revision?: { bodyVersion?: number } };
        if (!created.artifactId || !created.revision?.bodyVersion) throw new Error('The design system could not be saved.');
        if (source) {
            const attached = await executeAction(DESIGN_ACTION_IDS.attach, { serverId, sourceId: source.id, artifactId: created.artifactId, expectedRevision: source.revision,
                revision: { kind: 'published', bodyVersion: created.revision.bodyVersion } }, options);
            if (isPluginActionApprovalRequestCreated(attached)) throw new Error('Approve the Design System attachment to finish saving.');
            const current = (attached as { source?: ProjectSourceV1 } | null)?.source;
            const attachment = current?.attachments?.find(entry => entry.purpose === 'design_system');
            if (!current || !attachment) throw new Error('The saved Design System attachment is unavailable.');
            setSource(current);
            presentSavedSystem(current, attachment, title, outcome.result.system);
        }
        setView({ kind: 'tab' });
    };

    const blendOne = async (reference: DesignReference, evidence: DesignEvidenceV1) => {
        const result = readBlendResult(await executeAction(DESIGN_ACTION_IDS.blend, { evidence: [evidence] as unknown as JsonValue }, options));
        setView({ kind: 'preview', outcome: { result, evidence: [evidence], references: [reference], evidenceOf: { [reference.id]: evidence.id } } });
    };

    const hasRepo = props.machineId !== undefined;
    const checkout = props.checkout ? { projectKey, workspace: props.checkout } : undefined;
    const tab = (
        <ProjectDesignTab projectName={projectName} phone={phone} mode={props.mode} hasRepo={hasRepo}
            system={system}
            breakpoints={{
                view: view3, canEdit: canManage && source !== undefined, alwaysIncludePersonal: preferences.alwaysIncludePersonalBreakpoints === true,
                personal: preferences.breakpoints?.filter(width => !projectWidths.includes(width)), message: breakpointMessage,
                onRemove: width => void updateProjectBreakpoints(projectWidths.filter(item => item !== width)),
                onAdd: width => void updateProjectBreakpoints([...new Set([...projectWidths, width])].sort((a, b) => b - a)),
                onAlwaysIncludePersonal: next => void setAlwaysInclude(next),
            }}
            works={{ rows: works, state: worksState, message: worksMessage, hasMore,
                onLoadMore: () => void loadWorks(true), onRetry: () => void loadWorks(false), onOpen: props.onOpenWork,
                onCreate: async title => {
                    const created = await executeAction(DESIGN_ACTION_IDS.create, { title, projectKey, ...(source ? { projectSourceId: source.id } : {}) }, options) as { artifactId?: string };
                    if (created.artifactId) props.onOpenWork(created.artifactId);
                } }}
            {...(props.skills ? { skills: { rows: props.skills, onToggle: () => undefined } } : {})}
            onNewSystem={fromRepo => setView({ kind: 'create', ...(fromRepo ? { references: [repoReference(projectName, checkout)] } : {}) })}
            {...(system.state === 'ready' && savedOutcome ? { onOpenPreview: () => setView({ kind: 'preview', outcome: savedOutcome, saved: true }) } : {})}
            {...(system.state === 'ready' ? { onReextract: () => setView({ kind: 'create', ...(hasRepo ? { references: [repoReference(projectName, checkout)] } : {}) }),
                onChange: () => setView({ kind: 'registry' }) } : {})} />
    );

    return (
        <div className={`dce dss${phone ? ' ph' : ''}`}>
            <style>{DESIGN_EDITOR_CSS + DESIGN_SYSTEMS_CSS}</style>
            {view.kind === 'preview' ? (
                <DesignSoulPreview key={view.saved ? 'saved' : 'proposed'} outcome={view.outcome} executeAction={executeAction} signal={signal} title={view.saved && system.state === 'ready' ? system.card.title : `${projectName} design system`} projectName={projectName}
                    phone={phone} initialMode={props.mode} {...(props.previewMenu ? { initialMenu: props.previewMenu } : {})}
                    saveLabel={source ? `Save to ${projectName}` : 'Save design system'} onBack={() => setView({ kind: 'tab' })} {...(view.saved ? {} : { onSave: save })}
                    onRefine={async request => {
                        const title = view.saved && system.state === 'ready' ? system.card.title : `${projectName} design system`;
                        // The host's Session handoff owner: the person's configured destination and delivery decide where it goes.
                        const result = await executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
                            v: 1, sessionChoice: { kind: 'configured' }, delivery: 'configured',
                            input: { text: `Adjust the ${title} for ${projectName}: ${request}` },
                            idempotencyKey: `design-refine:${globalThis.crypto.randomUUID()}`,
                        }, options);
                        return refineOutcome(result);
                    }} />
            ) : view.kind === 'registry' ? (
                <DesignRegistryBrowser executeAction={executeAction} signal={signal} projectName={projectName} phone={phone}
                    {...(props.registrySeed ? { initial: props.registrySeed } : {})} onImported={blendOne} />
            ) : tab}
            {view.kind === 'create' ? (
                <DesignSystemCreate executeAction={executeAction} signal={signal} projectName={projectName} phone={phone}
                    project={{ serverId, projectKey }} {...(checkout ? { checkout } : {})}
                    {...(props.machineId ? { machineId: props.machineId } : {})} {...(view.references ? { initialReferences: view.references } : {})}
                    onClose={() => setView({ kind: 'tab' })} onBlended={outcome => setView({ kind: 'preview', outcome })} />
            ) : null}
        </div>
    );
}

type ProjectDesignTabStateSystem = Parameters<typeof ProjectDesignTab>[0]['system'];
