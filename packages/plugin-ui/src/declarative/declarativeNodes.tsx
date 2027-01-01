import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { readPluginUiResourceError, type PluginUiResourceError } from '../hostApi/resourceStore.js';
import { Button } from '../components/Button.js';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/plugin-sdk/manifest';
import { HappierActionPanel, HappierActionPanelSection } from '../presentation/interaction/ActionPanel.js';
import { HappierDataChart } from '../presentation/data/Chart.js';
import { StackedSeriesChart, type StackedSeriesPlot } from '../presentation/data/StackedSeriesChart.js';
import { createHappierSeriesCategoryPoint, type HappierSeriesPoint } from '../presentation/data/dataModel.js';
import { HappierDataMetric } from '../presentation/data/Metric.js';
import { HappierDataRows, HappierDataTable } from '../presentation/data/DataRows.js';
import { HappierCountedGroups, type HappierCountedGroupRequest, type HappierCountedGroupsWords } from '../presentation/data/CountedGroups.js';
import { HappierHeading, HappierMetadata } from '../presentation/content/Foundation.js';
import { HAPPIER_STATE_LINE_METRICS, HappierInfoState, HappierInfoTile, HappierStateLine } from '../presentation/state/InfoState.js';
import { HappierList, HappierListItem, HappierListSection } from '../presentation/collection/List.js';
import { HappierMarkdown } from '../presentation/content/Markdown.js';
import { HappierStack, resolveHappierLayoutGap } from '../presentation/layout/Layout.js';
import { HappierStatus } from '../presentation/status/Status.js';
import { HappierSpinner } from '../presentation/feedback/Spinner.js';
import { HAPPIER_TONE_COLOR_TOKEN, resolveHappierToneTextColor, type HappierTone } from '../presentation/semantics.js';
import type { HappierUiAccessibility, HappierUiTheme } from '../environment/index.js';
import type { PluginJsonValueV2 } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { readPluginDeclarativeChartCategoryLabelV1 } from '@happier-dev/plugin-sdk/ui';
import type { PluginDeclarativeCountedGroupStateV1, PluginDeclarativeCountedGroupsNodeV1, RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiDeclarativeNodeV2 as PluginDeclarativeNodeV2, PluginUiDeclarativeToneV2 as PluginDeclarativeToneV2 } from '@happier-dev/plugin-sdk/ui';
type PluginDeclarativeStateV2 = Extract<PluginDeclarativeNodeV2, { kind: 'state' }>['state'];


/**
 * The single traversal and semantic anatomy for admitted declarative content.
 * App and public viewers inject their host leaves and canonical admission/data
 * readers; those bindings never replace the node vocabulary or its traversal.
 */

type RecordValue = Readonly<Record<string, unknown>>;

const RETAIN_DISABLED_ACTION_STRUCTURE = (): void => {};

export function readDeclarativeRecord(value: unknown): RecordValue | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null;
}

/** How one consumer turns a declarative `PluginLocalizedString` into display text. */
export type DeclarativeTextResolver = (value: unknown) => string;

/**
 * The immutable-fallback resolver: parse the declared value and keep the
 * author's own words rather than leaking a raw key.
 *
 * This is the correct resolver for a persisted transcript, whose text is a
 * frozen snapshot and must not be retranslated by whatever plugin bundle
 * happens to be installed when the message is replayed.
 */
export function readDeclarativeText(value: unknown): string {
    return resolvePluginLocalizedStringV2Text(value);
}

export type DeclarativeFindTextBlock = Readonly<{
    id: string;
    text: string;
    format?: 'plain' | 'markdown';
}>;
type DeclarativeTextField = Readonly<{
    field: string;
    text: string;
    format?: 'markdown';
    afterChildren?: boolean;
}>;

function declarativeTextFields(node: RecordValue, localize: DeclarativeTextResolver, fields: readonly string[]): DeclarativeTextField[] {
    return fields.map((field) => ({ field, text: localize(node[field]) })).filter((entry) => entry.text.length > 0);
}

function readDisplayText(context: DeclarativeNodeRenderContext, field: string): string {
    return context.textFields?.get(field)?.text ?? '';
}

function readDisplayTextBlock(context: DeclarativeNodeRenderContext, field: string): DeclarativeFindTextBlock {
    const entry = context.textFields?.get(field);
    return {
        id: `structured-declarative:${context.nodePath}:${field}`,
        text: entry?.text ?? '',
        ...(entry?.format ? { format: entry.format } : {}),
    };
}

function renderDisplayText(context: DeclarativeNodeRenderContext, field: string): React.ReactNode {
    const block = readDisplayTextBlock(context, field);
    return context.renderText?.(block) ?? block.text;
}

/**
 * The live-surface resolver: the same parse, but the declared key is answered
 * by the mounted surface's admitted translation bundle for the current locale.
 *
 * A mounted document is current UI, so it follows the user's language; the
 * author's fallback still answers every key the bundle does not define, and the
 * raw key is never shown.
 */
export function createDeclarativeTextResolver(
    translate: ((key: string, fallback?: string) => string) | undefined,
): DeclarativeTextResolver {
    if (!translate) return readDeclarativeText;
    return (value) => {
        if (typeof value === 'string') return value;
        const candidate = readDeclarativeRecord(value);
        const fallback = typeof candidate?.fallback === 'string' ? candidate.fallback : '';
        const key = typeof candidate?.key === 'string' ? candidate.key : '';
        return resolvePluginLocalizedStringV2Text(value, key ? translate(key, fallback) : fallback);
    };
}

/**
 * Declarative tone is its own bounded protocol vocabulary. This maps it once
 * onto shared presentation tone; `HAPPIER_TONE_COLOR_TOKEN` then projects that
 * shared role through the already-captured presentation theme.
 */
export const DECLARATIVE_TONE_TO_HAPPIER_TONE: Readonly<Record<
    PluginDeclarativeToneV2,
    HappierTone
