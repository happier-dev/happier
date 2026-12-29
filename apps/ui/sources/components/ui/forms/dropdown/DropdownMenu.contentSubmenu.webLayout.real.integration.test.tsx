// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

/** Evidence for defect 7 (UI SYSTEM ORCH 00:18): a content submenu stands in its level, at 1440 and 390. */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => { const dom = await import('react-dom'); return { requireReactDOM: () => dom }; });
vi.mock('react-native-keyboard-controller', async () => {
  const { View } = await import('react-native');
  return { KeyboardAvoidingView: View };
});
installWebLayoutBridge();

const columns = ['id', 'customer_id', 'number', 'status', 'amount_cents', 'currency', 'due_at'];

it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }])('draws the value step in place of its level at $width px', async ({ width, height }) => {
  const { DropdownMenu } = await import('./DropdownMenu');
  // RNW's window reads the document's box, which jsdom reports as 0 (a phone) at every width.
  const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width),
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height)];
  window.dispatchEvent(new Event('resize'));
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(
      <View style={{ width, height, alignItems: 'flex-end', padding: 24 }}>
        <DropdownMenu open onOpenChange={() => {}} onSelect={() => {}} trigger={<View testID="shot-trigger" style={{ width: 80, height: 32 }} />}
          items={columns.map(name => ({ id: name, title: name, testID: `shot-${name}`, submenu: { title: `${name} is`, items: [],
            renderContent: () => <View testID="shot-form" style={{ gap: 8 }}>
              <input aria-label="Value" placeholder="Value" style={{ height: 32 }} />
              <button type="button">Add filter</button>
            </View> } }))} />
      </View>,
    ); });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="shot-status"]')).not.toBeNull());
    // A row opens its submenu once it has a box, so the browser lays the menu out first.
    await measureWebLayout(document.body, { viewport: { width, height }, settle: replay => act(replay) });
    await act(async () => {
      const row = document.querySelector<HTMLElement>('[data-testid="shot-status:scroll-frame"]')!;
      (row.querySelector<HTMLElement>('[tabindex]') ?? row).focus();
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="shot-form"]')).not.toBeNull());
    const evidence = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
    const measured = await measureWebLayout(document.body, { viewport: { width, height }, settle: replay => act(replay),
      ...(evidence ? { screenshotPath: `${evidence}/content-submenu-${width}.png` } : {}) });
    // One level stands where the menu was: the rows gave way to the value step (a phone keeps them, undrawn, under its push).
    expect((measured.rects.get('shot-number') ?? []).every(box => box.width === 0)).toBe(true);
    const form = measured.rect('shot-form');
    expect(form.left).toBeGreaterThanOrEqual(0);
    expect(form.right).toBeLessThanOrEqual(width);
  } finally { await act(async () => root.unmount()); host.remove(); spies.forEach(spy => spy.mockRestore()); window.dispatchEvent(new Event('resize')); }
}, 300_000);

it.each([
  { width: 1440, height: 900, input: 'keyboard' },
  { width: 390, height: 844, input: 'keyboard' },
  { width: 1440, height: 900, input: 'pointer' },
  { width: 390, height: 844, input: 'pointer' },
])(
  'selects a nested in-place choice using $input at $width px',
  async ({ width, height, input }) => {
    const { DropdownMenu } = await import('./DropdownMenu');
    const onSelect = vi.fn();
    const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width),
      vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height)];
    window.dispatchEvent(new Event('resize'));
    const layout = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const byId = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]');
    const press = async (key: string) => {
      await act(async () => {
        const active = document.activeElement;
        const nativeAction = active?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        document.activeElement?.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
        // jsdom does not synthesize the native button click after an uncanceled Enter.
        if (key === 'Enter' && nativeAction && active instanceof HTMLButtonElement && active.isConnected) active.click();
      });
    };
    try {
      function Fixture() {
        const [open, setOpen] = React.useState(true);
        return <View style={{ width, height, alignItems: 'flex-end', padding: 24 }}>
          <DropdownMenu open={open} onOpenChange={setOpen} onSelect={onSelect}
            trigger={<View testID="filter-trigger" style={{ width: 80, height: 32 }} />}
            items={[{ id: 'column', title: 'status', testID: 'filter-status', submenu: { items: [
              { id: 'is', title: 'is…', testID: 'filter-is', submenu: { title: 'status is', inPlace: true, items: [
                { id: 'open', title: 'open', testID: 'filter-open' },
                { id: 'paid', title: 'paid', testID: 'filter-paid' },
              ] } },
              { id: 'empty', title: 'is empty', testID: 'filter-empty' },
            ] } }]} />
        </View>;
      }
      await act(async () => root.render(<Fixture />));
      await vi.waitFor(() => expect(byId('filter-status')).not.toBeNull());
      await act(async () => byId('filter-status')!.focus());
      await press('ArrowRight');
      await vi.waitFor(() => expect(byId('filter-is')).not.toBeNull());
      await act(async () => byId('filter-is')!.focus());
      await press('ArrowRight');
      await vi.waitFor(() => expect(byId('filter-open')).not.toBeNull());
      await vi.waitFor(() => {
        let parent = byId('filter-empty');
        while (parent && getComputedStyle(parent).display !== 'none' && parent.getAttribute('aria-hidden') !== 'true') {
          parent = parent.parentElement;
        }
        expect(parent !== null || byId('filter-empty') === null).toBe(true);
      });
      expect(document.activeElement).toBe(byId('filter-open'));
      if (input === 'keyboard') {
        await press('ArrowDown');
        expect(document.activeElement).toBe(byId('filter-paid'));
        await press('Enter');
      } else {
        await act(async () => byId('filter-paid')!.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true })));
      }
      await vi.waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
      expect(onSelect.mock.calls[0]?.[0]).toBe('paid');
      await vi.waitFor(() => expect(byId('filter-paid')).toBeNull());
    } finally {
      await act(async () => root.unmount());
      host.remove();
      layout.mockRestore();
      spies.forEach(spy => spy.mockRestore());
      window.dispatchEvent(new Event('resize'));
    }
  },
  300_000,
);

