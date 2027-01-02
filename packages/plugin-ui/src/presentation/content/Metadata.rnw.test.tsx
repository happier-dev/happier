import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierMetadata } from './Foundation.js';

const theme = createSurfaceContext().theme;

const rowOf = (container: HTMLElement, testID: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;

describe('metadata presentations', () => {
  it('sets facts in columns: every value on one edge, its quiet line under the value and not under the label', () => {
    const view = mountThroughReactNativeWeb(
      <HappierMetadata
        presentation="columns"
        theme={theme}
        entries={[
          { label: 'Agent', value: 'Claude', description: 'Your default', testID: 'agent' },
          { label: 'Permission', value: 'Plan', testID: 'permission' },
        ]}
      />,
    );
    onTestFinished(() => view.unmount());
    const [label, value] = [...rowOf(view.container, 'agent').children] as HTMLElement[];
    expect(getComputedStyle(rowOf(view.container, 'agent')).flexDirection).toBe('row');
    expect(label!.textContent).toBe('Agent');
    expect(value!.textContent).toBe('ClaudeYour default');
    expect(getComputedStyle(rowOf(view.container, 'permission').children[0]!).width)
      .toBe(getComputedStyle(label!).width);
    expect(getComputedStyle(label!).width).not.toBe('');
  });

  it('lists purchase facts as leaders: glyph, key, a dotted leader, the value, and a sum row', () => {
    const view = mountThroughReactNativeWeb(
      <HappierMetadata
        presentation="leaders"
        theme={theme}
        testID="receipt"
        entries={[
          {
            label: 'size',
            value: 'CX32 · 4 vCPU · 8 GB',
            glyph: <span data-testid="size-glyph" />,
            testID: 'size',
          },
          { label: 'location', value: 'Falkenstein', testID: 'location' },
        ]}
        total={{ label: 'per month', value: '$7.59', testID: 'sum' }}
      />,
    );
    onTestFinished(() => view.unmount());
    const size = rowOf(view.container, 'size');
    expect(size.querySelector('[data-testid="size-glyph"]')).not.toBeNull();
    expect(size.textContent).toBe('sizeCX32 · 4 vCPU · 8 GB');
    // The leader is drawing only: it is hidden from assistive tech and carries no text.
    expect(size.querySelector('[data-testid="size:leader"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(rowOf(view.container, 'sum').textContent).toBe('per month$7.59');
    // Facts never draw hairlines between them in this form.
    expect(
      getComputedStyle(rowOf(view.container, 'location')).borderTopWidth,
    ).not.toBe('1px');
  });

  it('starts each key at the row edge when no fact carries a glyph (a plan print)', () => {
    const view = mountThroughReactNativeWeb(
      <HappierMetadata
        presentation="leaders"
        theme={theme}
        entries={[
          { label: 'history', value: '30 days', testID: 'history' },
          { label: 'pins', value: '50', testID: 'pins' },
        ]}
      />,
    );
    onTestFinished(() => view.unmount());
    // The key is the row's first drawn element: no empty glyph slot stands before it.
    expect(rowOf(view.container, 'history').firstElementChild?.textContent).toBe('history');
  });

  it('compares two columns, Now and With, and marks only the values that change', () => {
    const view = mountThroughReactNativeWeb(
      <HappierMetadata
        presentation="compare"
        theme={theme}
        columns={['Now · Plus', 'With Pro']}
        entries={[
          {
            label: 'cloud history',
            value: '1 year',
            nextValue: '1 year+',
            testID: 'history',
          },
          {
            label: 'machines',
            value: 'unlimited',
            nextValue: 'unlimited',
            testID: 'machines',
          },
        ]}
      />,
    );
    onTestFinished(() => view.unmount());
    expect(view.container.textContent).toContain('Now · Plus');
    expect(view.container.textContent).toContain('With Pro');
    const history = rowOf(view.container, 'history');
    expect(history.textContent).toBe('cloud history1 year1 year+');
    expect(history.querySelector('[data-testid="history:changed"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="machines:changed"]')).toBeNull();
    // Each row reads as one fact with both of its values.
    expect(history.getAttribute('aria-label')).toBe(
      'cloud history: Now · Plus 1 year, With Pro 1 year+',
    );
  });

  it('widens both compare columns for a long value, the same on every row', () => {
    const view = mountThroughReactNativeWeb(
      <HappierMetadata
        presentation="compare"
        theme={theme}
        columns={['Jetzt', 'Mit Plus']}
        entries={[
          { label: 'Server', value: '3', nextValue: 'extern gehostete Server', testID: 'servers' },
          { label: 'Sprache', value: '60 Minuten pro Monat', nextValue: '20 Minuten pro Monat', testID: 'voice' },
          { label: 'Uptime-Checks', value: '25', nextValue: '5', testID: 'checks' },
        ]}
      />,
    );
    onTestFinished(() => view.unmount());
    const widths = (testID: string) => [...rowOf(view.container, testID).children].slice(-2)
      .map((cell) => Number.parseFloat(getComputedStyle(cell).width));
    const [now, next] = widths('checks');
    // 20 and 23 characters of a 12 px mono face need more than the resting 96 and 112 px.
    expect(now).toBeGreaterThan(130);
    expect(next).toBeGreaterThan(150);
    expect(widths('servers')).toEqual([now, next]);
    expect(widths('voice')).toEqual([now, next]);
  });

  it('names what a compare is about on its heads line, and tints a leader value that needs the reader', () => {
    const view = mountThroughReactNativeWeb(
      <>
        <HappierMetadata
          presentation="compare"
          theme={theme}
          testID="pro"
          heading="Pro"
          columns={['Now', 'After']}
          entries={[{ label: 'uptime checks', value: '25', nextValue: '20', testID: 'checks' }]}
        />
        <HappierMetadata
          presentation="leaders"
          theme={theme}
          entries={[
            { label: 'servers', value: '512 enrolled', testID: 'servers' },
            { label: 'uptime checks', value: '96 over', tone: 'warning', testID: 'over' },
          ]}
        />
      </>,
    );
    onTestFinished(() => view.unmount());
    // The heading leads the heads; the rows are unchanged by it.
    expect(rowOf(view.container, 'pro').textContent).toBe('ProNowAfteruptime checks2520');
    expect(rowOf(view.container, 'checks').textContent).toBe('uptime checks2520');
    const valueInk = (testID: string) =>
      getComputedStyle(rowOf(view.container, testID).lastElementChild as HTMLElement).color;
    expect(valueInk('over')).not.toBe(valueInk('servers'));
  });

  it('states prices as plain lines with a quiet sub-line and a hairline only above the total', () => {
    const view = mountThroughReactNativeWeb(
      <HappierMetadata
        presentation="prices"
        theme={theme}
        entries={[
          {
            label: 'Pro · Always-On',
            value: '$19',
            unit: '/mo',
            description: 'Replaces Plus from today.',
            testID: 'plan',
          },
        ]}
        total={{
          label: 'Due today',
          value: '$8.40',
          description: 'Prorated to Jan 2.',
          testID: 'due',
        }}
      />,
    );
    onTestFinished(() => view.unmount());
    const plan = rowOf(view.container, 'plan');
    const due = rowOf(view.container, 'due');
    expect(plan.textContent).toBe(
      'Pro · Always-On$19/moReplaces Plus from today.',
    );
    expect(due.textContent).toBe('Due today$8.40Prorated to Jan 2.');
    expect(
      Number.parseFloat(getComputedStyle(due).borderTopWidth),
    ).toBeGreaterThan(0);
    expect(Number.parseFloat(getComputedStyle(plan).borderTopWidth) || 0).toBe(
      0,
    );
    // No dotted leaders in a price line.
    expect(view.container.querySelector('[data-testid$=":leader"]')).toBeNull();
  });
  it.each([390, 1440])('keeps long leader disclosures readable at %i px', (width) => {
    const wide = window.innerWidth;
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 900 });
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
    onTestFinished(() => {
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: wide });
      window.innerWidth = wide;
      window.dispatchEvent(new Event('resize'));
    });
    const view = mountThroughReactNativeWeb(
      <HappierMetadata presentation="leaders" theme={theme} testID="plan"
        entries={[{ label: 'deploys with no machine online', value: 'Vercel, Railway, Cloudflare', testID: 'deploys' }]} />,
    );
    onTestFinished(() => view.unmount());
    const row = rowOf(view.container, 'deploys');
    const value = Array.from(row.querySelectorAll<HTMLElement>('div, span')).find((node) => node.textContent === 'Vercel, Railway, Cloudflare' && node.children.length === 0)!;
    expect(getComputedStyle(value).whiteSpace).not.toBe('nowrap');
    expect(getComputedStyle(value).textAlign).toBe('right');
    expect(row.style.height).toBe('');
    expect(Number.parseFloat(getComputedStyle(row).minHeight)).toBe(25);
  });
});