>> = Object.freeze({
    default: 'neutral',
    muted: 'muted',
    success: 'success',
    warning: 'warning',
    danger: 'danger',
});


/**
 * Collection-state presentation. `error` and `loading` are announced through a
 * role and a busy state respectively so a screen-reader user learns the state
 * without seeing the tint; `empty` is ordinary content whose title carries the
 * meaning.
 */
export const DECLARATIVE_STATE_PRESENTATION: Readonly<Record<
    PluginDeclarativeStateV2,
    Readonly<{ tone: PluginDeclarativeToneV2; role: 'alert' | undefined; busy: boolean }>
>> = Object.freeze({
    empty: { tone: 'muted', role: undefined, busy: false },
    loading: { tone: 'muted', role: undefined, busy: true },
    error: { tone: 'danger', role: 'alert', busy: false },
});

export function resolveDeclarativePresentationTone(tone: unknown): HappierTone {
    const resolved = typeof tone === 'string'
        ? DECLARATIVE_TONE_TO_HAPPIER_TONE[tone as PluginDeclarativeToneV2]
        : undefined;
    return resolved ?? DECLARATIVE_TONE_TO_HAPPIER_TONE.default;
}

export function resolveDeclarativeToneColor(theme: HappierUiTheme, tone: unknown): string {
    return theme.colors[HAPPIER_TONE_COLOR_TOKEN[resolveDeclarativePresentationTone(tone)]];
}


function resolveToneAccessibilityLabel(context: DeclarativeNodeRenderContext, tone: unknown): string | null {
    return context.host.toneAccessibilityLabel(tone);
}

function resolveStatePresentation(state: unknown) {
    return (typeof state === 'string'
        ? DECLARATIVE_STATE_PRESENTATION[state as PluginDeclarativeStateV2]
        : undefined) ?? DECLARATIVE_STATE_PRESENTATION.empty;
}

/**
 * What a consumer knows about invoking one action-bearing node. `null` from
 * {@link DeclarativeNodeRenderContext.resolveAction} means the consumer cannot
 * offer the action at all: a standalone `action` node then renders nothing, and
 * an `item` row degrades to a non-interactive row.
 */
export type DeclarativeActionAffordance = Readonly<{
    /** Stable identity for the affordance's `testID` — the qualified action id when it resolved. */
    key: string;
    disabled: boolean;
    busy: boolean;
    onPress?: () => unknown;
}>;

type DeclarativeTextProps = Readonly<{
    children?: React.ReactNode;
    testID?: string;
    selectable?: boolean;
    accessibilityLabel?: string;
    style?: Readonly<{ color: string }>;
}>;

export type DeclarativeRenderingHost = Readonly<{
    Text: React.ComponentType<DeclarativeTextProps>;
    renderIcon: (token: string, size: 'small' | 'large', color: string | undefined, direction: 'ltr' | 'rtl' | undefined) => React.ReactNode;
    renderMarkdown: (input: Readonly<{ value: string; selectable: boolean; testID?: string }>) => React.ReactElement;
    renderSpinner: (color: string) => React.ReactNode;
    toneAccessibilityLabel: (tone: unknown) => string | null;
    incompleteText: string;
    countedGroupsWords: HappierCountedGroupsWords;
    /** A service's own mark beside its name. An author names the service; that grants nothing. */
    renderServiceMark?: (service: NonNullable<PluginDeclarativeCountedGroupsNodeV1['sourceService']>) => React.ReactNode;
    readDataNode: (value: unknown) => PluginDeclarativeNodeV2 | null;
    readDataField: (value: unknown, field: Extract<PluginDeclarativeNodeV2, { kind: 'metric' }>['value']) => string | number | boolean;
    readDataRows: (value: unknown, field: readonly string[]) => readonly unknown[];
    renderAction: (node: RecordValue, affordance: DeclarativeActionAffordance, context: DeclarativeNodeRenderContext, label: React.ReactNode) => React.ReactNode;
    /** The host's all-series lens over each chart's plot (crosshair and exact values); inert hosts omit it. */
    renderSeriesLens?: (plot: StackedSeriesPlot) => React.ReactNode;
}>;

export type DeclarativeTablePaging = Readonly<{
    read: (input: JsonValue, signal: AbortSignal) => Promise<unknown>;
    more: string;
    loadMore: string;
    failed: string | ((error: PluginUiResourceError) => string);
}>;

