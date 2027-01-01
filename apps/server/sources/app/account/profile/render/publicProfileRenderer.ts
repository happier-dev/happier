/// <reference path="./reactNativeWeb.d.ts" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StyleSheet } from 'react-native-web';
import { HappierUiEnvironmentProvider, HappierUiTypographyProvider } from '@happier-dev/plugin-ui/environment';
import { HappierPublicProfile } from '@happier-dev/plugin-ui/components';
import { formatHappierCapabilityCount, HAPPIER_PAGE_METRICS, HAPPIER_PUBLIC_PROFILE_HERO_METRICS, usagePlanetMeridianWeight } from '@happier-dev/plugin-ui/presentation';
import type {
    HappierPublicProfileHeroGeometry,
    HappierPublicProfileStorePublishedHost,
    UsagePlanetSpec,
} from '@happier-dev/plugin-ui/presentation';
import { buildHappierSeriesPath, createHappierPeriodReading, createHappierSeriesCategoryPoint, HAPPIER_DATA_METRICS, resolveHappierSeriesGeometry, resolveHappierSeriesRampColor } from '@happier-dev/plugin-ui/presentation';
import { createPlanetDots, createPlanetScene, planetLightForProgress } from '@happier-dev/brand/planet';
import { registryKindWordEn } from '@happier-dev/protocol/registries/registryKindCopy';
import type { PublicProfileReadResultV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { isPluginDeclarativeDataNodeV1, readPluginDeclarativeChartCategoryLabelV1, readPluginDeclarativeDataFieldV1, readPluginDeclarativeDataRowsV1, type PluginDeclarativeCountedGroupStateV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import type { ReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { createPublicProfileTheme, PUBLIC_PROFILE_TYPOGRAPHY, PUBLIC_PROFILE_PALETTES } from './publicProfileEnvironment';
import { publicProfileBrand, publicProfilePageLabels, publicProfileWithdrawalLabels, PUBLIC_PROFILE_LOCALE } from './publicProfileLabels';
import { createPublicProfileAgentPresentation } from './publicProfileAgentPresentation';
import { publicProfileUsageLabels } from './publicProfileUsageLabels';
import type { PublicProfileHeroData } from './publicProfileHero';
import { REPORT_CHART_KEY_ATTRIBUTE, REPORT_CHART_LAYOUT } from '../../../reports/reportChartLayout';

export type PublicProfileBodyInput = Readonly<{
    result: PublicProfileReadResultV1;
    scheme: 'light' | 'dark';
    hero?: PublicProfileHeroData;
    singleColumn?: boolean;
    /** The service a paused or unavailable page is on; a published view carries its own. */
    service?: string;
    /** When the page is served, for its synced age; the same instant its validator uses. */
    nowMs?: number;
    /** Creator's published Store listings for an admitted `store_published` widget. */
    storePublished?: HappierPublicProfileStorePublishedHost;
}>;

/** A Published in Store card's kind and adoption facts, in the words the Store's own cards use. */
const PUBLIC_PROFILE_STORE_CARD_LABELS = {
    kindLabel: registryKindWordEn,
    usesLabel: (count: number) => `${formatHappierCapabilityCount(count)} ${count === 1 ? 'use' : 'uses'}`,
    likesLabel: (count: number) => `${formatHappierCapabilityCount(count)} ${count === 1 ? 'like' : 'likes'}`,
} satisfies Pick<HappierPublicProfileStorePublishedHost, 'kindLabel' | 'usesLabel' | 'likesLabel'>;

/** A plain image that can paint before any script runs. */
function renderProfileImage(url: string) {
    return createElement('img', { src: url, alt: '', loading: 'lazy', decoding: 'async',
        style: { display: 'block', width: '100%', height: '100%', objectFit: 'cover' } });
}

/** The same portable page as owner preview, rendered before any client effects or measurement. */
export function renderPublicProfileBody(input: PublicProfileBodyInput): { markup: string; css: string } {
    const hero = input.hero;
    const palette = PUBLIC_PROFILE_PALETTES[input.scheme];
    const withdrawnKind = input.result.kind === 'paused' ? 'paused' : 'unavailable';
    const view = input.result.kind === 'published' ? createElement(HappierPublicProfile, { view: input.result.view,
        brand: publicProfileBrand(input.result.view.service.displayName),
        labels: { ...publicProfilePageLabels(input.result.view, input.nowMs), ...(hero?.credit ? { heroCredit: hero.credit } : {}) },
        singleColumn: input.singleColumn ?? false,
        usage: {
            cold: true,
            paint: { accent: createPublicProfileTheme(input.scheme).colors.accent, paper: palette.background, dark: input.scheme === 'dark' },
            agent: createPublicProfileAgentPresentation(input.result.view.snapshot.facts, input.scheme,
                rank => resolveHappierSeriesRampColor(palette.foreground, palette.background, rank)),
            labels: publicProfileUsageLabels(input.result.view),
            renderPlanet: (spec: UsagePlanetSpec) => renderUsagePlanet(spec, input.scheme),
        },
        renderAvatarImage: renderProfileImage,
        ...(input.storePublished ? { storePublished: { ...PUBLIC_PROFILE_STORE_CARD_LABELS, renderCover: renderProfileImage, ...input.storePublished } } : {}),
        ...(hero ? { renderHero: (geometry: HappierPublicProfileHeroGeometry) => {
            const images = hero.editions[input.scheme][geometry.singleColumn ? 'phone' : 'wide'];
            // The page's media rules hide whole editions. Only the visible band's CSS requests pixels.
            return createElement('div', { 'aria-hidden': true,
                style: { height: geometry.bandHeightPx, backgroundSize: 'cover', backgroundPosition: 'center',
                    backgroundImage: `image-set(url(${JSON.stringify(images.one.src)}) 1x, url(${JSON.stringify(images.two.src)}) 2x)` } });
        } } : {}),
    }) : createElement(HappierPublicProfile, { result: input.result,
        labels: publicProfileWithdrawalLabels(input.result, input.service), brand: publicProfileBrand(input.service),
        singleColumn: input.singleColumn ?? false,
        renderAvatarImage: renderProfileImage,
        renderPlanet: (spec: UsagePlanetSpec) => renderUsagePlanet(spec, input.scheme),
        renderHero: (geometry: HappierPublicProfileHeroGeometry) => renderQuietHorizon(geometry, input.scheme, withdrawnKind) });
    const markup = renderToStaticMarkup(createElement(HappierUiEnvironmentProvider, {
        environment: { theme: createPublicProfileTheme(input.scheme),
            localization: { locale: PUBLIC_PROFILE_LOCALE, direction: 'ltr', translate: (_key, fallback) => fallback ?? '' },
            accessibility: { textScale: 1, reducedMotion: true, screenReaderEnabled: false, contrast: 'normal' },
            platform: { platform: 'web', colorScheme: input.scheme },
            insets: { safeArea: { top: 0, right: 0, bottom: 0, left: 0 } } },
        children: createElement(HappierUiTypographyProvider, { typography: PUBLIC_PROFILE_TYPOGRAPHY, children: view }),
    }), { identifierPrefix: `public-profile-${input.scheme}-${input.singleColumn ? 'phone' : 'wide'}-` });
    return { markup, css: StyleSheet.getSheet().textContent };
}

export type ReportSnapshotBodyInput = Readonly<{ snapshot: ReportSnapshotV1; chartCid: string }>;

/** The server's RNW renderer owns report markup so mail never needs a browser or client renderer. */
export function renderReportSnapshotBody(input: ReportSnapshotBodyInput): Readonly<{ markup: string; css: string; chartSvg?: string }> {
    const charts: ReportChart[] = [];
    const { snapshot } = input;
    const source = 'board' in snapshot ? snapshot.board : snapshot.view;
    const title = 'board' in snapshot ? snapshot.board.name ?? source.id : 'Data View digest';
    const sections = 'board' in snapshot
        ? snapshot.widgets.map(widget => ({ ...widget, key: widget.ref.instanceId }))
        : [{ kind: 'snapshot' as const, key: source.id, title: 'Hosted Data View', preview: snapshot.preview }];
    const widgets = sections.map((widget, index) => createElement('section', {
        key: `${widget.key}-${index}`, style: { borderTop: '1px solid #e6e3ea', padding: '16px 0' },
    },
    createElement('h2', { style: { margin: '0 0 12px', fontSize: 18 } }, widget.title),
    widget.kind === 'failure'
        ? createElement('p', { style: { margin: 0, color: '#8a2d25' } }, 'This widget couldn’t be included.')
        : createElement('div', null,
            widget.preview.asOf === snapshot.asOf ? null : createElement('p', null, `Captured ${formatReportInstant(widget.preview.asOf)}`),
            widget.preview.provenance.map((source, sourceIndex) =>
                createElement('p', { key: sourceIndex }, source.label)),
            renderReportNode(widget.preview.document.root, String(index), charts))));
    const content = createElement('main', { style: { maxWidth: 720, margin: '0 auto', padding: 24, color: '#1c1b1f', backgroundColor: '#ffffff', fontFamily: 'Inter, Arial, sans-serif' } },
        createElement('header', { style: { marginBottom: 20 } },
            createElement('h1', { style: { margin: 0, fontSize: 24 } }, title),
            createElement('p', { style: { margin: '6px 0 0', color: '#5f5d64', fontSize: 13 } }, `Captured ${formatReportInstant(snapshot.asOf)}`)),
        charts.length ? createElement('img', { src: `cid:${input.chartCid}`, alt: charts.map(chart => chart.label).join(', '), style: { display: 'block', width: '100%', height: 'auto', marginBottom: 20 } }) : null,
        widgets);
    return {
        markup: renderToStaticMarkup(createElement(HappierUiEnvironmentProvider, {
            environment: { theme: createPublicProfileTheme('light'),
                localization: { locale: PUBLIC_PROFILE_LOCALE, direction: 'ltr', translate: (_key, fallback) => fallback ?? '' },
                accessibility: { textScale: 1, reducedMotion: true, screenReaderEnabled: false, contrast: 'normal' },
                platform: { platform: 'web', colorScheme: 'light' },
                insets: { safeArea: { top: 0, right: 0, bottom: 0, left: 0 } } },
            children: createElement(HappierUiTypographyProvider, { typography: PUBLIC_PROFILE_TYPOGRAPHY, children: content }),
        }), { identifierPrefix: `report-${source.id}-` }),
        css: StyleSheet.getSheet().textContent,
        ...(charts.length ? { chartSvg: renderReportChartsSvg(charts) } : {}),
    };
}

const REPORT_SERIES_COLORS = ['#2855d9', '#8957d8', '#008b6e', '#bd571d'];

type ReportChart = Readonly<{
    key: string;
    label: string;
    style: 'bar' | 'line' | 'area';
    series: readonly Readonly<{
        id: string;
        label: string;
        points: readonly ReturnType<typeof createHappierSeriesCategoryPoint>[];
    }>[];
}>;

const REPORT_COUNTED_GROUP_STATE_LABELS = {
    known: 'I know this',
    needsYou: 'I need you here',
    asks: 'I’ll ask you',
} satisfies Record<PluginDeclarativeCountedGroupStateV1, string>;

function renderReportNode(node: unknown, itemKey: string, charts: ReportChart[]): ReturnType<typeof createElement> | null {
    if (!node || typeof node !== 'object' || Array.isArray(node) || typeof (node as { kind?: unknown }).kind !== 'string') return null;
    const record = node as Readonly<Record<string, unknown>> & { kind: string };
    if (isPluginDeclarativeDataNodeV1(record)) {
        try {
            if (record.data.kind !== 'value') return null;
            if (record.kind === 'metric') {
                const value = formatReportValue(readPluginDeclarativeDataFieldV1(record.data.value, record.value));
                const unit = record.unit ? ` ${resolvePluginLocalizedStringV2Text(record.unit)}` : '';
                const comparison = record.comparison && {
                    label: resolvePluginLocalizedStringV2Text(record.comparison.label),
                    value: formatReportValue(readPluginDeclarativeDataFieldV1(record.data.value, record.comparison.value)),
                    meaning: record.comparison.meaning,
                };
                return createElement('p', { style: { margin: '8px 0', fontSize: 20, fontWeight: 600 } },
                    `${resolvePluginLocalizedStringV2Text(record.label)}: ${value}${unit}`,
                    comparison ? createElement('small', { style: { color: { good: '#006554', bad: '#8a2d25', neutral: '#5f5d64' }[comparison.meaning] } },
                        ` · ${comparison.label}: ${comparison.value}`) : null);
            }
            const rows = readPluginDeclarativeDataRowsV1(record.data.value, record.rows);
            if (record.kind === 'countedGroups') {
                const { example } = record;
                // The frozen report schema admits only whole nonnegative counts and known states.
                let total = 0;
                const groups = rows.map((row, index) => {
                    const count = readPluginDeclarativeDataFieldV1(row, record.count) as number;
                    const state = readPluginDeclarativeDataFieldV1(row, record.state) as PluginDeclarativeCountedGroupStateV1;
                    const name = readPluginDeclarativeDataFieldV1(row, record.name);
                    const sample = example ? readPluginDeclarativeDataFieldV1(row, example) : '';
                    total += count;
                    return createElement('li', { key: index },
                        `${name}: ${formatReportValue(count)} · ${REPORT_COUNTED_GROUP_STATE_LABELS[state]}${sample ? ` · ${sample}` : ''}`);
                });
                const label = resolvePluginLocalizedStringV2Text(record.label);
                return createElement('section', null,
                    createElement('h3', null, `${label} (${PUBLIC_PROFILE_REPORT_NUMBER_FORMAT.format(total)})`),
                    createElement('ul', null, groups));
            }
            if (record.kind === 'chart') {
                const label = resolvePluginLocalizedStringV2Text(record.label);
                const groups = new Map<string, { id: string; label: string; points: ReturnType<typeof createHappierSeriesCategoryPoint>[] }>();
                const namedSeries = 'series' in record;
                const partial = 'partial' in record ? record.partial : undefined;
                for (const row of rows) {
                    const coordinate = readPluginDeclarativeDataFieldV1(row, record.x);
                    const value = readPluginDeclarativeDataFieldV1(row, namedSeries ? record.value : record.y);
                    if (typeof value !== 'number') continue;
                    const id = namedSeries ? String(readPluginDeclarativeDataFieldV1(row, record.series)) : 'value';
                    const group = groups.get(id) ?? { id, label: namedSeries ? id : label, points: [] };
                    const annotation = partial && readPluginDeclarativeDataFieldV1(row, partial.field) === true
                        ? resolvePluginLocalizedStringV2Text(partial.label) : undefined;
                    const category = readPluginDeclarativeChartCategoryLabelV1(record, row);
                    group.points.push({ ...createHappierSeriesCategoryPoint(coordinate, value),
                        ...(category === undefined ? {} : { label: resolvePluginLocalizedStringV2Text(category) }),
                        ...(annotation ? { annotation } : {}) });
                    groups.set(id, group);
                }
                const series = [...groups.values()];
                const readPeriod = record.x.period
                    ? createHappierPeriodReading(series.flatMap(entry => entry.points.map(point => point.x)), PUBLIC_PROFILE_LOCALE, 'UTC') : undefined;
                charts.push({ key: itemKey, label, style: record.style, series });
                return createElement('section', null, createElement('h3', { [REPORT_CHART_KEY_ATTRIBUTE]: itemKey }, label), series.map((entry, seriesIndex) =>
                    createElement('div', { key: entry.id },
                        namedSeries ? createElement('h4', null,
                            createElement('span', { 'aria-hidden': true, style: { color: REPORT_SERIES_COLORS[seriesIndex % REPORT_SERIES_COLORS.length] } }, '\u25A0 '), entry.label) : null,
                        createElement('ul', null, entry.points.map((point, index) => {
                            const coordinate = point.label ?? readPeriod?.(point.x) ?? String(point.x);
                            const annotation = point.annotation && !coordinate.endsWith(` ${point.annotation}`)
                                ? point.annotation.startsWith('(') ? ` ${point.annotation}` : ` (${point.annotation})` : '';
                            const value = point.y === null ? '' : formatReportValue(point.y);
                            return createElement('li', { key: index }, `${coordinate}: ${value}${annotation}`);
                        })))));
            }
            if (record.kind === 'table' || record.kind === 'rows') {
                return createElement('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 14 } },
                    record.label || record.incomplete ? createElement('caption', null,
                        record.label ? resolvePluginLocalizedStringV2Text(record.label) : null,
                        record.label && record.incomplete ? ' · ' : null, record.incomplete ? 'Incomplete results' : null) : null,
                    createElement('thead', null, createElement('tr', null, record.columns.map((column, index) => createElement('th', { key: index, style: { textAlign: 'left', borderBottom: '1px solid #ddd', padding: '5px 4px' } }, resolvePluginLocalizedStringV2Text(column.label))))),
                    createElement('tbody', null, rows.map((row, rowIndex) => createElement('tr', { key: rowIndex }, record.columns.map((column, columnIndex) =>
                        createElement('td', { key: columnIndex, style: { borderBottom: '1px solid #eee', padding: '5px 4px' } }, formatReportValue(readPluginDeclarativeDataFieldV1(row, column.field))))))));
            }
        } catch {
            return null;
        }
        return null;
    }
    // Every node a snapshot keeps says its own words; tone, icons and layout stay with the live page.
    const words = (value: unknown, key: string, style = {}) => value === undefined ? null
        : createElement('p', { key, style: { margin: '8px 0', ...style } }, resolvePluginLocalizedStringV2Text(value));
    const fact = (entry: Readonly<Record<string, unknown>>, key: string | number) =>
        words(`${resolvePluginLocalizedStringV2Text(entry.label)}: ${resolvePluginLocalizedStringV2Text(entry.value)}`, String(key));
    if (record.kind === 'status') return fact(record, 'status');
    return createElement('div', null,
        words(record.title ?? record.label, 'title', { fontWeight: 600 }),
        ['text', 'subtitle', 'detail', 'description'].map(field => words(record[field], field)),
        Array.isArray(record.entries) ? record.entries.map(fact) : null,
        Array.isArray(record.children) ? record.children.map((child, index) => createElement('div', { key: index }, renderReportNode(child, `${itemKey}.${index}`, charts))) : null,
        words(record.footer, 'footer', { color: '#5f5d64' }));
}

function renderReportChartsSvg(charts: readonly ReportChart[]): string {
    const { width, bandHeight, nameY, marksY, plotX, plotWidth, plotHeight } = REPORT_CHART_LAYOUT;
    return renderToStaticMarkup(createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', fontFamily: 'Inter, Arial, sans-serif', width, height: charts.length * bandHeight, viewBox: `0 0 ${width} ${charts.length * bandHeight}` },
        charts.map((chart, chartIndex) => {
            const geometry = resolveHappierSeriesGeometry(chart.series, { width: plotWidth, height: plotHeight, variant: chart.style, fitLine: true });
            const originY = chartIndex * bandHeight + marksY;
            const slot = plotWidth / Math.max(1, geometry.buckets.length);
            const barWidth = Math.max(2, Math.min(HAPPIER_DATA_METRICS.barMaxWidthPx, slot - HAPPIER_DATA_METRICS.barGapPx));
            const stacked = chart.series.length > 1;
            // The shared geometry owns every extent, so a report stacks, fills and marks what the live chart does.
            const marks = chart.series.map((series, seriesIndex) => {
                const color = REPORT_SERIES_COLORS[seriesIndex % REPORT_SERIES_COLORS.length]!;
                const partialIds = new Set(series.points.filter(point => point.annotation).map(point => point.id));
                const points = geometry.buckets.map((bucket, index) => {
                    const { value, lower, upper } = bucket.values[seriesIndex]!;
                    return value === null ? null : { id: bucket.id, value, x: plotX + geometry.xAt(index), y: originY + geometry.yAt(upper), base: originY + geometry.yAt(lower) };
                });
                if (chart.style === 'bar') {
                    const hatch = `partial-${chartIndex}-${seriesIndex}`;
                    return [
                        partialIds.size ? createElement('defs', { key: hatch }, createElement('pattern', { id: hatch, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
                            createElement('rect', { width: 6, height: 6, fill: color }), createElement('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#ffffff', strokeWidth: 4 }))) : null,
                        ...points.map((point, index) => {
                            if (!point) return null;
                            const height = Math.max(point.value === 0 ? HAPPIER_DATA_METRICS.barStubPx : 0, Math.abs(point.base - point.y));
                            return createElement('rect', { key: `${series.id}-${index}`, x: plotX + slot * (index + 0.5) - barWidth / 2,
                                y: point.value < 0 ? point.base : point.base - height, width: barWidth, height, fill: partialIds.has(point.id) ? `url(#${hatch})` : color });
                        }),
                    ];
                }
                const runs: NonNullable<typeof points[number]>[][] = [];
                for (const [index, point] of points.entries()) {
                    if (!point) continue;
                    if (points[index - 1]) runs.at(-1)!.push(point);
                    else runs.push([point]);
                }
                const strokes = runs.map((samples, index) => {
                    const key = `${series.id}-${index}`;
                    if (samples.length === 1) return createElement('circle', { key, cx: samples[0]!.x, cy: samples[0]!.y, r: 2, fill: color });
                    if (chart.style === 'line') return createElement('path', { key, d: buildHappierSeriesPath(samples), fill: 'none', stroke: color, strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round' });
                    const tangents = stacked ? 'level' : 'monotone';
                    const base = samples.map(({ x, base: y }) => ({ x, y })).reverse();
                    return createElement('path', { key, d: `${buildHappierSeriesPath(samples, 1, tangents)} ${buildHappierSeriesPath(base, 1, tangents).replace(/^M/u, 'L')} Z`,
                        fill: color, stroke: '#ffffff', strokeWidth: HAPPIER_DATA_METRICS.areaSeamPx, strokeLinejoin: 'round' });
                });
                return [...strokes, ...points.map(point => point && partialIds.has(point.id)
                    ? createElement('circle', { key: `${series.id}-partial-${point.id}`, cx: point.x, cy: point.y, r: 3.5, fill: '#ffffff', stroke: color, strokeWidth: 1.6 })
                    : null)];
            });
            // Without a scale a line that starts far from zero reads as a line from zero.
            const hasValues = geometry.buckets.some(bucket => bucket.values.some(({ value }) => value !== null));
            const allZero = geometry.buckets.every(bucket => bucket.values.every(({ value }) => !value));
            const extremes = !hasValues ? [] : allZero ? [0] : [...new Set([geometry.min, geometry.max])];
            const zeroY = originY + geometry.yAt(0);
            return createElement('g', { key: chart.key, [REPORT_CHART_KEY_ATTRIBUTE]: chart.key },
                createElement('text', { x: plotX, y: chartIndex * bandHeight + nameY, fill: '#24222a', fontSize: 14, fontWeight: 600 }, chart.label),
                geometry.min <= 0 && geometry.max >= 0 ? createElement('line', { x1: plotX, x2: plotX + plotWidth, y1: zeroY, y2: zeroY, stroke: '#d7d2dc' }) : null,
                extremes.map(value => createElement('text', { key: value, x: plotX - 4, y: originY + geometry.yAt(value) + 3, textAnchor: 'end', fill: '#5f5d64', fontSize: 9 }, formatReportAxisValue(value))),
                marks);
        })));
}

const PUBLIC_PROFILE_REPORT_NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });

const REPORT_AXIS_NUMBER_FORMAT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });

/** The room beside the marks holds six characters; a longer number is shortened, and the exact one is in the list below. */
function formatReportAxisValue(value: number): string {
    const exact = formatReportValue(value);
    return exact.length <= 6 ? exact : REPORT_AXIS_NUMBER_FORMAT.format(value);
}

/** A report is read in any time zone, so its one capture time names the zone it is written in. */
const PUBLIC_PROFILE_REPORT_INSTANT_FORMAT = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

function formatReportInstant(instant: string): string {
    // Some runtimes put a narrow no-break space before AM and PM, which plain mail readers may not show.
    return PUBLIC_PROFILE_REPORT_INSTANT_FORMAT.format(new Date(instant)).replaceAll('\u202f', ' ');
}

function formatReportValue(value: string | number | boolean): string {
    return typeof value === 'number' ? PUBLIC_PROFILE_REPORT_NUMBER_FORMAT.format(value) : String(value);
}

/**
 * A paused or unavailable page's quiet horizon (lab `ppstate-X` `horizonScene`): a small planet just
 * rising for paused, its limb under the hairline for unavailable (the eclipse). Inline SVG at the edition's
 * raster width, cropped from the centre on a narrower window, so it needs no picture route.
 */
function renderQuietHorizon(geometry: HappierPublicProfileHeroGeometry, scheme: 'light' | 'dark', kind: 'paused' | 'unavailable') {
    const width = HAPPIER_PUBLIC_PROFILE_HERO_METRICS.rasterWidthPx[geometry.singleColumn ? 'phone' : 'wide'];
    const height = geometry.bandHeightPx;
    const R = 0.26 * Math.min(width, HAPPIER_PAGE_METRICS.columnMaxWidthPx.wide);
    const limb = kind === 'unavailable' ? height + 10 : 0.78 * height;
    const scene = createPlanetScene({ theme: scheme, R, cx: width / 2, cy: limb + R, view: { w: width, h: height }, rotate: -1.5,
        mirror: false, fullness: 0, halo: { top: 0.6, left: 0.5, right: 0.5, bottom: 1 }, tail: 0.3, style: 'rich',
        rise: kind === 'unavailable' ? 0.3 : 0.34, field: { around: 0, over: 0 } });
    return createElement('svg', { width: '100%', height, viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'xMidYMax slice',
        'aria-hidden': true, style: { display: 'block' } },
        [...scene.body, ...scene.haze].map((dot, index) => createElement('circle', { key: index, cx: dot.x.toFixed(1), cy: dot.y.toFixed(1),
            r: dot.r.toFixed(2), fill: `rgb(${dot.rgb.map(value => value | 0).join(',')})`, opacity: dot.opacity.toFixed(2) })));
}

