/// <reference lib="dom" />

import * as React from 'react';
import { createPortal } from 'react-dom';
import type { ArtifactReadOnlyPageV1 } from '@happier-dev/plugin-sdk/ui';
import { projectPortableWorkflowDefinitionV1 } from '@happier-dev/protocol/registries/registryWorkflowPublicationV1';
import { prepareEditableWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRunWhenV1';
import type { WorkflowDocumentV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import type { IconName } from '@/components/ui/icons/Icon';
import { useIconSvgCssUrlReader } from '@/components/ui/icons/iconSvgMarkup';
import { t } from '@/text';

import { ReadOnlyWorkflowMap } from '../flow/readOnlyWorkflowMapBrowser';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { WORKFLOW_BLOCK_KIND_GLYPH, workflowBlockGlyph } from '../presentation/workflowBlockKindGlyph';
import { formatWorkflowSummaryStepName } from '../presentation/workflowSummaryLine';
import { projectWorkflowSentenceEndLines, projectWorkflowSentenceLines, type WorkflowSentencePart } from '../sentence/workflowSentenceLines';
import {
    projectWorkflowPreview,
    summarizeWorkflowPreview,
    type WorkflowStepDetails,
    type WorkflowStepDetailSection,
} from './workflowStepDetails';
import { buildWorkflowImportLink } from './workflowImportLink';
import { WORKFLOW_READ_ONLY_VIEW_CSS } from './workflowReadOnlyViewCss';

type ViewMode = 'map' | 'list' | 'sentence';
/** Below this the inspector has no room beside the steps, so the open step's details follow it in place. */
const SIDE_BY_SIDE_MIN_PX = 720;

function Glyph(props: Readonly<{ name: IconName }>) {
    const readIconSvgCssUrl = useIconSvgCssUrlReader([props.name]);
    const url = readIconSvgCssUrl(props.name);
    return url === null ? null : <span className="wfv-glyph" aria-hidden="true" style={{ WebkitMaskImage: url, maskImage: url }} />;
}

function useCopy(text: () => string) {
    const [status, setStatus] = React.useState<'idle' | 'copied' | 'failed'>('idle');
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text());
            setStatus('copied');
        } catch {
            setStatus('failed');
        }
    };
    return {
        copied: status === 'copied',
        failure: status === 'failed' ? t('items.failedToCopyToClipboard') : '',
        copy,
    };
}

function CopyText(props: Readonly<{ text: string }>) {
    const { copied, failure, copy } = useCopy(() => props.text);
    return <div className="wfv-section-copy">
        <button type="button" className="wfv-quiet" onClick={copy}>
            <Glyph name={copied ? 'check' : 'copy'} /><span aria-live="polite">{copied ? t('common.copied') : t('common.copy')}</span>
        </button>
        <p className="wfv-hint" role="status">{failure}</p>
    </div>;
}

function Section(props: Readonly<{ section: WorkflowStepDetailSection }>) {
    const { section } = props;
    return <section className="wfv-section" data-section={section.id}>
        <div className="wfv-section-head"><h3>{section.title}</h3>{section.text === undefined ? null : <CopyText text={section.text.copy} />}</div>
        {section.text === undefined ? null : section.text.code
            ? <pre className="wfv-code">{section.text.copy}</pre>
            : <p className="wfv-text">{section.text.parts.map((part, index) => part.reference
                ? <span key={index} className="wfv-ref">{part.text}</span> : <React.Fragment key={index}>{part.text}</React.Fragment>)}</p>}
        {section.rows === undefined ? null : <dl className="wfv-rows">{section.rows.map((row, index) => <div key={index}>
            <dt data-alone={row.value === '' ? '' : undefined}>{row.label}</dt>
            {row.value === '' && row.note === undefined ? null : <dd>{row.value}{row.note === undefined ? null : <small>{row.note}</small>}</dd>}
        </div>)}</dl>}
        {section.note === undefined ? null : <p className="wfv-note">{section.note}</p>}
    </section>;
}