export type DeclarativeNodeRenderContext = Readonly<{
    resolveCountedGroupRequest?: (
        node: Extract<PluginDeclarativeNodeV2, { kind: 'countedGroups' }>,
        row: unknown,
    ) => HappierCountedGroupRequest | undefined;
    tablePaging?: DeclarativeTablePaging;
    registerShownTable?: (path: string, read: () => TableNode) => () => void;
    host: DeclarativeRenderingHost;
    presentationTheme: HappierUiTheme;
    widgetPresentation?: RenderContext['widgetPresentation'];
    /**
     * How this consumer resolves declared localized text. A mounted surface
     * supplies its environment-bound resolver; a persisted transcript supplies
     * {@link readDeclarativeText} so replay stays immutable. Required, so a new
     * consumer has to state which of the two it is.
     */
    localize: DeclarativeTextResolver;
    /** Exact direction supplied by the mounted surface when it has one. */
    direction?: 'ltr' | 'rtl';
    /** Resolved by the mounted surface environment; transcript rendering has no host preference. */
    contrast?: HappierUiAccessibility['contrast'];
    /** Platform minimum interactive target, resolved by the consumer's mount. */
    minimumTouchTarget: number;
    /** Live mounted surfaces use the component adapter so mount/tab activity pauses motion. */
    useSharedSpinner?: boolean;
    /**
     * The mount sits in a line container (a section of an inspector such as Session Info): a `state` node
     * is one quiet line among the rows around it, not the centred column of a whole surface.
     */
    stateLine?: boolean;
    resolveAction: (node: RecordValue) => DeclarativeActionAffordance | null;
    /**
     * Settings controls are the one leaf the two consumers genuinely disagree
     * about: a mounted surface edits them, a transcript block only names them.
     */
    renderField: (node: RecordValue) => React.ReactNode;
    /**
     * A `group` whose children are all settings fields is a settings section: a mounted surface
     * draws it as the host's own section (title, description above, one sheet of rows) so
     * declared preferences read like Happier's settings. Without it the group stays a free-form stack.
     */
    renderFieldGroup?: (input: Readonly<{
        key: string;
        title: string | undefined;
        description: string | undefined;
        children: React.ReactNode;
    }>) => React.ReactNode;
    /**
     * Account Collection data is mounted-surface-only. The renderer keeps the
     * node vocabulary closed while each consumer supplies its real Data seam.
     */
    renderCollectionList: (node: RecordValue) => React.ReactNode;
    /**
     * A live data read is supplied only by its exact host Resource adapter. `path` is the node's
     * place in the document (`root.children[1]`), stable across reads, so two nodes reading the same
     * source stay two nodes.
     */
    renderDataNode?: (node: RecordValue, path: string) => React.ReactNode;
    /**
     * The host's first read of this live data node is still in flight. The node then draws its own loading shape
     * (a metric's lines, rows' and a table's rows, a chart's frame) from its authored fields, so the read lands in
     * place; it never shows data.
     */
    dataPending?: boolean;
    /**
     * Only a live mounted surface can supply the target-local bridge. Immutable
     * transcript rendering deliberately leaves it absent, so a persisted node
     * never resolves a current contributor, renderer, or Host API.
     */
    renderTargetedSurface?: (node: RecordValue) => React.ReactNode;
    /**
     * A page's declared widget area, drawn by the host's one area owner. Only a live mounted page
     * supplies it; persisted transcript and Session content exclude the node.
     */
    renderWidgetArea?: (node: RecordValue) => React.ReactNode;
    /** Live mounts bind these through the shared host runtime; replay retains only children. */
    renderDragNode?: (node: RecordValue, children: React.ReactNode) => React.ReactNode;
    /** Internal deterministic fallback for persisted nodes, which intentionally have no live projection path. */
    nodePath?: string;
    /** Owner-resolved visible fields; descendants receive their own model from the same descriptor. */
    textFields?: ReadonlyMap<string, DeclarativeTextField>;
    /** A consumer decorates glyphs without replacing the canonical node anatomy. */
    renderText?: (block: DeclarativeFindTextBlock) => React.ReactNode;
    renderMarkdown?: (block: DeclarativeFindTextBlock, selectable: boolean | undefined, testID: string | undefined) => React.ReactElement;
}>;

function readDeclarativePath(node: RecordValue, fallbackPath: string | undefined): string {
    return typeof node.path === 'string' && node.path.trim().length > 0
        ? node.path
        : (fallbackPath ?? 'root');
}

function renderDeclarativeChildren(
    node: RecordValue,
    context: DeclarativeNodeRenderContext,
): React.ReactNode[] {
    const children = Array.isArray(node.children) ? node.children : [];
    const parentPath = readDeclarativePath(node, context.nodePath);
    return children.map((child, index) => renderDeclarativeNode(
        child,
        context,
        `${parentPath}.children[${index}]`,
    ));
}

type DeclarativeNodeRenderer = (
    node: RecordValue,
    context: DeclarativeNodeRenderContext,
) => React.ReactNode;

/** The body's size without its measured room, for a node that shares the body with siblings. */
function withoutGeometry(presentation: NonNullable<DeclarativeNodeRenderContext['widgetPresentation']>): DeclarativeNodeRenderContext['widgetPresentation'] {
    const { geometry: _geometry, ...rest } = presentation;
    return rest;
}

function isDeclarativeFieldGroup(node: RecordValue): boolean {
    return node.kind === 'group'
        && Array.isArray(node.children)
        && node.children.length > 0
        && node.children.every((child) => readDeclarativeRecord(child)?.kind === 'field');
}

/** Only a row wraps: a wrapping column gives its children their own width instead of the container's. */
const isHorizontalStack = (node: Parameters<DeclarativeNodeRenderer>[0]): boolean => node.kind === 'stack' && node.direction === 'horizontal';

/** `stack` and `group` are one free-form container with two spellings; a group of settings fields is a settings section. */
const renderDeclarativeContainer: DeclarativeNodeRenderer = (node, context) => (
    context.renderFieldGroup && isDeclarativeFieldGroup(node) ? context.renderFieldGroup({
        key: readDeclarativePath(node, context.nodePath),
        title: readDisplayText(context, 'title') || undefined,
        description: readDisplayText(context, 'description') || undefined,
        children: renderDeclarativeChildren(node, context),
    }) :
    <HappierStack
        key={readDeclarativePath(node, context.nodePath)}
        testID={`plugin-declarative-${String(node.kind)}`}
        gap={resolveHappierLayoutGap(
            node.gap === 'large' || node.gap === 'small' ? node.gap : 'medium',
            context.presentationTheme.spacing,
        )}
        direction={isHorizontalStack(node) ? 'horizontal' : 'vertical'}
        wrap={isHorizontalStack(node)}
    >
        {readDisplayText(context, 'title') ? (
            <HappierHeading level={3} theme={context.presentationTheme}>{renderDisplayText(context, 'title')}</HappierHeading>
        ) : null}
        {readDisplayText(context, 'description') ? (
            // Supporting copy reads in the secondary ink; an uncoloured host Text fell back to the platform's black.
            <context.host.Text style={{ color: context.presentationTheme.colors.secondaryText }}>{renderDisplayText(context, 'description')}</context.host.Text>
        ) : null}
        {/* Children share the body: only a node that is the whole body may fill its height (a chart). */}
        {renderDeclarativeChildren(node, context.widgetPresentation?.geometry
            ? { ...context, widgetPresentation: withoutGeometry(context.widgetPresentation) } : context)}
    </HappierStack>
);