/** Physical SVG binding of the same Brand scene and body-derived inputs as the app's canvas slot. */
function renderUsagePlanet(spec: UsagePlanetSpec, scheme: 'light' | 'dark') {
    const light = spec.light === undefined ? undefined : planetLightForProgress(spec.light);
    // A small phase mark uses the Brand mark lattice; a painted planet weights its own dots by the shared meridian rule.
    const dots = spec.mark
        ? createPlanetDots({ size: spec.size, theme: scheme, halo: spec.halo, ...(light ? { light } : {}) })
            .map(dot => ({ x: dot.x, y: dot.y, r: dot.radius, rgb: dot.rgb, opacity: dot.opacity }))
        : (() => {
            const scene = createPlanetScene({ theme: scheme, R: spec.radius, cx: spec.size / 2, cy: spec.size / 2,
                view: { w: spec.size, h: spec.size }, rotate: spec.rotate, mirror: false, fullness: spec.meridians ? 1 : spec.night ?? 0,
                halo: spec.meridians ? 0 : spec.halo, tail: spec.meridians ? 0 : spec.tail, rise: spec.rise, style: spec.style,
                field: { around: 0, over: 0 }, ...(light ? { light } : {}) });
            return spec.meridians ? scene.body.map(dot => ({ ...dot, opacity: dot.opacity * usagePlanetMeridianWeight(spec, dot.x) }))
                : [...scene.body, ...scene.haze];
        })();
    return createElement('svg', { width: spec.size, height: spec.size, viewBox: `0 0 ${spec.size} ${spec.size}`, 'aria-hidden': true },
        dots.map((dot, index) => createElement('circle', { key: index,
            cx: dot.x, cy: dot.y, r: dot.r, fill: spec.ink ?? `rgb(${dot.rgb.map(value => value | 0).join(',')})`, opacity: dot.opacity })));
}