function StepInspector(props: Readonly<{
    details: WorkflowStepDetails;
    onPrevious?: () => void;
    onNext?: () => void;
    /** In place under its step, whose name already stands above. */
    inline?: boolean;
}>) {
    const { details } = props;
    return <div className="wfv-inspector" data-inline={props.inline ? '' : undefined}>
        <header className="wfv-inspector-head">
            <div>
                <p className="wfv-eyebrow"><Glyph name={WORKFLOW_BLOCK_KIND_GLYPH[details.kind]} />{details.kindLabel}
                    {details.ordinal === null ? null : <> · {t('workflows.sentence.stepOf', { index: details.ordinal, count: details.count })}</>}</p>
                {props.inline ? null : <h2>{details.title}</h2>}
            </div>
            <nav>
                <button type="button" className="wfv-icon" aria-label={t('workflowPreview.previous')} disabled={props.onPrevious === undefined} onClick={props.onPrevious}><Glyph name="caret-left" /></button>
                <button type="button" className="wfv-icon" aria-label={t('workflowPreview.next')} disabled={props.onNext === undefined} onClick={props.onNext}><Glyph name="caret-right" /></button>
            </nav>
        </header>
        <React.Fragment key={details.blockId}>
            {details.sections.map((section, index) => <Section key={`${section.id}-${index}`} section={section} />)}
        </React.Fragment>
    </div>;
}

function Sentence(props: Readonly<{ definition: WorkflowDefinitionV1; selected: string | null; onSelect: (blockId: string) => void }>) {
    const { definition } = props;
    const lines = React.useMemo(() => [
        ...projectWorkflowSentenceLines(definition.blocks, definition),
        ...projectWorkflowSentenceEndLines(definition, definition).flatMap(section => section.lines),
    ], [definition]);
    const part = (entry: WorkflowSentencePart) => entry.kind === 'word'
        ? <span key={entry.key} className="wfv-word">{entry.text}</span>
        : <span key={entry.key} className="wfv-unit">
            {entry.word === null ? null : <span className="wfv-word">{entry.word}</span>}
            <button type="button" className="wfv-chip" data-step={entry.block.id} aria-pressed={props.selected === entry.block.id}
                onClick={() => props.onSelect(entry.block.id)}>
                <Glyph name={workflowBlockGlyph(entry.block)} />
                <span>{entry.kind === 'condition' ? entry.sentence : formatWorkflowSummaryStepName(entry.block)}</span>
            </button>
        </span>;
    return <div className="wfv-sentence" role="group" aria-label={t('workflows.sentence.a11y')}>
        {lines.map((line, index) => <p key={index} style={{ paddingInlineStart: `${line.depth}rem` }}>{line.parts.map(part)}</p>)}
        <p className="wfv-note">{t('workflowPreview.sentenceFoot')}</p>
    </div>;
}

/** The one way out of the page: a copy of this Workflow, without its author's own setup, in the reader's Happier. */
function Handoff(props: Readonly<{ definition: WorkflowDefinitionV1; appUrl?: string; boxed?: boolean }>) {
    const { portable, editability } = React.useMemo(() => {
        const definition = projectPortableWorkflowDefinitionV1(props.definition);
        return {
            portable: JSON.stringify({ kind: 'happier.workflow', version: 1, definition } satisfies WorkflowDocumentV1),
            editability: prepareEditableWorkflowDefinitionV1(definition).editability,
        };
    }, [props.definition]);
    const { copied, failure, copy } = useCopy(() => portable);
    const appUrl = editability ? undefined : props.appUrl;
    const copyButton = <button type="button" className={appUrl === undefined ? 'wfv-primary' : 'wfv-secondary'} onClick={copy}>
        {copied ? t('common.copied') : t('workflowPreview.copy')}
    </button>;
    const open = editability ? <span className="wfv-note">{t(`workflows.issue.${editability.issue.code}`)}</span>
        : appUrl === undefined ? null
            : <a className="wfv-primary" href={buildWorkflowImportLink(appUrl, portable)} target="_blank" rel="noopener noreferrer">
                {t('workflowPreview.open')}<Glyph name="arrow-square-out" /></a>;
    const hint = <p className="wfv-hint" role="status">{copied ? t('workflowPreview.copied') : failure}</p>;
    return props.boxed
        ? <section className="wfv-use"><h2>{t('workflowPreview.useTitle')}</h2><p>{t('workflowPreview.useBody')}</p>
            <div className="wfv-actions">{open}{copyButton}</div>{hint}</section>
        : <div className="wfv wfv-actions" data-header=""><style>{WORKFLOW_READ_ONLY_VIEW_CSS}</style>{copyButton}{open}{hint}</div>;
}

/**
 * A Workflow anyone can read and nobody can run from here: the same steps as a map, a list or a sentence, with one
 * selected step and everything it does beside them.
 */