type DeclarativeNodeDescriptor = Readonly<{
    render: DeclarativeNodeRenderer;
    text: (node: RecordValue, localize: DeclarativeTextResolver) => readonly DeclarativeTextField[];
    children?: boolean;
    /** Persisted snapshots retain valid historical actions; malformed identities render nothing. */
    snapshotVisible?: (node: RecordValue) => boolean;
}>;

function declarativeNode(
    text: DeclarativeNodeDescriptor['text'],
    render: DeclarativeNodeRenderer,
    children = false,
): DeclarativeNodeDescriptor {
    return { text, render, children };
}

const noDisplayText = (): readonly DeclarativeTextField[] => [];
const containerDisplayText: DeclarativeNodeDescriptor['text'] = (node, localize) => (
    declarativeTextFields(node, localize, node.kind === 'group' ? ['title', 'description'] : ['description'])
);

/**
 * Inert semantic data stays readable in every declarative host: a widget body, a frozen Board
 * snapshot and a transcript block draw the same public data nodes plugin authors use
 * (`Metric`, `DataRows`, `DataTable`, `Chart`). A live Resource read is supplied by the mounted
 * host's `renderDataNode`; a node whose frozen bytes no longer match its fields draws nothing rather
 * than a guessed value.
 */
/** The rows a collection's first read reserves: its length is the source's, so the same few rows every widget had. */
const DECLARATIVE_DATA_PENDING_ROWS = 3;

const renderDeclarativeData: DeclarativeNodeRenderer = (value, context) => {
    const key = readDeclarativePath(value, context.nodePath);
    if (context.renderDataNode) return context.renderDataNode(value, key);
    const { path: _path, order: _order, ...authored } = value;
    const node = context.host.readDataNode(authored);
    if (!node || !('data' in node)) return null;
    return node.kind === 'table' && node.data.kind === 'value' && node.next !== undefined && context.tablePaging
        ? <PagedDeclarativeTable key={key} base={value} initial={{ ...node, data: node.data }} path={key} context={context} paging={context.tablePaging} />
        : renderParsedDeclarativeData(node, key, context);
};

type TableNode = Extract<PluginDeclarativeNodeV2, { kind: 'table' }>;

function readPageTable(value: unknown, path: string, fallbackPath = 'root'): RecordValue | undefined {
    const node = readDeclarativeRecord(value);
    if (!node) return undefined;
    const here = readDeclarativePath(node, fallbackPath);
    if (here === path) return node.kind === 'table' ? node : undefined;
    if (!Array.isArray(node.children)) return undefined;
    for (const [index, child] of node.children.entries()) {
        const match = readPageTable(child, path, `${here}.children[${index}]`);
        if (match) return match;
    }
    return undefined;
}

