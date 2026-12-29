import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { formatHappierDataBytes, StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import { MachineResourceSummaryV1Schema, projectMachineResourceSummaryV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { MachineVitalsSnapshotV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';

import { renderScreen } from '@/dev/testkit';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';

import { MachineSizeColumns, MachineSummaryStrip } from './MachineSummaryStrip';
import { MACHINE_SUMMARY_METRICS } from './machineSummaryStripModel';
import { MACHINE_SUMMARY_PREVIEW } from './machineSummaryPreview';

describe('MachineSummaryStrip', () => {
    it.each([
        { language: 'en', labels: ['Memory', 'Disk'] },
        { language: 'de', labels: ['RAM', 'Speicherplatz'] },
    ])('allows the sidebar meter captions to wrap in $language', async ({ language, labels }) => {
        const previous = getPreferredLanguage();
        await preloadTranslationsForSettings(language);
        setPreferredLanguageFromSettings(language);
        try {
            const screen = await renderScreen(<MachineSummaryStrip availability={MACHINE_SUMMARY_PREVIEW.calm}
                style="bars" metrics={['memory', 'disk']} layout="labelled-columns" />);
            for (const label of labels) {
                const captions = screen.findAll(node => typeof node.type === 'string' && node.props.children === label);
                expect(captions.length).toBeGreaterThan(0);
                expect(captions.map(node => node.props.numberOfLines)).not.toContain(1);
            }
            await screen.unmount();
        } finally {
            setPreferredLanguageFromSettings(previous);
        }
    });

    it.each([
        { layout: 'under', source: 'kernel_level', key: 'kernel' },
        { layout: 'inline', source: 'psi', key: 'estimated' },
        { layout: 'cells', source: 'events', key: 'estimated' },
        { layout: 'fact', source: 'none', key: 'none' },
        { layout: 'tiles', source: 'kernel_level', key: 'kernel' },
    ] as const)('carries producer pressure provenance into $layout hover and accessible text', async ({ layout, source, key }) => {
        const snapshot = MachineVitalsSnapshotV1Schema.parse({
            state: 'reporting', sample: { v: 1, sampledAt: 60_000, intervalMs: 15_000,
                cpu: { reported: false, reason: 'unavailable' },
                memory: { reported: true, totalBytes: 8 * 1024 ** 3, availableBytes: 6 * 1024 ** 3, usedBytes: 2 * 1024 ** 3,
                    pressure: { level: source === 'none' ? 'not_reported' : 'calm', source } },
                disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        });
        const summary = MachineResourceSummaryV1Schema.parse(projectMachineResourceSummaryV1(snapshot));
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={{ kind: 'reporting', summary, freshness: 'live' }}
            style="bars" metrics={['memory']} layout={layout} />);
        const provenance = t(`machineVitals.memory.source.${key}`);
        expect(screen.findByTestId('strip')?.props.accessibilityLabel).toContain(provenance);
        expect(screen.findAll(node => node.type === Tooltip).some(node => String(node.props.label).includes(provenance))).toBe(true);
    });
    it.each([
        { level: 'calm', tone: 'calm', said: () => t('machineSummary.memoryFreeFact', { free: formatHappierDataBytes(6 * 1024 ** 3, { kind: 'memory' }) }) },
        { level: 'elevated', tone: 'warn', said: () => t('machineAttention.words.memoryElevated') },
        { level: 'critical', tone: 'crit', said: () => t('machineAttention.words.memoryCritical') },
    ] as const)('says a $level machine\'s memory as a fact, never a bare pressure word (picker fact)', async ({ level, tone, said }) => {
        const snapshot = MachineVitalsSnapshotV1Schema.parse({
            state: 'reporting', sample: { v: 1, sampledAt: 60_000, intervalMs: 15_000,
                cpu: { reported: false, reason: 'unavailable' },
                memory: { reported: true, totalBytes: 8 * 1024 ** 3, availableBytes: 6 * 1024 ** 3, usedBytes: 2 * 1024 ** 3,
                    pressure: { level, source: 'kernel_level' } },
                disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        });
        const projected = MachineResourceSummaryV1Schema.parse(projectMachineResourceSummaryV1(snapshot));
        // Tone is the daemon attention owner's verdict; the fact only words it.
        const summary = { ...projected, memory: { ...projected.memory, tone } };
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={{ kind: 'reporting', summary, freshness: 'live' }}
            style="numbers" metrics={['memory']} layout="fact" />);
        const text = screen.getTextContent();
        expect(text).toBe(said());
        expect(text).not.toContain(t('machineVitals.memory.levels.critical'));
    });
    it('keeps an instrument\'s tree in place when a sample drops or regains its exact reading', async () => {
        const calm = MACHINE_SUMMARY_PREVIEW.calm;
        if (calm.kind !== 'reporting' || !calm.summary) throw new Error('preview must report');
        const draw = (cpu: Partial<typeof calm.summary.cpu>) => (
            <MachineSummaryStrip testID="strip" availability={{ ...calm, summary: { ...calm.summary!, cpu: { ...calm.summary!.cpu, ...cpu } } }}
                style="sparklines" metrics={['cpu']} layout="under" />
        );
        const screen = await renderScreen(draw({}));
        const tooltip = screen.findAllByType(Tooltip)[0];
        const chart = screen.findAllByType(StackedSeriesChart)[0];
        expect(tooltip).toBeDefined();
        expect(chart).toBeDefined();
        // A sample without a reading must not swap the tooltip host out from around the line (it would remount the chart).
        for (const busyPct of [null, calm.summary.cpu.busyPct]) {
            await screen.update(draw({ busyPct }));
            expect(screen.findAllByType(Tooltip)[0] === tooltip).toBe(true);
            expect(screen.findAllByType(StackedSeriesChart)[0] === chart).toBe(true);
        }
    });
    it('says what a filling tile\'s figure is without repeating the frame\'s metric name (lab `rw` M, Small)', async () => {
        const draw = (metric: 'cpu' | 'memory') => (
            <MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm} style="sparklines" metrics={[metric]} layout="tiles" fill />
        );
        const screen = await renderScreen(draw('memory'));
        expect(screen.getTextContent()).toContain(t('machineSummary.caption.memory'));
        await screen.update(draw('cpu'));
        // The frame already says "CPU": the line says only the window the chart covers.
        expect(screen.getTextContent()).toContain(t('machineSummary.caption.window'));
        expect(screen.getTextContent()).not.toContain(t('machineSummary.caption.cpu'));
    });

    it('names a filling CPU tile\'s load and cores from the summary, and falls back to the window when the machine reports neither (lab `rw` M, Small)', async () => {
        const calm = MACHINE_SUMMARY_PREVIEW.calm;
        if (calm.kind !== 'reporting' || !calm.summary) throw new Error('preview must report');
        const withCpu = (cpu: Partial<typeof calm.summary.cpu>) => ({ ...calm, summary: { ...calm.summary!, cpu: { ...calm.summary!.cpu, ...cpu } } });
        const draw = (availability: typeof calm) => (
            <MachineSummaryStrip testID="strip" availability={availability} style="sparklines" metrics={['cpu']} layout="tiles" fill />
        );
        const screen = await renderScreen(draw(withCpu({ load1: 2.31, logicalCores: 18 })));
        expect(screen.getTextContent()).toContain(t('machineVitals.cpu.loadAndCores', { load: '2.31', count: 18 }));
        expect(screen.getTextContent()).not.toContain(t('machineSummary.caption.window'));
        // Load 0 is a reading, not an absence; capacity a container limits is "available", fractional as the host holds it.
        await screen.update(draw(withCpu({ load1: 0, logicalCores: 8, effectiveCores: 1.5 })));
        expect(screen.getTextContent()).toContain(t('machineVitals.cpu.loadAndCoresLimited', { load: '0.00', count: 1.5 }));
        // One observed fact says only that fact (Windows reports cores without a load average).
        await screen.update(draw(withCpu({ logicalCores: 16 })));
        expect(screen.getTextContent()).toContain(t('machineVitals.cpu.cores', { count: 16 }));
        expect(screen.getTextContent()).not.toContain(t('machineSummary.caption.window'));
        await screen.update(draw(withCpu({ load1: 0.5 })));
        expect(screen.getTextContent()).toContain(t('machineVitals.cpu.load', { load: '0.50' }));
        // An older daemon sends neither: the line keeps the window it had.
        await screen.update(draw(withCpu({})));
        expect(screen.getTextContent()).toContain(t('machineSummary.caption.window'));
    });

    it('draws nothing with no metric shown: rows show the machine name only (R42.6)', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm} style="sparklines" metrics={[]} layout="under" />);
        // The component itself carries the id; no host view is drawn for it.
        expect(screen.findAll(node => typeof node.type === 'string' && node.props?.testID === 'strip')).toHaveLength(0);
    });

    it('names every shown metric exactly for screen readers, in use for CPU and free for memory and disk', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm} style="bars" metrics={['cpu', 'memory', 'disk']} layout="under" />);
        const label = String(screen.findByTestId('strip')?.props.accessibilityLabel);
        expect(label).toContain('4%');
        expect(label).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        expect(label).toContain('310\u00A0GB');
    });

    it('draws every chosen instrument on the name\'s line in a list row (lab `rm` R): three small lines, no figures', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm} style="sparklines" metrics={['cpu', 'memory', 'disk']} layout="inline" />);
        const label = String(screen.findByTestId('strip')?.props.accessibilityLabel);
        expect(label).toContain('4%');
        expect(label).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        expect(label).toContain('310\u00A0GB');
        expect(screen.getTextContent()).not.toMatch(/G(?:i)?B/u);
    });

    it('leaves a list row\'s name its width when numbers are the style: one figure stands, the metric in trouble first', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm} style="numbers" metrics={['cpu', 'memory', 'disk']} layout="inline" />);
        expect(screen.getTextContent()).toContain('4%');
        expect(screen.getTextContent()).not.toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        expect(screen.getTextContent()).not.toContain('310\u00A0GB');
    });

    it('steps the `under` row down to the metrics that fit its measured width, calm ones first, and back up when it widens', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm}
            style="bars" metrics={MACHINE_SUMMARY_METRICS} layout="under" />);
        const measure = (width: number) => act(() => screen.findByTestId('strip')!.props.onLayout({ nativeEvent: { layout: { width, height: 16, x: 0, y: 0 } } }));
        const named = () => screen.findAll(node => node.type === Tooltip).length;
        // Before the first measurement every chosen metric shows (nothing is dropped on a guess).
        expect(named()).toBe(MACHINE_SUMMARY_METRICS.length);
        measure(0);
        expect(named()).toBe(MACHINE_SUMMARY_METRICS.length);
        measure(250);
        expect(named()).toBeLessThan(MACHINE_SUMMARY_METRICS.length);
        expect(named()).toBeGreaterThanOrEqual(1);
        const retainedMetrics = named();
        measure(0);
        expect(named()).toBe(retainedMetrics);
        measure(40);
        expect(named()).toBe(1);
        measure(520);
        expect(named()).toBe(MACHINE_SUMMARY_METRICS.length);
    });

    it.each(['under', 'inline', 'cells', 'tiles'] as const)('draws no placeholder in %s layout while no value is held: the row keeps its room, empty, never a dash or zero', async layout => {
        for (const availability of [{ kind: 'reporting', summary: null, freshness: 'live' }, { kind: 'never_sampled' }] as const) {
            const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={availability}
                style="numbers" metrics={['cpu', 'memory', 'disk']} layout={layout} />);
            // The strip stays mounted so its row keeps its height and its live demand can measure it.
            expect(screen.findByTestId('strip')).not.toBeNull();
            expect(screen.getTextContent()).not.toMatch(/[–—]/u);
            expect(screen.getTextContent()).not.toContain('0%');
            expect(screen.findAll(node => node.type === Tooltip)).toHaveLength(0);
        }
    });

    it('omits a fact the machine did not report and shows the ones it did (no dash for unknown CPU or disk)', async () => {
        const calm = MACHINE_SUMMARY_PREVIEW.calm;
        if (calm.kind !== 'reporting' || !calm.summary) throw new Error('preview must report');
        const summary = { ...calm.summary,
            cpu: { ...calm.summary.cpu, busyPct: null, series: [] },
            disk: { ...calm.summary.disk, availableBytes: null, totalBytes: null } };
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={{ ...calm, summary }}
            style="numbers" metrics={['cpu', 'memory', 'disk']} layout="under" />);
        expect(screen.getTextContent()).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        expect(screen.getTextContent()).not.toMatch(/[–—]/u);
        expect(screen.findAll(node => node.type === Tooltip)).toHaveLength(1);
        const label = String(screen.findByTestId('strip')?.props.accessibilityLabel);
        expect(label).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        expect(label).not.toContain(t('machineSummary.metrics.cpu'));
        expect(label).not.toContain(t('machineSummary.metrics.disk'));
    });

    it('labels ring-tile memory and disk amounts with their free-space units', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm}
            style="rings" metrics={['memory', 'disk']} layout="tiles" />);
        expect(screen.getTextContent()).toContain('GB free');
        expect(screen.findByTestId('strip')?.props.accessibilityLabel).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        expect(screen.findByTestId('strip')?.props.accessibilityLabel).toContain('310\u00A0GB');
    });

    it('draws no line before a sample exists: an unsampled metric is never a flat zero', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={{ kind: 'reporting', summary: null, freshness: 'live' }}
            style="sparklines" metrics={['cpu', 'memory']} layout="under" />);
        expect(screen.findByTestId('strip')).not.toBeNull();
        expect(screen.findAll(node => node.type === StackedSeriesChart)).toHaveLength(0);
    });

    it('keeps summary sparklines passive while announcing their measured values', async () => {
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm}
            style="sparklines" metrics={['cpu', 'memory']} layout="under" />);
        expect(screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === 'button')).toHaveLength(0);
        // A sparkline is a picture: the chart draws ink only, with no hit layer mounted per sample.
        const charts = screen.findAll(node => node.type === StackedSeriesChart);
        expect(charts.length).toBeGreaterThan(0);
        expect(charts.every(chart => chart.props.decorative === true)).toBe(true);
        expect(screen.findByTestId('strip')?.props.accessibilityLabel).toContain('4%');
        expect(screen.findByTestId('strip')?.props.accessibilityLabel).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
    });

    it.each(['under', 'fact'] as const)('retains held values through stale or failed reads and recovery in %s layout', async layout => {
        const calm = MACHINE_SUMMARY_PREVIEW.calm;
        if (calm.kind !== 'reporting') throw new Error('preview must report');
        const draw = (availability: typeof calm) => <MachineSummaryStrip testID="strip" availability={availability}
            style="numbers" metrics={['memory']} layout={layout} />;
        const screen = await renderScreen(draw(calm));
        const heldText = screen.getTextContent();
        expect(heldText).toContain(formatHappierDataBytes(19 * 1024 ** 3, { kind: 'memory' }));
        await screen.update(draw({ ...calm, freshness: 'held' }));
        expect(screen.getTextContent()).toBe(heldText);
        await screen.update(draw({ ...calm, freshness: 'stale' }));
        expect(screen.getTextContent()).toBe(heldText);
        await screen.update(draw({ ...calm, freshness: 'held', readStatus: 'error' }));
        expect(screen.getTextContent()).toBe(heldText);
        await screen.update(draw(calm));
        expect(screen.getTextContent()).toBe(heldText);
    });
    it('names only what a preset\'s provider declares, while a sleeping machine still says it is unknown', async () => {
        const size = { cpuCores: 4, memoryBytes: null, diskBytes: null };
        const metrics = ['cpu', 'memory', 'disk'] as const;
        const preset = await renderScreen(<MachineSizeColumns testID="size" size={size} metrics={metrics} omitUnknown />);
        expect(preset.getTextContent()).toBe(t('machineSummary.sizeCpu', { count: 4 }));
        expect(preset.findByTestId('size')?.props.accessibilityLabel).not.toContain(t('machineSummary.sizeUnknown'));
        const machine = await renderScreen(<MachineSizeColumns testID="size" size={size} metrics={metrics} />);
        expect(machine.findByTestId('size')?.props.accessibilityLabel).toContain(t('machineSummary.sizeUnknown'));
    });
    it('says swap with its unit once under the memory reading while memory is under pressure (lab a1 "swap 2.6 of 4 GB")', async () => {
        const attention = { level: 'needs_you', reasons: [{ key: 'memory', level: 'needs_you', since: 1, metric: 'memory', kind: 'memory_pressure',
            pressure: 'critical', swapping: true, swapUsedBytes: 2.6 * 1024 ** 3, swapTotalBytes: 4 * 1024 ** 3 }] } as never;
        const screen = await renderScreen(<MachineSummaryStrip testID="strip" availability={MACHINE_SUMMARY_PREVIEW.calm} style="bars"
            metrics={['memory']} layout="readings" readingFacts={{ attention }} />);
        expect(screen.getTextContent()).toContain(t('machineSummary.swapOf', { used: '2.6', total: formatHappierDataBytes(4 * 1024 ** 3, { kind: 'memory' }) }));
    });
});
