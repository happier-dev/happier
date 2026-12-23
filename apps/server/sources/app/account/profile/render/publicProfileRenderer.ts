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
import { buildHappierSeriesPath, createHappierSeriesCategoryPoint, resolveHappierSeriesGeometry, resolveHappierSeriesRampColor } from '@happier-dev/plugin-ui/presentation';
import { createPlanetDots, createPlanetScene, planetLightForProgress } from '@happier-dev/brand/planet';
import { registryKindWordEn } from '@happier-dev/protocol/registries/registryKindCopy';
import type { PublicProfileReadResultV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { isPluginDeclarativeDataNodeV1, readPluginDeclarativeDataFieldV1, readPluginDeclarativeDataRowsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import type { ReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { createPublicProfileTheme, PUBLIC_PROFILE_TYPOGRAPHY, PUBLIC_PROFILE_PALETTES } from './publicProfileEnvironment';
import { publicProfileBrand, publicProfilePageLabels, publicProfileWithdrawalLabels, PUBLIC_PROFILE_LOCALE } from './publicProfileLabels';
import { createPublicProfileAgentPresentation } from './publicProfileAgentPresentation';
import { publicProfileUsageLabels } from './publicProfileUsageLabels';
import type { PublicProfileHeroData } from './publicProfileHero';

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

/** A listing cover as a plain image: the page paints it before any script runs. */
function renderStoreCover(url: string) {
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
        ...(input.storePublished ? { storePublished: { ...PUBLIC_PROFILE_STORE_CARD_LABELS, renderCover: renderStoreCover, ...input.storePublished } } : {}),
        ...(hero ? { renderHero: (geometry: HappierPublicProfileHeroGeometry) => {
            const images = hero.editions[input.scheme][geometry.singleColumn ? 'phone' : 'wide'];
            return createElement('img', { src: images.one.src, srcSet: `${images.one.src} 1x, ${images.two.src} 2x`,
                alt: '', width: images.one.width, height: images.one.height,
                style: { display: 'block', width: '100%', height: geometry.bandHeightPx, objectFit: 'cover' } });
        } } : {}),
    }) : createElement(HappierPublicProfile, { result: input.result,
        labels: publicProfileWithdrawalLabels(input.result, input.service), brand: publicProfileBrand(input.service),
        singleColumn: input.singleColumn ?? false,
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
        ? createElement('p', { style: { margin: 0, color: '#8a2d25' } }, `Unavailable: ${widget.errorCode}`)
        : createElement('div', null,
            createElement('p', null, `Captured ${widget.preview.asOf}`),
            widget.preview.provenance.map((source, sourceIndex) =>
                createElement('p', { key: sourceIndex }, source.label)),
            renderReportNode(widget.preview.document.root, charts))));
    const content = createElement('main', { style: { maxWidth: 720, margin: '0 auto', padding: 24, color: '#1c1b1f', backgroundColor: '#ffffff', fontFamily: 'Inter, Arial, sans-serif' } },
        createElement('header', { style: { marginBottom: 20 } },
            createElement('h1', { style: { margin: 0, fontSize: 24 } }, title),
            createElement('p', { style: { margin: '6px 0 0', color: '#5f5d64', fontSize: 13 } }, `Captured ${input.snapshot.asOf}`)),
        charts.length ? createElement('img', { src: `cid:${input.chartCid}`, alt: 'Frozen report charts', style: { display: 'block', width: '100%', height: 'auto', marginBottom: 20 } }) : null,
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

type ReportChart = Readonly<{
    label: string;
    style: 'bar' | 'line' | 'area';
    series: readonly Readonly<{
        id: string;
        label: string;
        points: readonly ReturnType<typeof createHappierSeriesCategoryPoint>[];
    }>[];
}>;

function renderReportNode(node: unknown, charts: ReportChart[]): ReturnType<typeof createElement> | null {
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
                    group.points.push({ ...createHappierSeriesCategoryPoint(coordinate, value), ...(annotation ? { annotation } : {}) });
                    groups.set(id, group);
                }
                const series = [...groups.values()];
                charts.push({ label, style: record.style, series });
                return createElement('section', null, createElement('h3', null, label), series.map(entry =>
                    createElement('div', { key: entry.id },
                        namedSeries ? createElement('h4', null, entry.label) : null,
                        createElement('ul', null, entry.points.map((point, index) => {
                            const coordinate = String(point.x);
                            const annotation = point.annotation && !coordinate.endsWith(` ${point.annotation}`)
                                ? ` (${point.annotation})` : '';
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
    if (record.kind === 'text' && typeof record.text === 'string') return createElement('p', { style: { margin: '8px 0' } }, record.text);
    if (Array.isArray(record.children)) return createElement('div', null, record.children.map((child, index) => createElement('div', { key: index }, renderReportNode(child, charts))));
    return null;
}

function renderReportChartsSvg(charts: readonly ReportChart[]): string {
    const width = 640;
    const chartHeight = 220;
    const colors = ['#2855d9', '#8957d8', '#008b6e', '#bd571d'];
    return renderToStaticMarkup(createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width, height: charts.length * (chartHeight + 36), viewBox: `0 0 ${width} ${charts.length * (chartHeight + 36)}` },
        charts.map((chart, chartIndex) => {
            const geometry = resolveHappierSeriesGeometry(chart.series, { width: width - 48, height: chartHeight - 36, variant: chart.style, fitLine: true });
            const originY = chartIndex * (chartHeight + 36) + 28;
            const lines = chart.series.map((series, seriesIndex) => {
                const points = geometry.buckets.map((bucket, pointIndex) => {
                    const value = bucket.values[seriesIndex]!.value;
                    return value === null ? null : { x: 36 + geometry.xAt(pointIndex), y: originY + geometry.yAt(value) };
                });
                const color = colors[seriesIndex % colors.length]!;
                if (chart.style === 'bar') {
                    const barWidth = Math.max(2, (width - 48) / Math.max(1, geometry.buckets.length * chart.series.length) - 4);
                    const base = originY + geometry.yAt(0);
                    return points.map((point, pointIndex) => point
                        ? createElement('rect', { key: `${series.id}-${pointIndex}`, x: point.x - barWidth / 2 + seriesIndex * barWidth, y: Math.min(point.y, base), width: barWidth, height: Math.abs(base - point.y), fill: color })
                        : null);
                }
                const runs: Array<Array<{ x: number; y: number }>> = [];
                let run: Array<{ x: number; y: number }> = [];
                for (const point of points) {
                    if (point) {
                        if (!run.length) runs.push(run);
                        run.push(point);
                    } else {
                        run = [];
                    }
                }
                const strokes = runs.map((samples, index) => samples.length === 1
                    ? createElement('circle', { key: `${series.id}-${index}`, cx: samples[0]!.x, cy: samples[0]!.y, r: 2, fill: color })
                    : createElement('path', { key: `${series.id}-${index}`, d: buildHappierSeriesPath(samples), fill: 'none', stroke: color, strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round' }));
                const partialIds = new Set(series.points.filter(point => point.annotation).map(point => point.id));
                const marks = points.flatMap((point, index) => {
                    const { id } = geometry.buckets[index]!;
                    if (!point || !partialIds.has(id)) return [];
                    return [createElement('circle', { key: `${series.id}-partial-${id}`, cx: point.x, cy: point.y,
                        r: 3.5, fill: '#ffffff', stroke: color, strokeWidth: 1.6 })];
                });
                return [...strokes, ...marks];
            });
            return createElement('g', { key: chartIndex },
                createElement('text', { x: 36, y: originY - 10, fill: '#24222a', fontSize: 14, fontWeight: 600 }, chart.label),
                createElement('line', { x1: 36, x2: width - 12, y1: originY + geometry.yAt(0), y2: originY + geometry.yAt(0), stroke: '#d7d2dc' }),
                lines);
        })));
}

const PUBLIC_PROFILE_REPORT_NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });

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