function PagedDeclarativeTable({ base, initial, path, context, paging }: Readonly<{
    base: RecordValue;
    initial: TableNode & { data: Extract<TableNode['data'], { kind: 'value' }> };
    path: string;
    context: DeclarativeNodeRenderContext;
    paging: DeclarativeTablePaging;
}>) {
    const request = React.useRef<AbortController | null>(null);
    const [page, setPage] = React.useState<{
        base: RecordValue;
        read: DeclarativeTablePaging['read'];
        next: TableNode['next'];
        incomplete: TableNode['incomplete'];
        rows?: readonly unknown[];
        status?: 'loading';
        error?: PluginUiResourceError;
    }>();
    React.useEffect(() => () => {
        request.current?.abort();
        request.current = null;
    }, [base, paging.read]);
    const current = page?.base === base && page.read === paging.read ? page : undefined;
    const next = current ? current.next : initial.next;
    const incomplete = current ? current.incomplete : initial.incomplete;
    const shownRows = current?.rows;
    const registerShownTable = context.registerShownTable;
    React.useLayoutEffect(() => {
        if (!registerShownTable || !shownRows) return;
        return registerShownTable(path, () => ({
            ...initial,
            // The transport projection creates a fresh JSON value for this document.
            data: { kind: 'value', value: projectNativeJsonValueForTransport(shownRows) as PluginJsonValueV2 },
            rows: [],
            next,
            incomplete: next !== undefined || incomplete === true,
        }));
    }, [initial, incomplete, next, path, registerShownTable, shownRows]);

    async function loadMore() {
        if (next === undefined || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const attempt = { base, read: paging.read, next, incomplete, rows: current?.rows };
        setPage({ ...attempt, status: 'loading' });
        try {
            const root = await paging.read(next, controller.signal);
            if (controller.signal.aborted) return;
            const candidate = readPageTable(root, path);
            if (!candidate) throw new Error('plugin_declarative_table_page_invalid');
            const { path: _path, order: _order, ...authored } = candidate;
            const parsed = context.host.readDataNode(authored);
            if (parsed?.kind !== 'table' || parsed.data.kind !== 'value') throw new Error('plugin_declarative_table_page_invalid');
            const { readDataRows } = context.host;
            const shown = current?.rows ?? readDataRows(initial.data.value, initial.rows);
            const incoming = readDataRows(parsed.data.value, parsed.rows);
            setPage({ ...attempt, next: parsed.next, incomplete: parsed.incomplete, rows: [...shown, ...incoming] });
        } catch (error) {
            if (!controller.signal.aborted) setPage({ ...attempt, error: readPluginUiResourceError(error) });
        } finally {
            if (request.current === controller) request.current = null;
        }
    }
    return <HappierStack gap={resolveHappierLayoutGap('small', context.presentationTheme.spacing)}>
        {renderParsedDeclarativeData({ ...initial, incomplete: next === undefined ? incomplete : false }, path, context, { rows: current?.rows })}
        {next === undefined ? null : <>
            <context.host.Text>{paging.more}</context.host.Text>
            <Button title={paging.loadMore} variant="secondary" busy={current?.status === 'loading'} onPress={loadMore} />
            {current?.error ? <context.host.Text>{typeof paging.failed === 'string' ? paging.failed : paging.failed(current.error)}</context.host.Text> : null}
        </>}
    </HappierStack>;
}

function renderParsedDeclarativeData(
    node: Extract<PluginDeclarativeNodeV2, { data: unknown }>,
    key: string,
    context: DeclarativeNodeRenderContext,
    paging?: Readonly<{ rows?: readonly unknown[] }>,
): React.ReactNode {
    const testID = `plugin-declarative-${node.kind}`;
    const theme = context.presentationTheme;
    const columns = node.kind === 'rows' || node.kind === 'table' ? node.columns.map((column) => ({ label: context.localize(column.label),
        ...(column.priority ? { priority: column.priority } : {}), ...(column.proportion ? { proportion: true } : {}) })) : [];
    const collection = node.kind === 'rows' || node.kind === 'table' ? { testID, theme, columns,
        ...(node.label ? { label: context.localize(node.label) } : {}),
        ...(node.incomplete ? { incomplete: context.host.incompleteText } : {}) } : null;
    if (node.data.kind !== 'value') {
        if (!context.dataPending) return null;
        if (node.kind === 'metric') {
            return <HappierDataMetric key={key} testID={testID} theme={theme} label={context.localize(node.label)} value="" pending
                {...(node.comparison ? { comparison: { value: '', label: context.localize(node.comparison.label), meaning: node.comparison.meaning } } : {})} />;
        }
        if (node.kind === 'chart') {
            return 'series' in node
                ? <StackedSeriesChart key={key} testID={testID} theme={theme} label={context.localize(node.label)} variant={node.style}
                    size="full" barEmphasis="none" fitHeight={context.widgetPresentation?.geometry?.height} series={[]} pending />
                : <HappierDataChart key={key} testID={testID} theme={theme} label={context.localize(node.label)} style={node.style}
                    fitHeight={context.widgetPresentation?.geometry?.height} points={[]} pending />;
        }
        if (node.kind === 'countedGroups') {
            return <HappierDataRows key={key} testID={testID} theme={theme} label={context.localize(node.label)} rows={[]}
                columns={[{ label: '' }, ...(node.example ? [{ label: '' }] : [])]} pendingRows={DECLARATIVE_DATA_PENDING_ROWS} />;
        }
        // A collection's length is the source's; a first read reserves the shared few rows, in the rows' own shape.
        const reserved = { ...collection!, rows: [], pendingRows: DECLARATIVE_DATA_PENDING_ROWS };
        return node.kind === 'table' ? <HappierDataTable key={key} {...reserved} columnsOverflow="scroll" /> : <HappierDataRows key={key} {...reserved} />;
    }
    const data = node.data.value;
    const { readDataField: readPluginDeclarativeDataFieldV1, readDataRows: readPluginDeclarativeDataRowsV1 } = context.host;
    try {
        if (node.kind === 'metric') {
            return <HappierDataMetric key={key} testID={testID} theme={theme} label={context.localize(node.label)}
                value={readPluginDeclarativeDataFieldV1(data, node.value)} {...(node.unit ? { unit: context.localize(node.unit) } : {})}
                {...(node.comparison ? { comparison: { value: String(readPluginDeclarativeDataFieldV1(data, node.comparison.value)),
                    label: context.localize(node.comparison.label), meaning: node.comparison.meaning } } : {})} />;
        }
        const rows = paging?.rows ?? readPluginDeclarativeDataRowsV1(data, node.rows);
        if (node.kind === 'chart') {
            const categoryLabel = (row: unknown) => {
                const label = readPluginDeclarativeChartCategoryLabelV1(node, row);
                return label === undefined ? {} : { label: context.localize(label) };
            };
            // Each bucket opens the host's lens, the same owner its Usage charts use.
            const renderPlotOverlay = context.host.renderSeriesLens;
            if ('series' in node) {
                const series = new Map<string, { id: string; label: string; points: HappierSeriesPoint[] }>();
                const categories = new Map<string, HappierSeriesPoint>();
                for (const row of rows) {
                    const name = String(readPluginDeclarativeDataFieldV1(row, node.series));
                    let entry = series.get(name);
                    if (!entry) { entry = { id: name, label: name, points: [] }; series.set(name, entry); }
                    const point = { ...createHappierSeriesCategoryPoint(
                        readPluginDeclarativeDataFieldV1(row, node.x), Number(readPluginDeclarativeDataFieldV1(row, node.value))), ...categoryLabel(row) };
                    entry.points.push(point);
                    if (!categories.has(point.id)) categories.set(point.id, point);
                }
                const orderedSeries = [...series.values()];
                const first = orderedSeries[0];
                if (first) {
                    // Chart geometry takes the bucket order from the first series that names each bucket.
                    const firstPoints = new Map(first.points.map(point => [point.id, point]));
                    first.points = [...categories.values()].map(point => firstPoints.get(point.id) ?? { ...point, y: null });
                }
                return <StackedSeriesChart key={key} testID={testID} theme={theme} label={context.localize(node.label)} variant={node.style}
                    size="full" barEmphasis="none" fitHeight={context.widgetPresentation?.geometry?.height} series={orderedSeries}
                    renderPlotOverlay={renderPlotOverlay} />;
            }
            return <HappierDataChart key={key} testID={testID} theme={theme} label={context.localize(node.label)} style={node.style}
                fitHeight={context.widgetPresentation?.geometry?.height} renderPlotOverlay={renderPlotOverlay}
                {...(node.x.period ? { period: true } : {})}
                {...(node.partial ? { partialLabel: context.localize(node.partial.label) } : {})}
                points={rows.map((row) => {
                    const x = readPluginDeclarativeDataFieldV1(row, node.x);
                    return { x: typeof x === 'boolean' ? String(x) : x, y: Number(readPluginDeclarativeDataFieldV1(row, node.y)), ...categoryLabel(row),
                        ...(node.partial ? { partial: readPluginDeclarativeDataFieldV1(row, node.partial.field) === true } : {}) };
                })} />;
        }
        if (node.kind === 'countedGroups') {
            return <HappierCountedGroups key={key} testID={testID} theme={theme} label={context.localize(node.label)}
                words={context.host.countedGroupsWords} width={context.widgetPresentation?.geometry?.width}
                sourceName={node.sourceName} sourceMark={node.sourceService ? context.host.renderServiceMark?.(node.sourceService) : undefined} total={node.total} reading={node.reading}
                groups={rows.map((row) => {
                    const request = context.resolveCountedGroupRequest?.(node, row);
                    return {
                        name: String(readPluginDeclarativeDataFieldV1(row, node.name)),
                        count: Number(readPluginDeclarativeDataFieldV1(row, node.count)),
                        ...(node.example ? { example: String(readPluginDeclarativeDataFieldV1(row, node.example)) } : {}),
                        state: readPluginDeclarativeDataFieldV1(row, node.state) as PluginDeclarativeCountedGroupStateV1,
                        ...(request ? { request } : {}),
                    };
                })} />;
        }
        const cells = rows.map((row) => node.columns.map((column) => readPluginDeclarativeDataFieldV1(row, column.field)));
        const shared = { ...collection!, rows: cells,
            ...(node.mark ? { marks: rows.map(row => {
                const passed = readPluginDeclarativeDataFieldV1(row, node.mark!.field) === true;
                const state = passed ? node.mark!.whenTrue : node.mark!.whenFalse;
                return { passed, label: context.localize(state.label), meaning: state.meaning };
            }) } : {}) };
        return node.kind === 'table' ? <HappierDataTable key={key} {...shared} columnsOverflow="scroll" windowRows={paging !== undefined} />
            : <HappierDataRows key={key} {...shared} />;
    } catch {
        return null;
    }
}

/**
 * One renderer per declarative node kind, keyed by the protocol vocabulary.
 *
 * This `Record<PluginDeclarativeNodeV2['kind'], …>` is the schema→renderer
 * closure for the node vocabulary itself, matching the tone/variant/state tables
 * above. The predecessor was an `if (node.kind === …)` chain over a schema typed
 * `z.ZodType<unknown>`: a node kind added in Protocol reached this file as a
 * string nobody handled and rendered as nothing at all. A new member now has to
 * decide what it renders before it can compile.
 */
const DECLARATIVE_NODE_RENDERERS = Object.freeze({
    metric: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label', 'unit']), renderDeclarativeData),
    table: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label']), renderDeclarativeData),
    rows: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label']), renderDeclarativeData),
    chart: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label']), renderDeclarativeData),
    countedGroups: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label']), renderDeclarativeData),
    dragSource: declarativeNode(noDisplayText, (node, context) => {
        const children = renderDeclarativeChildren(node, context);
        return context.renderDragNode?.(node, children) ?? children;
    }, true),
    dropTarget: declarativeNode(noDisplayText, (node, context) => {
        const children = renderDeclarativeChildren(node, context);
        return context.renderDragNode?.(node, children) ?? children;
    }, true),
    stack: declarativeNode(containerDisplayText, renderDeclarativeContainer, true),
    group: declarativeNode(containerDisplayText, renderDeclarativeContainer, true),
    list: declarativeNode(noDisplayText, (node, context) => {
        const label = context.localize(node.label);
        const path = readDeclarativePath(node, context.nodePath);
        return (
            <HappierList
                key={path}
                testID={`plugin-declarative-list:${path}`}
                {...(label ? { accessibilityLabel: label } : {})}
                style={{ gap: 8 }}
            >
                {renderDeclarativeChildren(node, context)}
            </HappierList>
        );
    }, true),
    section: declarativeNode((node, localize) => [
        ...declarativeTextFields(node, localize, ['title']),
        ...declarativeTextFields(node, localize, ['footer']).map((field) => ({ ...field, afterChildren: true })),
    ], (node, context) => {
        const footer = readDisplayText(context, 'footer');
        return (
            <HappierListSection
                key={readDeclarativePath(node, context.nodePath)}
                title={readDisplayText(context, 'title')}
                titleContent={context.renderText ? renderDisplayText(context, 'title') : undefined}
            >
                {renderDeclarativeChildren(node, context)}
                {footer ? <context.host.Text style={{ color: context.presentationTheme.colors.secondaryText }}>{renderDisplayText(context, 'footer')}</context.host.Text> : null}
            </HappierListSection>
        );
    }, true),
    actionPanel: declarativeNode(noDisplayText, (node, context) => {
        const title = context.localize(node.title);
        const path = readDeclarativePath(node, context.nodePath);
        return (
            <HappierActionPanel
                key={path}
                testID={`plugin-declarative-action-panel:${path}`}
                {...(title ? { title } : {})}
            >
                <HappierActionPanelSection>
                    {renderDeclarativeChildren(node, context)}
                </HappierActionPanelSection>
            </HappierActionPanel>
        );
    }, true),
    item: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['title', 'subtitle', 'detail']), (node, context) => {
        const affordance = node.action === undefined ? null : context.resolveAction(node);
        const toneLabel = resolveToneAccessibilityLabel(context, node.tone);
        const iconToken = typeof node.icon === 'string' ? node.icon : null;
        const title = readDisplayText(context, 'title');
        const subtitle = readDisplayText(context, 'subtitle');
        const detail = readDisplayText(context, 'detail');
        const path = readDeclarativePath(node, context.nodePath);
        return (
            <HappierListItem
                key={path}
                testID={`plugin-declarative-item:${path}`}
                title={title}
                subtitle={subtitle || undefined}
                detail={detail || undefined}
                titleContent={context.renderText ? renderDisplayText(context, 'title') : undefined}
                subtitleContent={context.renderText ? renderDisplayText(context, 'subtitle') : undefined}
                detailContent={context.renderText ? renderDisplayText(context, 'detail') : undefined}
                icon={iconToken ? context.host.renderIcon(iconToken, 'small', undefined, context.direction) : undefined}
                accessibilityLabel={[toneLabel, title, subtitle, detail].map(part => part?.trim()).filter(Boolean).join('. ') || undefined}
                tone={resolveDeclarativePresentationTone(node.tone)}
                busy={affordance?.busy === true}
                theme={context.presentationTheme}
                minimumTouchTarget={context.minimumTouchTarget}
                {...(affordance
                    ? {
                        disabled: affordance.disabled,
                        // An admitted Action row keeps one Pressable identity
                        // while it becomes busy, denied, or temporarily
                        // unavailable. The disabled owner suppresses this
                        // fallback, so it cannot dispatch; retaining the host
                        // node preserves focus and its accessible role.
                        onPress: affordance.onPress ?? RETAIN_DISABLED_ACTION_STRUCTURE,
                    }
                    : node.action === undefined
                        ? {}
                        : {
                            disabled: true,
                            onPress: RETAIN_DISABLED_ACTION_STRUCTURE,
                        })}
            />
        );
    }),
    state: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['title', 'description']), (node, context) => {
        const presentation = resolveStatePresentation(node.state);
        const description = readDisplayText(context, 'description');
        const iconToken = typeof node.icon === 'string' ? node.icon : null;
        const color = resolveDeclarativeToneColor(context.presentationTheme, presentation.tone);
        const textColor = resolveHappierToneTextColor(context.presentationTheme, resolveDeclarativePresentationTone(presentation.tone));
        const path = readDeclarativePath(node, context.nodePath);
        if (context.stateLine) {
            const lineColor = presentation.tone === 'danger' ? color : context.presentationTheme.colors.secondaryText;
            return (
                <HappierStateLine
                    key={path}
                    testID={`plugin-declarative-state:${path}`}
                    accessibilitySemantics={presentation.role === 'alert' ? 'alert' : 'status'}
                    icon={presentation.busy
                        ? context.useSharedSpinner
                            ? context.host.renderSpinner(context.presentationTheme.colors.secondaryText)
                            : <HappierSpinner color={context.presentationTheme.colors.secondaryText} animationEnabled={false} />
                        : (iconToken ? context.host.renderIcon(iconToken, 'small', lineColor, context.direction) : undefined)}
                >
                    <context.host.Text style={{ color: presentation.tone === 'danger' ? textColor : lineColor, ...HAPPIER_STATE_LINE_METRICS.text }}>
                        {renderDisplayText(context, 'title')}{description ? ' · ' : null}{description ? renderDisplayText(context, 'description') : null}
                    </context.host.Text>
                </HappierStateLine>
            );
        }
        return (
            <HappierInfoState
                key={path}
                testID={`plugin-declarative-state:${path}`}
                accessibilityRole={presentation.role}
                accessibilityLiveRegion="polite"
                busy={presentation.busy}
            >
                <HappierInfoTile
                    icon={presentation.busy
                        ? context.useSharedSpinner
                            ? context.host.renderSpinner(color)
                            : <HappierSpinner color={color} animationEnabled={false} />
                        : (iconToken
                            ? context.host.renderIcon(iconToken, 'large', color, context.direction)
                            : undefined)}
                    title={<context.host.Text style={{ color: textColor }}>{renderDisplayText(context, 'title')}</context.host.Text>}
                    description={description ? <context.host.Text style={{ color: context.presentationTheme.colors.secondaryText }}>{renderDisplayText(context, 'description')}</context.host.Text> : undefined}
                />
            </HappierInfoState>
        );
    }),
    metadata: declarativeNode((node, localize) => [
        ...declarativeTextFields(node, localize, ['title']),
        ...(Array.isArray(node.entries) ? node.entries : []).flatMap((entryValue, index) => {
            const entry = readDeclarativeRecord(entryValue);
            return entry ? declarativeTextFields(entry, localize, ['label', 'value'])
                .map((field) => ({ ...field, field: `entries[${index}].${field.field}` })) : [];
        }),
    ], (node, context) => {
        const entries = Array.isArray(node.entries) ? node.entries : [];
        const title = readDisplayText(context, 'title');
        const path = readDeclarativePath(node, context.nodePath);
        return <HappierMetadata
            key={path}
            testID={`plugin-declarative-metadata:${path}`}
            title={title || undefined}
            titleContent={context.renderText ? renderDisplayText(context, 'title') : undefined}
            theme={context.presentationTheme}
            entries={entries.flatMap((entryValue, index) => {
                const entry = readDeclarativeRecord(entryValue);
                if (!entry) return [];
                const label = readDisplayText(context, `entries[${index}].label`);
                const value = readDisplayText(context, `entries[${index}].value`);
                return [{
                    label,
                    value,
                    labelContent: context.renderText ? renderDisplayText(context, `entries[${index}].label`) : undefined,
                    valueContent: context.renderText ? renderDisplayText(context, `entries[${index}].value`) : undefined,
                    tone: resolveDeclarativePresentationTone(entry.tone),
                    testID: `plugin-declarative-metadata-entry:${path}:${index}`,
                    accessibilityLabel: [resolveToneAccessibilityLabel(context, entry.tone), label, value]
                        .filter((part): part is string => Boolean(part))
                        .join(': '),
                }];
            })}
        />;
    }),
    text: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['text']), (node, context) => {
        const toneLabel = resolveToneAccessibilityLabel(context, node.tone);
        const text = readDisplayText(context, 'text');
        return (
            <context.host.Text
                key={readDeclarativePath(node, context.nodePath)}
                testID={`plugin-declarative-text:${readDeclarativePath(node, context.nodePath)}`}
                selectable
                {...(toneLabel ? { accessibilityLabel: `${toneLabel}: ${text}` } : {})}
                style={{ color: resolveHappierToneTextColor(context.presentationTheme, resolveDeclarativePresentationTone(node.tone)) }}
            >
                {renderDisplayText(context, 'text')}
            </context.host.Text>
        );
    }),
    markdown: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['text'])
        .map((field) => ({ ...field, format: 'markdown' as const })), (node, context) => (
        <HappierMarkdown
            key={readDeclarativePath(node, context.nodePath)}
            testID={`plugin-declarative-markdown:${readDeclarativePath(node, context.nodePath)}`}
            value={readDisplayText(context, 'text')}
            selectable
            renderContent={(input) => context.renderMarkdown
                ? context.renderMarkdown(readDisplayTextBlock(context, 'text'), input.selectable, input.testID)
                : context.host.renderMarkdown(input)}
        />
    )),
    status: declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label', 'value']), (node, context) => {
        const label = readDisplayText(context, 'label');
        const value = readDisplayText(context, 'value');
        // Declarative status may carry its whole meaning in `tone` while the
        // label and value stay neutral. Sighted users read that as colour, so
        // the shared owner is given the same meaning in words, exactly once.
        const toneLabel = resolveToneAccessibilityLabel(context, node.tone);
        const accessibilityLabel = toneLabel
            ? [toneLabel, label, value].filter((part) => part.length > 0).join(': ')
            : undefined;
        return (
            <HappierStatus
                key={readDeclarativePath(node, context.nodePath)}
                testID="plugin-declarative-status"
                label={<context.host.Text>{renderDisplayText(context, 'label')}</context.host.Text>}
                value={(
                    <context.host.Text
                        testID={`plugin-declarative-status-value:${readDeclarativePath(node, context.nodePath)}`}
                        selectable
                        style={{ color: resolveHappierToneTextColor(context.presentationTheme, resolveDeclarativePresentationTone(node.tone)) }}
                    >
                        {renderDisplayText(context, 'value')}
                    </context.host.Text>
                )}
                tone={resolveDeclarativePresentationTone(node.tone)}
                theme={context.presentationTheme}
                contrast={context.contrast}
                {...(accessibilityLabel ? { accessibilityLabel } : {})}
                accessibilityLiveRegion="polite"
            />
        );
    }),
    action: {
        ...declarativeNode((node, localize) => declarativeTextFields(node, localize, ['label']), (node, context) => {
            const affordance = context.resolveAction(node);
            return affordance ? context.host.renderAction(node, affordance, context, renderDisplayText(context, 'label')) : null;
        }),
        snapshotVisible: (node: RecordValue) => node.action !== undefined,
    },
    field: declarativeNode(noDisplayText, (node, context) => context.renderField(node)),
    collectionList: declarativeNode(noDisplayText, (node, context) => context.renderCollectionList(node)),
    targetedSurface: declarativeNode(noDisplayText, (node, context) => context.renderTargetedSurface?.(node) ?? null),
    widgetArea: declarativeNode(noDisplayText, (node, context) => context.renderWidgetArea?.(node) ?? null),
} satisfies Readonly<Record<PluginDeclarativeNodeV2['kind'], DeclarativeNodeDescriptor>>);

