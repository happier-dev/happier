/**
 * The Project's Design tab body: the design system this Project's sessions inherit, its default breakpoints (work →
 * Project → Account → Happier), the design works made for it, and (when an owner supplies them) its design skills.
 * Presentational: every fact arrives from its owner through `ProjectDesignPage`; every press is a callback.
 */
import { useState, type FormEvent } from 'react';

import type { DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import { DesignIcon } from '../editor/designIcons.js';
import { SpecimenApp, SpecimenCover, SpecimenStrip } from './designSystemSpecimens.js';
import { BREAKPOINT_LEVEL_NOTE, specimenPalette, type DesignBreakpointView, type DesignSourceKind, type SpecimenPalette } from './designSystemsModel.js';

export type ProjectDesignSystemCard = Readonly<{
    title: string;
    tokenModes: readonly DesignTokenModeV1[];
    sources: readonly Readonly<{ kind: DesignSourceKind; name: string }>[];
    sectionCount: number;
    tokenCount: number;
    faces: readonly [string, string];
    savedLabel: string;
    sharedWith?: string;
}>;

export type ProjectDesignWorkRow = Readonly<{ id: string; title: string; detail: string; palette?: SpecimenPalette }>;
export type ProjectDesignSkillRow = Readonly<{ id: string; name: string; description: string; source: string; enabled: boolean }>;

export type ProjectDesignTabProps = Readonly<{
    projectName: string;
    phone: boolean;
    mode: 'light' | 'dark';
    system: Readonly<{ state: 'loading' } | { state: 'none' } | { state: 'ready'; card: ProjectDesignSystemCard } | { state: 'failed'; message: string }>;
    breakpoints: Readonly<{
        view: DesignBreakpointView;
        canEdit: boolean;
        alwaysIncludePersonal: boolean;
        personal?: readonly number[];
        message?: string;
        onRemove(width: number): void;
        onAdd(width: number): void;
        onAlwaysIncludePersonal(next: boolean): void;
    }>;
    works: Readonly<{
        rows: readonly ProjectDesignWorkRow[];
        state: 'loading' | 'ready' | 'failed';
        message?: string;
        hasMore: boolean;
        onLoadMore(): void;
        onRetry(): void;
        onOpen(id: string): void;
        onCreate(title: string): Promise<void>;
    }>;
    skills?: Readonly<{ rows: readonly ProjectDesignSkillRow[]; onToggle(id: string, next: boolean): void; onBrowse?(): void }>;
    /** The Project has a checkout its repo can be read from. */
    hasRepo: boolean;
    onNewSystem(fromRepo: boolean): void;
    onOpenPreview?(): void;
    onReextract?(): void;
    onChange?(): void;
    onRegistryAddUrl?(): void;
}>;

export const SOURCE_GLYPH = { repo: 'repo', website: 'globe', window: 'desktop', screenshot: 'image', registry: 'registry' } as const;

export function SourceMark({ kind }: { kind: DesignSourceKind }) {
    return <i className="dss-sq" aria-hidden="true"><DesignIcon name={SOURCE_GLYPH[kind]} size={10} /></i>;
}

function Section({ title, description, action, children }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode }) {
    return (
        <section className="dss-sec">
            <div className="dss-st">
                <span className="tt"><b>{title}</b>{action ? <><span className="sp" />{action}</> : null}</span>
                {description ? <span>{description}</span> : null}
            </div>
            {children}
        </section>
    );
}

