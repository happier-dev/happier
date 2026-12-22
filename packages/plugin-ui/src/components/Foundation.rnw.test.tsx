import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import {
  Badge,
  Banner,
  Divider,
  Heading,
  Label,
  Link,
  Metadata,
  Progress,
} from './index.js';
import { PluginUiProvider, PluginUiProviderInternal } from './PluginUiProvider.js';
import type { PluginUiPresentationHost } from '../presentationHost/context.js';
import { resolveHappierTypeScale } from '../presentation/text/typeScale.js';
import {
  HappierProgress,
  HappierLink,
  isHappierBannerUrgent,
  resolveHappierProgressPercentage,
} from '../presentation/content/Foundation.js';

function mountFoundation(children: React.ReactNode, hostApi = createHostApiStub()) {
  const context = createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={hostApi} context={context}>
      {children}
    </PluginUiProvider>,
  );
}

describe('foundation presentation families', () => {
  it('uses projected status text ink for both badge variants while the icon and ring keep marker ink', () => {
    const base = createSurfaceContext();
    const context = { ...base, theme: { ...base.theme, statusText: {
      // Deliberately low contrast: an explicit appearance value must not be corrected by Badge.
      success: '#ffffff', warning: '#9a5c00', attention: '#945200', danger: '#c62828', info: '#4e5ba5', neutral: '#6c6c70',
    } } };
    // The native icon renderer is the platform boundary; Badge/tone/theme logic remains real.
    const host: PluginUiPresentationHost = {
      renderIcon: ({ color, testID }) => <span data-testid={testID} style={{ color }} />,
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: () => null,
    };
    const mount = mountThroughReactNativeWeb(
      <PluginUiProviderInternal hostApi={createHostApiStub(context)} context={context} presentationHost={host}>
        <Badge value="Live" tone="success" variant="tinted" icon="check" testID="tinted" />
        <Badge value="Live" tone="success" testID="outlined" />
      </PluginUiProviderInternal>,
    );
    try {
      const text = (id: string) => mount.container.querySelector<HTMLElement>(`[data-testid="${id}"] [dir="auto"]`)!;
      expect(getComputedStyle(text('tinted')).color).toBe('rgb(255, 255, 255)');
      expect(getComputedStyle(text('outlined')).color).toBe('rgb(255, 255, 255)');
      const outlined = mount.container.querySelector<HTMLElement>('[data-testid="outlined"]')!;
      expect(getComputedStyle(outlined).borderTopColor).toBe(getComputedStyle(withColor(context.theme.colors.success)).backgroundColor);
      const icon = mount.container.querySelector<HTMLElement>('[data-testid="tinted:icon"]')!;
      expect(getComputedStyle(icon).color).toBe(getComputedStyle(withColor(context.theme.colors.success)).backgroundColor);
    } finally { mount.unmount(); }
  });
  it('keeps a capacity meter silent while a named progress bar reports its value', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<>
      <HappierProgress value={0.42} label="Capacity" semantics="none" testID="capacity" theme={context.theme} />
      <HappierProgress value={0.42} label="Installing" testID="progress" theme={context.theme} />
    </>);
    expect(mount.container.querySelector('[data-testid="capacity"]')?.getAttribute('role')).toBeNull();
    expect(mount.container.querySelector('[data-testid="progress"]')?.getAttribute('aria-valuenow')).toBe('42');
    mount.unmount();
  });
  it('keeps shared progress non-interactive through the RNW style contract', () => {
    const context = createSurfaceContext();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mount = mountThroughReactNativeWeb(
      <HappierProgress
        label="Installing"
        pointerEvents="none"
        testID="shared-progress"
        theme={context.theme}
      />,
    );

    try {
      const progress = mount.container.querySelector<HTMLElement>('[data-testid="shared-progress"]');
      expect(progress).not.toBeNull();
      expect(getComputedStyle(progress!).pointerEvents).toBe('none');
      expect(warning.mock.calls.filter(([message]) => (
        String(message).includes('props.pointerEvents is deprecated. Use style.pointerEvents')
      ))).toEqual([]);
    } finally {
      mount.unmount();
      warning.mockRestore();
    }
  });

  it('keeps core and plugin progress/tone normalization on one owner', () => {
    expect(resolveHappierProgressPercentage(undefined, { indeterminate: 0.15, minimumVisible: 0.04 })).toBe(15);
    expect(resolveHappierProgressPercentage(0, { indeterminate: 0.15, minimumVisible: 0.04 })).toBe(4);
    expect(resolveHappierProgressPercentage(0.4, { indeterminate: 0.15, minimumVisible: 0.04 })).toBe(40);
    expect(resolveHappierProgressPercentage(1.2, { indeterminate: 0.15, minimumVisible: 0.04 })).toBe(100);
    expect(resolveHappierProgressPercentage(Number.NaN, { indeterminate: 0.15, minimumVisible: 0.04 })).toBe(15);
    expect(isHappierBannerUrgent('warning')).toBe(true);
    // "Needs you" speaks like a warning: announced, with the warning mark.
    expect(isHappierBannerUrgent('attention')).toBe(true);
    expect(isHappierBannerUrgent('neutral')).toBe(false);
  });

  it('renders heading, label, divider, badge, and metadata with bounded semantics', () => {
    const mount = mountFoundation(
      <>
        <Heading value="Diagnostics" level={2} testID="heading" />
        <Label value="Generation" testID="label" />
        <Divider accessibilityLabel="Runtime" />
        <Badge value="Current" tone="success" testID="current-badge" />
        <Metadata
          title="Details"
          entries={[
            { label: 'Plugin', value: 'Inspector' },
            { label: 'Generation', value: '17', tone: 'secondary' },
          ]}
        />
      </>,
    );

    expect(mount.container.querySelector('[data-testid="heading"]')?.getAttribute('aria-level')).toBe('2');
    expect(mount.container.querySelector('[data-testid="label"]')?.getAttribute('role')).not.toBe('heading');
    expect(mount.container.querySelector('[role="separator"]')?.getAttribute('aria-label')).toBe('Runtime');
    expect(mount.container.querySelector('[data-testid="current-badge"]')?.getAttribute('role')).not.toBe('status');
    expect(mount.container.textContent).toContain('Plugin');
    expect(mount.container.textContent).toContain('Inspector');
    expect(mount.container.innerHTML).not.toContain('happier-plugin-');

    mount.unmount();
  });

  it('leads a badge with its icon, drawn before the words and hidden from assistive technology', () => {
    const mount = mountFoundation(
      <Badge value="Review requested" tone="warning" variant="tinted" icon="review" testID="reason" />,
    );
    const badge = mount.container.querySelector<HTMLElement>('[data-testid="reason"]')!;
    const icon = badge.querySelector<HTMLElement>('[data-testid="reason:icon"]');
    expect(icon).not.toBeNull();
    expect(icon!.getAttribute('aria-hidden')).toBe('true');
    expect(badge.textContent).toBe('Review requested');
    // The icon precedes the words in reading order.
    const words = [...badge.querySelectorAll('[dir="auto"]')].find((node) => node.textContent === 'Review requested')!;
    expect(icon!.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    mount.unmount();
  });

  it('steps heading levels down the ramp and renders the same-realm host type roles', () => {
    const typography = {
      title: { fontSize: 22, lineHeight: 28, fontWeight: '700', fontFamily: 'HostDisplay', letterSpacing: -0.4 },
      heading: { fontSize: 17, lineHeight: 22, fontWeight: '600', fontFamily: 'HostText' },
      label: { fontSize: 15, lineHeight: 20, fontWeight: '600', fontFamily: 'HostText' },
      body: { fontSize: 13, lineHeight: 17, fontWeight: '400', fontFamily: 'HostText' },
      meta: { fontSize: 12, lineHeight: 16, fontWeight: '400', fontFamily: 'HostText', fontVariant: ['tabular-nums'] as const },
    } as const;
    const host = {
      typography,
      renderMarkdown: () => null,
      renderPopover: () => null,
    } as unknown as PluginUiPresentationHost;
    const context = createSurfaceContext();
    // The rendered element's own style: jsdom resolves heading elements
    // (`<h1>`, `<h2>`) against its user-agent sheet rather than RNW's inline
    // declaration, so computed font metrics are not the rendered ones there.
    const read = (container: HTMLElement, testID: string) => (
      container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!.style
    );

    const hosted = mountThroughReactNativeWeb(
      <PluginUiProviderInternal hostApi={createHostApiStub(context)} context={context} presentationHost={host}>
        <Heading value="Page" level={1} testID="h1" />
        <Heading value="Pane" level={2} testID="h2" />
        <Heading value="Group" level={3} testID="h3" />
        <Label value="Field" testID="label" />
      </PluginUiProviderInternal>,
    );
    expect(read(hosted.container, 'h1').fontSize).toBe('22px');
    expect(read(hosted.container, 'h1').fontFamily).toBe('HostDisplay');
    expect(read(hosted.container, 'h1').letterSpacing).toBe('-0.4px');
    expect(read(hosted.container, 'h2').fontSize).toBe('17px');
    expect(read(hosted.container, 'h3').fontSize).toBe('15px');
    expect(read(hosted.container, 'label').fontFamily).toBe('HostText');
    hosted.unmount();

    // Without same-realm font facts the shared type scale owns metrics.
    const snapshot = mountFoundation(
      <>
        <Heading value="Pane" level={2} testID="h2" />
        <Heading value="Group" level={3} testID="h3" />
      </>,
    );
    expect(read(snapshot.container, 'h2').fontSize).toBe(`${resolveHappierTypeScale('heading', 'web').fontSize}px`);
    expect(read(snapshot.container, 'h3').fontSize).toBe(`${resolveHappierTypeScale('label', 'web').fontSize}px`);
    snapshot.unmount();
  });

  it('resolves every author-owned foundation chrome label through the plugin catalog', () => {
    const context = createSurfaceContext({
      translations: {
        'acme.runtime': 'Exécution',
        'acme.details': 'Détails',
        'acme.plugin': 'Extension',
        'acme.installing': 'Installation',
        'acme.warning': 'Attention',
        'acme.warning.detail': 'Vérifiez la configuration.',
      },
    });
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Divider accessibilityLabel="Runtime" accessibilityLabelKey="acme.runtime" />
        <Metadata
          title="Details"
          titleKey="acme.details"
          entries={[{ label: 'Plugin', labelKey: 'acme.plugin', value: 'Inspector' }]}
        />
        <Progress value={0.5} label="Installing" labelKey="acme.installing" />
        <Banner
          title="Warning"
          titleKey="acme.warning"
          description="Check the configuration."
          descriptionKey="acme.warning.detail"
        />
      </PluginUiProvider>,
    );

    expect(mount.container.textContent).toContain('Détails');
    expect(mount.container.textContent).toContain('Extension');
    expect(mount.container.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('Installation');
    expect(mount.container.textContent).toContain('Attention');
    expect(mount.container.textContent).toContain('Vérifiez la configuration.');
    expect(mount.container.querySelector('[role="separator"]')?.getAttribute('aria-label')).toBe('Exécution');
    mount.unmount();
  });

  it('routes external links through the bound host instead of navigating directly', async () => {
    const openExternalLink = vi.fn(async () => undefined);
    const hostApi = createHostApiStub(createSurfaceContext(), { openExternalLink });
    const mount = mountFoundation(
      <Link title="Documentation" url="https://docs.happier.dev/plugins" />,
      hostApi,
    );

    const link = mount.container.querySelector<HTMLElement>('[role="link"]');
    expect(link?.textContent).toBe('Documentation');
    await act(async () => { link?.click(); });
    expect(openExternalLink).toHaveBeenCalledWith('https://docs.happier.dev/plugins');

    mount.unmount();
  });

  it('preserves dense web link layout instead of fabricating an Android touch floor', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <HappierLink label="Documentation" onPress={() => {}} theme={context.theme} />
      </PluginUiProvider>,
    );

    const link = mount.container.querySelector<HTMLElement>('[role="link"]');
    expect(link).not.toBeNull();
    const style = getComputedStyle(link!);
    // The link keeps its line: no fabricated touch floor above the text's own line height.
    expect(Number.parseFloat(style.minHeight)).toBeLessThan(44);
    expect(style.minWidth).toBe('0px');

    mount.unmount();
  });

  it('renders an explicitly themed shared link without an environment provider', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <HappierLink label="Documentation" onPress={() => {}} theme={context.theme} />,
    );

    const link = mount.container.querySelector<HTMLElement>('[role="link"]');
    const text = [...(link?.querySelectorAll<HTMLElement>('*') ?? [])].find((node) => node.childElementCount === 0) ?? null;
    const expectedText = document.createElement('span');
    expectedText.style.color = context.theme.colors.accent;
    mount.container.append(expectedText);
    expect(link?.textContent).toBe('Documentation');
    expect(getComputedStyle(text!).color).toBe(getComputedStyle(expectedText).color);
    expectedText.remove();

    mount.unmount();
  });

  it('exposes determinate progress and semantic banner state without motion-only meaning', () => {
    const mount = mountFoundation(
      <>
        <Progress value={0.6} label="Installing" />
        <Banner tone="warning" title="Provider unavailable" description="Reconnect the owner machine." />
      </>,
    );

    const progress = mount.container.querySelector('[role="progressbar"]');
    expect(progress?.getAttribute('aria-valuemin')).toBe('0');
    expect(progress?.getAttribute('aria-valuemax')).toBe('100');
    expect(progress?.getAttribute('aria-valuenow')).toBe('60');
    expect(mount.container.querySelector('[role="alert"]')?.textContent).toContain('Provider unavailable');

    mount.unmount();
  });

  it('draws plain metadata with each label above its value and no dividers', () => {
    const mount = mountFoundation(
      <Metadata
        testID="facts"
        entries={[
          { label: 'Location', value: 'Falkenstein' },
          { label: 'Image', value: 'Ubuntu 24.04', accessibilityLabel: 'Image: Ubuntu 24.04' },
        ]}
      />,
    );
    onTestFinished(() => mount.unmount());

    const facts = mount.container.querySelector<HTMLElement>('[data-testid="facts"]')!;
    const rows = [...facts.children] as HTMLElement[];
    expect(rows.map((row) => row.textContent)).toEqual(['LocationFalkenstein', 'ImageUbuntu 24.04']);
    expect(rows[1]!.getAttribute('aria-label')).toBe('Image: Ubuntu 24.04');
    for (const row of rows) {
      const style = getComputedStyle(row);
      expect(style.flexDirection).toBe('column');
      expect(Number.parseFloat(style.borderTopWidth) || 0).toBe(0);
    }
    // The value carries the weight; the label is the quiet half.
    const [label, value] = [rows[0]!.firstElementChild as HTMLElement, rows[0]!.lastElementChild!.lastElementChild as HTMLElement];
    const weight = (node: HTMLElement) => Number(node.style.fontWeight) || 400;
    expect(weight(value)).toBeGreaterThan(weight(label));
  });

  it('keeps a banner action under the text when the author asks for it, and beside the text otherwise', () => {
    const mount = mountFoundation(
      <>
        <Banner testID="beside" title="Provider unavailable" action={<button data-testid="beside-action">Retry</button>} />
        <Banner testID="below" actionPlacement="below" title="Provider unavailable" action={<button data-testid="below-action">Retry</button>} />
      </>,
    );

    const textColumn = (id: string) => [...mount.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"] *`)]
      .find((node) => node.textContent === 'Provider unavailable' && node.children.length === 0)!.parentElement!;
    // Below, the action is inside the column that holds the words; beside, it is the column's sibling.
    expect(textColumn('below').contains(mount.container.querySelector('[data-testid="below-action"]'))).toBe(true);
    expect(textColumn('beside').contains(mount.container.querySelector('[data-testid="beside-action"]'))).toBe(false);

    mount.unmount();
  });

  it('draws a strip banner as one band sentence whose title leads only when a description finishes it', () => {
    const mount = mountFoundation(
      <>
        <Banner presentation="strip" testID="failed" tone="danger" title="Writing stopped at stop 3" description="Anthropic is overloaded." />
        <Banner presentation="strip" testID="cancelled" tone="neutral" title="Writing was cancelled." />
      </>,
    );

    const failed = mount.container.querySelector<HTMLElement>('[data-testid="failed"]')!;
    // A failure is announced; the band spans its pane instead of being a rounded card.
    expect(failed.getAttribute('role')).toBe('alert');
    expect(['', '0px']).toContain(getComputedStyle(failed).borderTopLeftRadius);
    // One sentence: the title is a lead run inside it, set apart by weight, and the description follows on its line.
    const lead = [...failed.querySelectorAll<HTMLElement>('*')].find((node) => node.textContent === 'Writing stopped at stop 3' && node.children.length === 0)!;
    expect(lead.parentElement?.textContent).toBe('Writing stopped at stop 3 Anthropic is overloaded.');
    const weight = (node: HTMLElement) => { const value = getComputedStyle(node).fontWeight; return value === 'bold' ? 700 : Number(value) || 400; };
    expect(weight(lead)).toBeGreaterThan(weight(lead.parentElement!));

    const cancelled = mount.container.querySelector<HTMLElement>('[data-testid="cancelled"]')!;
    expect(cancelled.getAttribute('role')).toBe('status');
    // Alone, the title is the one quiet sentence: nothing inside it is set apart as a lead.
    const words = [...cancelled.querySelectorAll<HTMLElement>('*')].filter((node) => node.textContent === 'Writing was cancelled.' && node.children.length === 0);
    expect(words).toHaveLength(1);
    expect(Number(getComputedStyle(words[0]!).fontWeight) || 400).toBeLessThan(600);

    mount.unmount();
  });

  it('draws stacked shares as one named image, each share at its width in its tone', () => {
    const context = createSurfaceContext();
    const mount = mountFoundation(
      <Progress label="src/a.ts: 96 added, 71 removed" testID="lines"
        segments={[{ value: 0.6, tone: 'success' }, { value: 0.3, tone: 'danger' }]} />,
    );

    const bar = mount.container.querySelector<HTMLElement>('[data-testid="lines"]');
    // A stack of shares reports no progress: it is one picture, named by its label.
    expect(bar?.getAttribute('role')).toBe('img');
    expect(bar?.getAttribute('aria-label')).toBe('src/a.ts: 96 added, 71 removed');
    expect(bar?.getAttribute('aria-valuenow')).toBeNull();
    const fills = [0, 1].map((index) => mount.container.querySelector<HTMLElement>(`[data-testid="lines-segment-${index}"]`));
    expect(fills.map((fill) => fill?.parentElement?.style.width)).toEqual(['60%', '30%']);
    expect(getComputedStyle(fills[0]!).backgroundColor).toBe(getComputedStyle(withColor(context.theme.colors.success)).backgroundColor);
    expect(getComputedStyle(fills[1]!).backgroundColor).toBe(getComputedStyle(withColor(context.theme.colors.danger)).backgroundColor);

    mount.unmount();
  });
});

function withColor(color: string): HTMLElement {
  const probe = document.createElement('div');
  probe.style.backgroundColor = color;
  document.body.appendChild(probe);
  onTestFinished(() => probe.remove());
  return probe;
}