function readDeclarativeNodeDescriptor(node: RecordValue): DeclarativeNodeDescriptor | undefined {
    return typeof node.kind === 'string' && Object.hasOwn(DECLARATIVE_NODE_RENDERERS, node.kind)
        ? DECLARATIVE_NODE_RENDERERS[node.kind as PluginDeclarativeNodeV2['kind']]
        : undefined;
}

export function renderDeclarativeNode(
    nodeValue: unknown,
    context: DeclarativeNodeRenderContext,
    fallbackPath = 'root',
): React.ReactNode {
    const node = readDeclarativeRecord(nodeValue);
    if (!node) return null;
    const descriptor = readDeclarativeNodeDescriptor(node);
    return descriptor ? descriptor.render(node, {
        ...context,
        nodePath: readDeclarativePath(node, fallbackPath),
        textFields: new Map(descriptor.text(node, context.localize).map((field) => [field.field, field])),
    }) : null;
}

/** Frozen glyph sources, projected through the same vocabulary, field model and paths as rendering. */
export function projectDeclarativeStructuredFindText(root: unknown, isActionSelectionValid: (action: unknown) => boolean): readonly DeclarativeFindTextBlock[] {
    const blocks: DeclarativeFindTextBlock[] = [];
    const visit = (nodeValue: unknown, fallbackPath: string): void => {
        const node = readDeclarativeRecord(nodeValue);
        if (!node) return;
        const descriptor = readDeclarativeNodeDescriptor(node);
        if (!descriptor || (descriptor.snapshotVisible && !isActionSelectionValid(node.action))) return;
        const path = readDeclarativePath(node, fallbackPath);
        const fields = descriptor.text(node, readDeclarativeText);
        const append = (field: DeclarativeTextField) => blocks.push({
            id: `structured-declarative:${path}:${field.field}`,
            text: field.text,
            ...(field.format ? { format: field.format } : {}),
        });
        fields.filter((field) => !field.afterChildren).forEach(append);
        if (descriptor.children && Array.isArray(node.children)) {
            node.children.forEach((child, index) => visit(child, `${path}.children[${index}]`));
        }
        fields.filter((field) => field.afterChildren).forEach(append);
    };
    visit(root, 'root');
    return blocks;
}