function SystemCard({ card, phone, mode, projectName, onOpenPreview, onReextract, onChange }: {
    card: ProjectDesignSystemCard; phone: boolean; mode: 'light' | 'dark'; projectName: string;
    onOpenPreview?(): void; onReextract?(): void; onChange?(): void;
}) {
    const palette = specimenPalette(card.tokenModes, mode);
    const blended = card.sources.length > 1;
    const quiet = phone ? 'secondary' : 'ghost';
    return (
        <>
            <div className="dss-sheet dss-dsc">
                <div className="pic"><div className="bd"><SpecimenApp palette={palette} projectName={projectName} rows={4} /></div></div>
                <div className="bd">
                    <div className="l1">
                        <b>{card.title}</b>
                        <span className="dss-badge">
                            <span className="dss-marks">{card.sources.map((source, index) => <SourceMark key={index} kind={source.kind} />)}</span>
                            {blended ? <span>Blended from <b>{card.sources.length} references</b></span>
                                : <span>Extracted from <b>{card.sources[0]?.name ?? 'one source'}</b></span>}
                        </span>
                    </div>
                    <div className="l2">{card.savedLabel}</div>
                    <SpecimenStrip palette={palette} faces={card.faces} />
                    <div className="files">
                        <span className="dss-file"><DesignIcon name="markdown" /><span className="mono">DESIGN.md</span><em>{card.sectionCount} {card.sectionCount === 1 ? 'section' : 'sections'}</em></span>
                        <span className="dss-file"><DesignIcon name="css" /><span className="mono">tokens.css</span><em>{card.tokenCount} tokens</em></span>
                    </div>
                    {card.sharedWith ? <div className="share"><DesignIcon name="shield" /><span>Shared with <b>{card.sharedWith}</b></span></div> : null}
                </div>
                <div className="acts">
                    {onOpenPreview ? <button type="button" className="dce-btn secondary" onClick={onOpenPreview}><DesignIcon name="eye" />Open preview</button> : null}
                    {onReextract ? <button type="button" className={`dce-btn ${quiet}`} onClick={onReextract}><DesignIcon name="refresh" />Re-extract</button> : null}
                    {onChange ? <button type="button" className={`dce-btn ${quiet}`} onClick={onChange}><DesignIcon name="swatch" />Change</button> : null}
                </div>
            </div>
            <div className="dss-inh"><DesignIcon name="users" /><span>Every new session in this Project starts with it, for everyone here and every agent. Sessions already running keep the version they started with.</span></div>
        </>
    );
}