export function WorkflowReadOnlyView(props: Readonly<{ definition: WorkflowDefinitionV1; root: HTMLElement; page?: ArtifactReadOnlyPageV1 }>) {
    const { definition, root, page } = props;
    const [compact, setCompact] = React.useState(() => root.clientWidth > 0 && root.clientWidth < SIDE_BY_SIDE_MIN_PX);
    React.useLayoutEffect(() => {
        const read = () => { if (root.clientWidth > 0) setCompact(root.clientWidth < SIDE_BY_SIDE_MIN_PX); };
        read();
        const observer = new ResizeObserver(read);
        observer.observe(root);
        return () => observer.disconnect();
    }, [root]);
    const [chosenMode, setMode] = React.useState<ViewMode | null>(null);
    const mode = chosenMode ?? (compact ? 'list' : 'map');
    const { steps, details } = React.useMemo(() => projectWorkflowPreview(definition), [definition]);
    const map = React.useMemo(() => projectWorkflowFlow(definition), [definition]);
    const [selected, setSelected] = React.useState<string | null>(steps[0] ?? null);
    const index = selected === null ? -1 : steps.indexOf(selected);
    const view = React.useRef<HTMLDivElement>(null);
    const go = (blockId: string) => {
        setSelected(blockId);
        // The step that just opened stays in sight beside, or above, its details.
        requestAnimationFrame(() => view.current?.querySelector(
            `[data-testid="workflow-preview-node-${CSS.escape(blockId)}"],[data-step="${CSS.escape(blockId)}"]`)?.scrollIntoView({ block: 'nearest' }));
    };
    // In place, a second press closes the details; beside the steps there is always one step open.
    const select = (blockId: string) => setSelected(compact && selected === blockId ? null : blockId);
    const current = selected === null ? undefined : details.get(selected);
    /** A card that is itself a step, as the app's map numbers them; containers and lanes are headings. */
    const numbered = (node: Readonly<{ nodeId: string; blockId: string }>) => {
        const step = node.nodeId === node.blockId ? details.get(node.blockId) : undefined;
        return step === undefined || step.ordinal === null ? null : step;
    };
    const inspector = (inline: boolean) => current === undefined ? null : <StepInspector details={current} inline={inline}
        {...(index > 0 ? { onPrevious: () => go(steps[index - 1]!) } : {})}
        {...(index < steps.length - 1 ? { onNext: () => go(steps[index + 1]!) } : {})} />;
    return <div ref={view} className="wfv" data-compact={compact ? '' : undefined} data-mode={mode}>
        <style>{WORKFLOW_READ_ONLY_VIEW_CSS}</style>
        {page === undefined || compact ? null : createPortal(<Handoff definition={definition} appUrl={page.appUrl} />, page.headerSlot)}
        <div className="wfv-main">
            <div className="wfv-bar">
                <div className="wfv-seg" role="group" aria-label={t('workflowPreview.view')}>
                    {(['map', 'list', 'sentence'] as const).map(entry => <button key={entry} type="button" aria-pressed={mode === entry}
                        onClick={() => setMode(entry)}>{entry === 'list' ? t('workflowPreview.list') : t(`workflows.tabs.${entry}`)}</button>)}
                </div>
                <p>{summarizeWorkflowPreview(definition).join(' · ')}</p>
            </div>
            <div className="wfv-stage">
                {mode === 'sentence'
                    ? <><Sentence definition={definition} selected={selected} onSelect={select} />{compact ? inspector(false) : null}</>
                    : <ReadOnlyWorkflowMap map={map} root={root} layout={mode} selectedNodeId={selected}
                        onOpen={node => select(node.editTarget?.blockId ?? node.blockId)}
                        renderLeading={node => {
                            const step = numbered(node);
                            return step === null ? null : <span className="wfv-lead"><i>{step.ordinal}</i><Glyph name={WORKFLOW_BLOCK_KIND_GLYPH[step.kind]} /></span>;
                        }}
                        renderSubtitle={node => {
                            const step = numbered(node);
                            return step === null ? null
                                : <span className="wfv-sub">{step.sections.find(section => section.id === 'runs')?.rows?.[0]?.value ?? step.kindLabel}</span>;
                        }}
                        renderDetail={node => compact && node.nodeId === selected ? inspector(true) : null} />}
            </div>
            {page !== undefined && compact ? <Handoff definition={definition} appUrl={page.appUrl} boxed /> : null}
        </div>
        {compact ? null : <aside className="wfv-side" aria-label={t('workflowPreview.details')}>{inspector(false)}</aside>}
    </div>;
}