it.each([
  { width: 1280, height: 577, count: 1 },
  { width: 390, height: 700, count: 1 },
  { width: 1280, height: 577, count: 12 },
])('keeps pool member choices reachable at $width × $height with $count accounts', async ({ width, height, count }) => {
  const { PoolMembersSelectField } = await import('@/components/settings/connectedServices/pools/PoolMembersSelectField');
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const { t } = await import('@/text');
  const spies = [
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width),
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height),
  ];
  window.dispatchEvent(new Event('resize'));
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  const firstId = 'qualified-connected-account-group:members:option:1';
  const lastId = `qualified-connected-account-group:members:option:${count}`;
  const viewport = { width, height };
  const measure = (options?: Parameters<typeof measureWebLayout>[1]) => measureWebLayout(document.body, {
    ...options, viewport, settle: replay => act(replay),
  });
  const commit = vi.fn();
  function Fixture() {
    const [open, setOpen] = React.useState(false);
    return <View style={{ width, height, paddingTop: 154, paddingLeft: width === 1280 ? 593 : 0, paddingRight: 8 }}>
      <PoolMembersSelectField
        candidates={Array.from({ length: count }, (_, index) => ({
          accountId: String(index + 1), title: `Account ${index + 1}`, subtitle: 'API key',
        }))}
        selectedAccountIds={[]}
        onCommit={commit}
        onConnectAccount={() => {}}
        serviceLabel="Service"
        testID="pool-members"
        open={open}
        onOpenChange={setOpen}
        renderTrigger={({ toggle, open }) => <SurfaceStateCard
          testID="empty-pool"
          kind="empty"
          size="details"
          title={t('connectedServicesPool.emptyTitle')}
          reason={t('connectedServicesPool.emptyReason', { service: 'Service' })}
          action={{ label: t('connectedServicesPool.manageMembers'), testID: 'manage-pool', onPress: toggle, expanded: open }}
        />}
      />
    </View>;
  }
  try {
    await act(async () => root.render(<Fixture />));
    await measure();
    await act(async () => byId('manage-pool').click());
    await measure();
    await vi.waitFor(() => expect(byId(firstId)).not.toBeNull());

    let scroller = byId(firstId).parentElement;
    while (scroller && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement;
    expect(scroller).not.toBeNull();
    scroller!.dataset.testid = 'member-results';

    const done = byId('pool-members:done');
    let footer = done.parentElement;
    while (footer && !footer.contains(byId('pool-members:connect'))) footer = footer.parentElement;
    expect(footer).not.toBeNull();
    footer!.dataset.testid = 'member-footer';

    const evidence = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
    const layout = await measure({
      viewport,
      edgeProbeTestIds: [firstId],
      ...(evidence && count === 1 ? { screenshotPath: `${evidence}/pool-members-${width}x${height}.png` } : {}),
    });
    const row = layout.rect(firstId);
    const results = layout.rect('member-results');
    const footerBox = layout.rect('member-footer');
    if (evidence) {
      console.info('Pool member geometry', JSON.stringify({
        viewport, count, card: layout.rect('empty-pool'), trigger: layout.rect('manage-pool'),
        footer: footerBox, results, row,
      }));
    }
    expect(row.top).toBeGreaterThanOrEqual(results.top);
    expect(row.bottom).toBeLessThanOrEqual(Math.min(results.bottom, footerBox.top));
    expect(row.receivesPointer).toBe(true);
    expect(row.receivesPointerAtEdges?.bottom).toBe(true);

    if (count > 1) {
      expect(scroller!.scrollHeight).toBeGreaterThan(scroller!.offsetHeight);
      const unscrolledLast = layout.rects.get(lastId)?.[0];
      if (unscrolledLast) expect(unscrolledLast.bottom).toBeGreaterThan(results.bottom);
      await act(async () => {
        scroller!.scrollTop = scroller!.scrollHeight - scroller!.offsetHeight;
        scroller!.dispatchEvent(new Event('scroll'));
      });
      await vi.waitFor(() => expect(byId(lastId)).not.toBeNull());
      const scrolled = await measure({
        viewport, scrollToEndTestId: 'member-results', edgeProbeTestIds: [lastId],
      });
      const last = scrolled.rect(lastId);
      const scrolledResults = scrolled.rect('member-results');
      const scrolledFooter = scrolled.rect('member-footer');
      expect(last.top).toBeGreaterThanOrEqual(scrolledResults.top);
      expect(last.bottom).toBeLessThanOrEqual(Math.min(scrolledResults.bottom, scrolledFooter.top));
      expect(scrolledFooter.top).toBe(footerBox.top);
      expect(last.receivesPointerAtEdges?.bottom).toBe(true);
    }
    await act(async () => byId(lastId).click());
    await act(async () => done.click());
    expect(commit).toHaveBeenCalledWith([String(count)]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    spies.forEach(spy => spy.mockRestore());
    window.dispatchEvent(new Event('resize'));
  }
}, 300_000);