const EMPTY_COVERS: readonly SpecimenPalette[] = [
    specimenPalette([{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-background': '#FAF7F2', '--sc-foreground': '#1E2B25', '--sc-primary': '#2D4A3E', '--sc-primary-foreground': '#F7F3EA', '--sc-border': '#E3DDD2', '--sc-sidebar': '#F2EDE4' } }], 'light'),
    specimenPalette([{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-background': '#FFFFFF', '--sc-foreground': '#0F2238', '--sc-primary': '#5A54F0', '--sc-primary-foreground': '#FFFFFF', '--sc-border': '#E3E8EE', '--sc-sidebar': '#F6F9FC' } }], 'light'),
    specimenPalette([{ id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-background': '#0B0C0E', '--sc-foreground': '#F4F5F6', '--sc-primary': '#7B78FF', '--sc-primary-foreground': '#FFFFFF', '--sc-border': '#24262B', '--sc-sidebar': '#121316' } }], 'dark'),
];

function EmptySystem({ projectName, phone, hasRepo, onNewSystem }: { projectName: string; phone: boolean; hasRepo: boolean; onNewSystem(fromRepo: boolean): void }) {
    return (
        <div className="dss-sheet dss-empty">
            <div className="art" aria-hidden="true">{EMPTY_COVERS.map((palette, index) => <span key={index} className={`c c${index}`}><SpecimenCover palette={palette} /></span>)}</div>
            <div className="tx">
                <h3>Give agents in {projectName} a sense of taste</h3>
                <p>A design system tells every session how this product should look: colours, type, spacing and the things it never does.</p>
                <div className="acts">
                    {hasRepo ? <button type="button" className={`dce-btn primary${phone ? ' wide' : ''}`} onClick={() => onNewSystem(true)}><DesignIcon name="wand" />Extract from repo</button> : null}
                    <button type="button" className={`dce-btn ${hasRepo ? phone ? 'secondary wide' : 'ghost' : `primary${phone ? ' wide' : ''}`}`} onClick={() => onNewSystem(false)}>
                        <DesignIcon name={hasRepo ? 'plus' : 'wand'} />{hasRepo ? 'Other sources' : 'New design system'}</button>
                </div>
            </div>
        </div>
    );
}

function Breakpoints({ breakpoints, phone }: { breakpoints: ProjectDesignTabProps['breakpoints']; phone: boolean }) {
    const [adding, setAdding] = useState(false);
    const [draft, setDraft] = useState('');
    const submit = (event: FormEvent) => {
        event.preventDefault();
        const width = Number(draft);
        if (Number.isInteger(width) && width > 0) breakpoints.onAdd(width);
        setDraft('');
        setAdding(false);
    };
    const personal = breakpoints.personal ?? [];
    return (
        <>
            <div className="dss-bps">
                {breakpoints.view.chips.map(chip => (
                    <span key={`${chip.width}-${chip.personal}`} className="dss-bp" aria-label={`${chip.label} ${chip.width} px${chip.personal ? ', yours' : ''}`}>
                        <DesignIcon name={chip.width >= 600 ? 'desktop' : 'phone'} />
                        <span className="x"><b className="mono">{chip.width}</b><em>{chip.personal ? `${chip.label} · yours` : chip.label}</em></span>
                        {breakpoints.canEdit && !chip.personal && !phone && breakpoints.view.chips.filter(item => !item.personal).length > 1
                            ? <button type="button" className="rm" aria-label={`Remove ${chip.width}`} onClick={() => breakpoints.onRemove(chip.width)}><DesignIcon name="x" /></button> : null}
                    </span>
                ))}
                {breakpoints.canEdit ? adding ? (
                    <form className="dss-bp add" onSubmit={submit}>
                        <DesignIcon name="plus" />
                        <input aria-label="Width in pixels" inputMode="numeric" autoFocus value={draft} placeholder="Width" onChange={event => setDraft(event.target.value.replace(/[^0-9]/gu, ''))}
                            onBlur={() => { if (!draft) setAdding(false); }} />
                    </form>
                ) : (
                    <button type="button" className="dss-bp add" onClick={() => setAdding(true)}><DesignIcon name="plus" /><span>{phone ? 'Add' : 'Add a width'}</span></button>
                ) : null}
            </div>
            {personal.length ? (
                <div className="dss-bpnote">
                    <span className="x">
                        <b>Always include my personal breakpoints</b>
                        <span>{`Yours: ${personal.join(', ')}. ${BREAKPOINT_LEVEL_NOTE[breakpoints.view.level]}`}</span>
                    </span>
                    <button type="button" role="switch" className="dss-sw" aria-checked={breakpoints.alwaysIncludePersonal} aria-label="Always include my personal breakpoints"
                        onClick={() => breakpoints.onAlwaysIncludePersonal(!breakpoints.alwaysIncludePersonal)} />
                </div>
            ) : <div className="dss-inh"><DesignIcon name="viewport" /><span>{BREAKPOINT_LEVEL_NOTE[breakpoints.view.level]}</span></div>}
            {breakpoints.message ? <p className="dss-err" role="alert">{breakpoints.message}</p> : null}
        </>
    );
}

function Works({ works, phone }: { works: ProjectDesignTabProps['works']; phone: boolean }) {
    const [creating, setCreating] = useState(false);
    const [title, setTitle] = useState('');
    const [busy, setBusy] = useState(false);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        const name = title.trim();
        if (!name || busy) return;
        setBusy(true);
        void works.onCreate(name).then(() => { setTitle(''); setCreating(false); }).finally(() => setBusy(false));
    };
    return (
        <Section title="Linked design works" description="Made for this Project in Design."
            action={phone ? null : <button type="button" className="dss-lnk" onClick={() => setCreating(true)}><DesignIcon name="plus" />New work</button>}>
            <div className="dss-sheet">
                {creating || phone ? (
                    <form className="dss-newwork" onSubmit={submit}>
                        <label className="dce-f"><input aria-label="Work name" placeholder="Name a new work" value={title} autoFocus={creating} onChange={event => setTitle(event.target.value)} /></label>
                        <button type="submit" className="dce-btn secondary" disabled={!title.trim() || busy}>Create</button>
                    </form>
                ) : null}
                {works.rows.map(row => (
                    <button key={row.id} type="button" className="dss-row" onClick={() => works.onOpen(row.id)}>
                        {row.palette ? <span className="th"><SpecimenCover palette={row.palette} /></span> : <span className="th none"><DesignIcon name="frame" /></span>}
                        <span className="x"><b>{row.title}</b><span>{row.detail}</span></span>
                        <DesignIcon name="chevR" className="cv" />
                    </button>
                ))}
                {works.state === 'ready' && !works.rows.length && !creating ? (
                    <div className="dss-row"><span className="x"><b>No works yet</b><span>Canvases and screens you make for this Project appear here.</span></span></div>
                ) : null}
                {works.state === 'loading' && !works.rows.length ? <div className="dss-row" aria-busy="true"><span className="x"><span>Loading design works…</span></span></div> : null}
                {works.state === 'failed' ? (
                    <div className="dss-row"><span className="x"><b>Design works could not be listed</b><span role="alert">{works.message}</span></span>
                        <button type="button" className="dce-btn secondary" onClick={works.onRetry}>Try again</button></div>
                ) : null}
            </div>
            {works.hasMore ? <div className="dss-more"><button type="button" className="dce-btn ghost" onClick={works.onLoadMore}>Show more</button></div> : null}
        </Section>
    );
}

export function ProjectDesignTab(props: ProjectDesignTabProps) {
    const { system, phone } = props;
    return (
        <div className="dss-col">
            <Section title="Design system" description="How this product looks, and the rules agents follow when they build its UI."
                action={props.onRegistryAddUrl ? <span className="dss-system-actions">
                    <button type="button" className="dce-btn secondary sm" onClick={() => props.onNewSystem(false)}><DesignIcon name="wand" />Extract from Source</button>
                    <button type="button" className="dce-btn secondary sm" onClick={props.onRegistryAddUrl}><DesignIcon name="link" />Registry Add URL</button>
                </span> : null}>
                {system.state === 'ready' ? (
                    <SystemCard card={system.card} phone={phone} mode={props.mode} projectName={props.projectName}
                        onOpenPreview={props.onOpenPreview} onReextract={props.onReextract} onChange={props.onChange} />
                ) : system.state === 'none' ? (
                    <EmptySystem projectName={props.projectName} phone={phone} hasRepo={props.hasRepo} onNewSystem={props.onNewSystem} />
                ) : system.state === 'failed' ? (
                    <div className="dss-sheet dss-row"><span className="x"><b>The design system could not be opened</b><span role="alert">{system.message}</span></span></div>
                ) : <div className="dss-sheet dss-dsc" aria-busy="true" style={{ minHeight: 264 }} />}
            </Section>
            <Section title="Default breakpoints" description="The widths specimens, captures and agents’ screenshots use.">
                <Breakpoints breakpoints={props.breakpoints} phone={phone} />
            </Section>
            <Works works={props.works} phone={phone} />
            {props.skills ? (
                <Section title="Design skills" description="Loaded by every session here when it builds UI."
                    action={!phone && props.skills.onBrowse ? <button type="button" className="dss-lnk" onClick={props.skills.onBrowse}><DesignIcon name="plus" />From the Store</button> : null}>
                    <div className="dss-sheet">
                        {props.skills.rows.map(skill => (
                            <div key={skill.id} className="dss-row">
                                <span className="g"><DesignIcon name="books" /></span>
                                <span className="x"><b className="mono">{skill.name}</b><span>{phone ? skill.source : `${skill.description} · ${skill.source}`}</span></span>
                                <button type="button" role="switch" className="dss-sw" aria-checked={skill.enabled} aria-label={skill.name}
                                    onClick={() => props.skills!.onToggle(skill.id, !skill.enabled)} />
                            </div>
                        ))}
                    </div>
                </Section>
            ) : null}
        </div>
    );
}
