/**
 * The extracted system on the person's own screens before anything is saved: specimen boards painted only with the
 * proposed tokens, and one inspector body (Tokens · Soul · Source). The Soul body leads with the Blend plan the blend
 * owner proposed after reading: one source per aspect, each a pill that swaps that aspect with one press
 * (`system/blend` with the new choice). A swap replaces; it never mixes. Undo restores the previous choice.
 */
import { useState, type ReactNode } from 'react';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import type { DesignAspectV1 } from '../../sources/designEvidenceV1.js';
import { DesignIcon } from '../editor/designIcons.js';
import { DesignForm } from '../DesignForm.js';
import { chooseDesignArtifactFolder, designArtifactFolderName, type DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { DesignOwnerRow } from '../DesignOwnerRow.js';
import { chooseDesignArtifactOwner, type DesignOwnerSelection, type DesignTeamOwner } from '../designArtifactWrites.js';
import { SourceMark } from './SourceMark.js';
import { errorMessage, failureText, type PresentDesignFailure, type DesignHandoff } from '../designMessages.js';
import { readBlendResult, type DesignBlendOutcome, type ExecuteDesignAction } from './DesignSystemCreate.js';
import { SpecimenApp, SpecimenKit, SpecimenLadder, SpecimenMarketing, SpecimenPhone, SpecimenType } from './designSystemSpecimens.js';
import { blendPlanRows, designMarkdownSections, specimenPalette, specimenTokens, swapBlendChoice, type DesignBlendOffer } from './designSystemsModel.js';
import { say, sayCount } from '../designText.js';
import { sayNodes } from '../designTextNodes.js';

export type DesignSystemOwnerChoice = Pick<RenderContext, 'hostApi' | 'surface'> & Readonly<{
    initial?: DesignOwnerSelection;
}>;

export type DesignSoulPreviewProps = Readonly<{
    outcome: DesignBlendOutcome;
    executeAction?: ExecuteDesignAction;
    signal: AbortSignal;
    presentFailure?: PresentDesignFailure;
    title: string;
    projectName?: string;
    phone: boolean;
    /** The host's current colour scheme: the preview opens in it and switches when the host does. */
    initialMode: 'light' | 'dark';
    initialTab?: 'tokens' | 'soul' | 'source' | 'components';
    notice?: ReactNode;
    mainPage?: ReactNode;
    renderComponents?(mode: 'light' | 'dark'): React.ReactNode;
    /** Opens a swap menu at rest (the specimen states only). */
    initialMenu?: DesignAspectV1;
    saveLabel?: string;
    onBack?(): void;
    onShare?(): Promise<unknown>;
    onDuplicate?(): Promise<void>;
    onComment?(): void;
    /** The standalone draft lets its author choose an owner. A Project supplies its own owner. */
    ownership?: DesignSystemOwnerChoice;
    /** Absent for a saved system, which the preview only shows. */
    onSave?(outcome: DesignBlendOutcome, owner?: DesignTeamOwner, folderId?: string): Promise<void | { waiting: string }>;
    folderHost?: DesignArtifactFolderHost;
    /**
     * Ask an agent to adjust the soul, through the host's Session handoff; returns the owner’s delivery result so refused input remains editable.
     * Absent where no handoff is offered: the composer is not drawn.
     */
    onRefine?(request: string): Promise<DesignHandoff>;
}>;

const PREVIEW_TARGETS = [['app', say('plugins.design.ui.app', 'App')], ['marketing', say('plugins.design.ui.marketingPage', 'Marketing page')], ['phone', say('plugins.design.ui.phone', 'Phone')]] as const;
const REFINE_SUGGESTIONS = [say('plugins.design.ui.warmer', 'Warmer'), say('plugins.design.ui.moreSpacious', 'More spacious'), say('plugins.design.ui.softerCorners', 'Softer corners')] as const;

/** The refine composer: one-press suggestions fill it, Send hands the request over once. */
function RefineComposer({ onRefine }: { onRefine: (request: string) => Promise<DesignHandoff> }) {
    const [draft, setDraft] = useState('');
    const [sending, setSending] = useState(false);
    const [status, setStatus] = useState<string>();
    const send = () => {
        const request = draft.trim();
        if (!request || sending) return;
        setSending(true);
        setStatus(undefined);
        void onRefine(request).then(
            (result) => { setStatus(result.outcome); if (result.delivered) setDraft(''); },
            (error: unknown) => setStatus(errorMessage(error, say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.'))),
        ).finally(() => setSending(false));
    };
    return (
        <div className="dss-ask">
            <div className="sg">{REFINE_SUGGESTIONS.map(suggestion => <button key={suggestion} type="button" disabled={sending} onClick={() => setDraft(suggestion)}>{suggestion}</button>)}</div>
            <DesignForm onSubmit={send}>
                <input disabled={sending} aria-label={say('plugins.design.ui.askAnAgentToAdjust', 'Ask an agent to adjust the soul')} placeholder={say('plugins.design.ui.askAnAgentToAdjustThe', 'Ask an agent to adjust the soul…')} value={draft} onChange={event => setDraft(event.target.value)} />
                <button type="submit" className="send" aria-label={say('plugins.design.ui.send', 'Send')} disabled={!draft.trim() || sending}><DesignIcon name="arrowUp" size={15} /></button>
            </DesignForm>
            {status ? <span className="st" role="status">{status}</span> : null}
        </div>
    );
}

function Offer({ offer }: { offer: DesignBlendOffer }) {
    return offer.swatch ? <><i className="dss-cs" style={{ background: offer.swatch }} /><span title={offer.detail}>{offer.value}</span></> : <>{offer.value}</>;
}

export function DesignSoulPreview(props: DesignSoulPreviewProps) {
    const { phone } = props;
    const [outcome, setOutcome] = useState(props.outcome);
    const [history, setHistory] = useState<readonly DesignBlendOutcome['result'][]>([]);
    const [mode, setMode] = useState(props.initialMode);
    // The preview opens in the host's scheme and follows a host theme switch; its Light/Dark tabs choose in between.
    const [hostMode, setHostMode] = useState(props.initialMode);
    if (hostMode !== props.initialMode) {
        setHostMode(props.initialMode);
        setMode(props.initialMode);
    }
    const [tab, setTab] = useState<'specimens' | 'tokens' | 'soul' | 'source' | 'components'>(
        props.initialTab === 'components' ? 'components' : phone ? 'specimens' : props.initialTab ?? 'soul',
    );
    const [menu, setMenu] = useState<DesignAspectV1 | null>(props.initialMenu ?? null);
    const [busy, setBusy] = useState(false);
    const [ownerSelection, setOwnerSelection] = useState(props.ownership?.initial);
    const [folder, setFolder] = useState<{ id: string; label?: string }>();
    const [duplicating, setDuplicating] = useState(false);
    const [message, setMessage] = useState<string | { waiting: string }>();
    const [target, setTarget] = useState<(typeof PREVIEW_TARGETS)[number][0]>('app');
    const { result, evidence, references } = outcome;
    const palette = specimenPalette(result.system.tokenModes, mode);
    const plan = props.executeAction && evidence.length > 1 ? blendPlanRows({ choices: result.choices, evidence, references, evidenceOf: outcome.evidenceOf }) : [];
    const blended = references.length > 1;
    const faces = (palette.face === 'inherit' ? say('plugins.design.ui.productFace', 'Product face') : palette.face.split(',')[0]!.replace(/["']/gu, ''));
    const sections = designMarkdownSections(result.designMarkdown);
    const modeTokens = specimenTokens(result.system.tokenModes, mode);

    const applyChoices = async (choices: Partial<Record<DesignAspectV1, string>>, previous: DesignBlendOutcome['result']) => {
        if (!props.executeAction) return;
        setBusy(true);
        setMessage(undefined);
        try {
            const next = readBlendResult(await props.executeAction(DESIGN_ACTION_IDS.blend, { evidence: evidence as unknown as JsonValue, choices }, { signal: props.signal }));
            setOutcome(current => ({ ...current, result: next }));
            setHistory(current => [...current, previous]);
        } catch (error) {
            setMessage(await failureText(error, say('plugins.design.ui.thatSourceCouldNotBe', 'That source could not be swapped in.'), props.presentFailure, props.signal));
        } finally { setBusy(false); }
    };
    const swap = (aspect: DesignAspectV1, evidenceId: string) => {
        setMenu(null);
        if (result.choices[aspect] === evidenceId) return;
        void applyChoices(swapBlendChoice(result.choices, aspect, evidenceId), result);
    };
    const undo = () => {
        const previous = history.at(-1);
        if (!previous) return;
        setMessage(undefined);
        setOutcome(current => ({ ...current, result: previous }));
        setHistory(current => current.slice(0, -1));
    };
    const chooseOwner = async () => {
        if (!props.ownership || busy) return;
        setBusy(true);
        setMessage(undefined);
        try {
            const selected = await chooseDesignArtifactOwner(props.ownership.hostApi, 'create', props.signal, ownerSelection?.owner ?? undefined);
            if (selected) setOwnerSelection(selected);
        } catch (error) {
            setMessage(await failureText(error, say('plugins.design.ui.theOwnerPickerCouldNot', 'The owner picker could not open.'), props.presentFailure, props.signal));
        } finally { setBusy(false); }
    };
    const chooseFolder = async () => {
        if (!props.folderHost) return;
        setBusy(true);
        setMessage(undefined);
        try {
            const id = await chooseDesignArtifactFolder(props.folderHost, props.signal, folder?.id ?? null);
            if (id === undefined) return;
            const label = id ? await designArtifactFolderName(props.folderHost, id, props.signal) : undefined;
            setFolder(id ? { id, label } : undefined);
        } catch (error) {
            setMessage(await failureText(error, say('plugins.design.ui.theFolderPickerCouldNot', 'The folder picker could not open.'), props.presentFailure, props.signal));
        } finally { setBusy(false); }
    };
    const save = () => {
        setBusy(true);
        setMessage(undefined);
        void props.onSave?.(outcome, ownerSelection?.owner ?? undefined, folder?.id).then(result => {
            if (result && !props.signal.aborted) setMessage(result);
        }).catch(async error =>
            setMessage(await failureText(error, say('plugins.design.ui.theDesignSystemCouldNotBe', 'The design system could not be saved.'), props.presentFailure, props.signal))).finally(() => setBusy(false));
    };

    const badge = (
        <span className="dss-badge">
            <span className="dss-marks">{references.map(reference => <SourceMark key={reference.id} kind={reference.kind} />)}</span>
            {blended ? <span>{sayNodes('plugins.design.ui.blendedFrom', 'Blended from {references}', { references: <b>{say('plugins.design.ui.references', '{count} references', { count: references.length })}</b> })}</span> : <span>{sayNodes('plugins.design.ui.extractedFrom', 'Extracted from {reference}', { reference: <b>{references[0]?.name}</b> })}</span>}
            {phone ? null : <><i>·</i><span>{say('plugins.design.ui.today', 'today')}</span></>}
        </span>
    );
    const tabs = [
        ...(phone ? ['specimens'] as const : []),
        'tokens', 'soul', 'source',
        ...(props.renderComponents ? ['components'] as const : []),
    ] as const;
    const tabLabel = { specimens: say('plugins.design.ui.specimens', 'Specimens'), tokens: say('plugins.design.ui.tokens2', 'Tokens'), soul: say('plugins.design.ui.soul', 'Soul'), source: say('plugins.design.ui.source', 'Source'), components: say('plugins.design.ui.components', 'Components') } as const;

    const planBody = plan.length ? (
        <section className="dss-bplan">
            <div className="hd"><b>{say('plugins.design.ui.blendPlan', 'Blend plan')}</b><span>{phone ? say('plugins.design.ui.proposedAfterReadingTapA', 'Proposed after reading · tap a source to swap') : say('plugins.design.ui.proposedAfterReadingPressA', 'Proposed after reading · press a source to swap it')}</span></div>
            <div className="rows">
                {plan.map(row => (
                    <div key={row.aspect} className="r">
                        <span className="a">{row.label}</span>
                        {phone ? <span /> : <span className="v"><Offer offer={row.chosen} /></span>}
                        <button type="button" className="dss-pick" aria-haspopup="menu" aria-expanded={menu === row.aspect} aria-label={`${row.label}: ${row.chosen.name}`}
                            disabled={busy || row.offers.length < 2} onClick={() => setMenu(menu === row.aspect ? null : row.aspect)}>
                            <SourceMark kind={row.chosen.kind} /><b>{row.chosen.name}</b>{row.offers.length > 1 && !phone ? <em>{row.offers.length}</em> : null}<DesignIcon name="chevUD" className="cv" />
                        </button>
                        {menu === row.aspect ? (
                            <div className="dss-swap" role="menu" aria-label={say('plugins.design.ui.offeredByReferences', '{label} offered by {count} references', { label: row.label, count: row.offers.length })}>
                                <span className="t">{say('plugins.design.ui.offeredByReferences', '{label} offered by {count} references', { label: row.label, count: row.offers.length })}</span>
                                {row.offers.map(offer => (
                                    <button key={offer.evidenceId} type="button" role="menuitemradio" aria-checked={offer.evidenceId === row.chosen.evidenceId} onClick={() => swap(row.aspect, offer.evidenceId)}>
                                        {offer.swatch ? <i className="dss-cs" style={{ background: offer.swatch }} /> : <SourceMark kind={offer.kind} />}
                                        <span className="x"><b>{offer.value}</b><span>{offer.detail ? `${offer.name} · ${offer.detail}` : offer.name}</span></span>
                                        <em>{offer.contrast ?? ''}</em>
                                        {offer.evidenceId === row.chosen.evidenceId ? <DesignIcon name="check" className="ck" /> : <span />}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                    </div>
                ))}
            </div>
        </section>
    ) : null;

    const specimenGrid = (
        <section className="dss-brow" aria-label={say('plugins.design.ui.systemSpecimens', 'System specimens')}>
            <div className="dss-board"><div className="bl"><b>{say('plugins.design.ui.components', 'Components')}</b></div><div className="bd"><SpecimenKit palette={palette} /></div></div>
            <div className="dss-board"><div className="bl"><b>{say('plugins.design.ui.type', 'Type')}</b></div><div className="bd"><SpecimenType palette={palette} faces={faces} /></div></div>
            <div className="dss-board"><div className="bl"><b>{say('plugins.design.ui.colourAndContrast', 'Colour and contrast')}</b></div><div className="bd"><SpecimenLadder palette={palette} /></div></div>
        </section>
    );
    const panelBody = tab === 'components' ? props.renderComponents?.(mode) : tab === 'tokens' ? (
        <div className="dss-tok">
            {Object.entries(modeTokens).filter(([, value]) => /^#|^rgb|^hsl|^oklch/iu.test(value)).map(([name, value]) => (
                <span key={name}><i style={{ background: value }} /><span className="n mono">{name.replace(/^--sc-/u, '')}</span><span className="v mono">{value}</span></span>
            ))}
        </div>
    ) : tab === 'source' ? (
        <div className="dss-facts">
            {references.map(reference => {
                const item = evidence.find(entry => entry.id === outcome.evidenceOf[reference.id]);
                return <div key={reference.id} className="f"><span className="l">{reference.name}</span><span className="v">{reference.detail}{item ? ` · ${item.completeness === 'complete' ? say('plugins.design.ui.everyAspectRead', 'every aspect read') : say('plugins.design.ui.someAspectsRead', 'some aspects read')}` : ''}</span></div>;
            })}
            <div className="f"><span className="l">{say('plugins.design.ui.files', 'Files')}</span><span className="v"><span className="mono">DESIGN.md</span> · <span className="mono">tokens.css</span></span></div>
        </div>
    ) : tab === 'soul' ? (
        <>
            <div className="dss-soulh"><span className="mono">DESIGN.md</span>{references.length > 0 ? <span>{blended ? say('plugins.design.ui.fromReferences', 'from {count} references', { count: references.length }) : say('plugins.design.ui.from2', 'from {name}', { name: references[0]?.name })}</span> : null}</div>
            {planBody}
            {sections.map(section => (
                <section key={section.title} className="dss-rule"><div className="rh"><b>{section.title}</b></div>{section.lines.map((line, index) => <p key={index}>{line}</p>)}</section>
            ))}
            {props.onRefine ? <RefineComposer onRefine={props.onRefine} /> : null}
        </>
    ) : (
        <div className="dss-phspec">
            <div className="dss-board"><div className="bd" style={{ height: 300 }}><SpecimenPhone palette={palette} /></div></div>
            {specimenGrid}
        </div>
    );

    const specimenModeControl = (
        <div className="dce-seg dss-specimen-mode" role="tablist" aria-label={say('plugins.design.ui.specimenMode', 'Specimen mode')}>
            {(['light', 'dark'] as const).map(value => (
                <button key={value} type="button" role="tab" aria-selected={mode === value} className={mode === value ? 'on' : ''} onClick={() => setMode(value)}>
                    <DesignIcon name={value === 'light' ? 'sun' : 'moon'} />{value === 'light' ? say('plugins.design.ui.light', 'Light') : say('plugins.design.ui.dark', 'Dark')}
                </button>
            ))}
        </div>
    );

    const ownerControl = props.ownership ? <div className="dss-owner">
        <PluginUiProvider hostApi={props.ownership.hostApi} context={props.ownership.surface}>
            <DesignOwnerRow compact label={ownerSelection?.label} disabled={busy} onPress={() => void chooseOwner()} />
        </PluginUiProvider>
    </div> : null;
    const folderControl = props.onSave && props.folderHost?.selectActionInput ? <button
        type="button" className="dce-btn secondary dss-save-folder" disabled={busy}
        onClick={() => void chooseFolder()} title={folder?.label}
    >
        <span>{folder?.label ?? say('plugins.design.ui.folder', 'Folder')}</span>
    </button> : null;
    const showSaveOptionsBelowHeader = phone && folderControl !== null;

    return (
        <div className="dss-pv">
            <header className="dss-pvbar">
                {props.onBack ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.back', 'Back')} onClick={props.onBack}><DesignIcon name="back" /></button> : null}
                <h1 className="dss-wt">{props.title}</h1>
                {showSaveOptionsBelowHeader ? null : ownerControl}
                {phone || props.mainPage || !references.length ? null : badge}
                {history.length && !phone && !props.mainPage ? <span className="dss-edits">{sayCount(history.length, ['plugins.design.ui.1Change', '1 change'], ['plugins.design.ui.changes', '{count} changes'])}<button type="button" onClick={undo} disabled={busy}><DesignIcon name="undo" />{say('plugins.design.ui.undo', 'Undo')}</button></span> : null}
                <span className="sp" />
                {phone || props.mainPage ? null : specimenModeControl}
                {props.onComment ? <button type="button" className="dce-btn secondary"
                    aria-label={say('plugins.design.ui.comment', 'Comment')} onClick={props.onComment}>
                    <DesignIcon name="comment" />{phone ? null : say('plugins.design.ui.comment', 'Comment')}
                </button> : null}
                {props.onRefine && !phone ? <button type="button" className="dce-btn secondary" onClick={() => setTab('soul')}><DesignIcon name="sparkle" />{say('plugins.design.ui.refineWithAgent', 'Refine with agent')}</button> : null}
                {props.onShare ? <button type="button" className="dce-btn secondary" onClick={() => {
                    void props.onShare?.().catch(error => setMessage(errorMessage(error, say('plugins.design.ui.sharingCouldNotBeOpened', 'Sharing could not be opened.'))));
                }}>{say('plugins.design.ui.share', 'Share')}</button> : null}
                {props.onDuplicate ? <button type="button" className="dce-btn secondary" aria-label={say('plugins.design.ui.copyTo', 'Copy to')} disabled={duplicating} aria-busy={duplicating} onClick={() => {
                    setDuplicating(true);
                    setMessage(undefined);
                    void props.onDuplicate!().catch(error => setMessage(errorMessage(error, say('plugins.design.ui.thisDesignSystemCouldNot', 'This design system could not be duplicated.'))))
                        .finally(() => setDuplicating(false));
                }}><DesignIcon name="copy" />{say('plugins.design.ui.copyTo', 'Copy to')}</button> : null}
                {showSaveOptionsBelowHeader ? null : folderControl}
                {props.onSave ? <button type="button" className="dce-btn primary" disabled={busy} onClick={save}><DesignIcon name="check" />{phone ? say('plugins.design.ui.save', 'Save') : props.saveLabel}</button> : null}
            </header>
            {showSaveOptionsBelowHeader ? <div className="dss-save-options">{ownerControl}{folderControl}</div> : null}
            {props.notice}
            {props.mainPage ?? <>
            {phone && references.length > 0 ? <div className="dss-phhd">{badge}</div> : null}
            <div className="dss-pvb">
                {!phone ? <div className="dss-cvs">
                    <div className={`dss-board app${target === 'phone' ? ' phone-target' : ''}`}>
                        <div className="bl">
                            <span>{say('plugins.design.ui.previewingOn', 'Previewing on')}</span>
                            <span className="dss-ctx"><span className="pm">{(props.projectName ?? 'S').slice(0, 1).toUpperCase()}</span>{props.projectName ?? say('plugins.design.ui.sessions', 'Sessions')} · {target === 'marketing' ? say('plugins.design.ui.marketingPage', 'Marketing page') : say('plugins.design.ui.sessionsList', 'Sessions list')}</span>
                            <div className="dce-seg" role="tablist" aria-label={say('plugins.design.ui.previewOn', 'Preview on')}>
                                {PREVIEW_TARGETS.map(([value, label]) => (
                                    <button key={value} type="button" role="tab" aria-selected={target === value} className={target === value ? 'on' : ''} onClick={() => setTarget(value)}>{label}</button>
                                ))}
                            </div>
                        </div>
                        <div className="bd">
                            {target === 'marketing' ? <SpecimenMarketing palette={palette} projectName={props.projectName ?? say('plugins.design.ui.sessions', 'Sessions')} />
                                : target === 'phone' ? <SpecimenPhone palette={palette} />
                                : <SpecimenApp palette={palette} projectName={props.projectName ?? say('plugins.design.ui.sessions', 'Sessions')} />}
                        </div>
                    </div>
                    {specimenGrid}
                </div> : null}
                <aside className="dss-pnl">
                    <div className="dce-seg" role="tablist" aria-label={say('plugins.design.ui.inspector', 'Inspector')} style={{ overflowX: 'auto', flexShrink: 0 }}>
                        {tabs.map(value => (
                            <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'on' : ''} onClick={() => setTab(value)}>
                                {tabLabel[value]}{value === 'soul' && !phone ? <span className="mono">DESIGN.md</span> : null}
                            </button>
                        ))}
                    </div>
                    {phone ? specimenModeControl : null}
                    <div className="bd">
                        {typeof message === 'string' ? <p className="dss-err" role="alert">{message}</p> : null}
                        {typeof message === 'object' ? <p role="status">{message.waiting}</p> : null}
                        {panelBody}
                    </div>
                </aside>
            </div>
            </>}
        </div>
    );
}
