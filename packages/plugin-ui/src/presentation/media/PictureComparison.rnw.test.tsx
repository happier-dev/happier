import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierPictureComparison, type HappierPictureComparisonProps } from './PictureComparison.js';
import { pictureComparisonWindow } from './pictureComparisonFrame.js';

const props: HappierPictureComparisonProps = {
  before: { label: 'Design', detail: 'version 4', size: { width: 390, height: 840 }, picture: 'data:image/png;base64,AA==' },
  after: { label: 'Built 3', detail: 'in the Browser', size: { width: 1170, height: 2520 }, picture: 'data:image/png;base64,AB==' },
  view: 'side', testID: 'pair', sliderLabel: 'Compare the design and Built 3', maxHeight: 420,
  colors: { text: '#111', secondaryText: '#666', inset: '#eee', edge: '#ddd', mark: '#07f', onMark: '#fff', handle: '#fff', onHandle: '#222' },
  marks: [
    { id: 'colour', label: '1', accessibilityLabel: '1: The shop has a fifth colour', at: { x: 0.74, y: 0.6 } },
    { id: 'gap', label: '2', accessibilityLabel: '2: The line stands closer', at: { x: 0.94, y: 0.03 } },
  ],
};
const slider = (container: HTMLElement) => container.querySelector<HTMLElement>('[role=slider]')!;

describe('HappierPictureComparison', () => {
  it('moves both pictures to the same place, whatever their pixel size, and names each number', async () => {
    const pressed = vi.fn();
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} onMarkPress={pressed} />);
    const layers = () => [...view.container.querySelectorAll<HTMLElement>('[aria-label="Design"] img, [aria-label="Built 3"] img')]
      .map((image) => image.closest<HTMLElement>('[style*="left"]')!.style).map(({ left, top, width, height }) => [left, top, width, height]);
    expect(layers()[0]).toEqual(layers()[1]);
    const whole = layers()[0];
    await act(async () => view.container.querySelector<HTMLElement>('[aria-label="1: The shop has a fifth colour"]')!.click());
    expect(pressed).toHaveBeenCalledWith('colour');
    await view.render(<HappierPictureComparison {...props} selectedMarkId="colour" look={{ x: 0, y: 0.85, width: 1 }} narrowestLook={0.8} onMarkPress={pressed} />);
    expect(layers()[0]).not.toEqual(whole);
    expect(layers()[0]).toEqual(layers()[1]);
    await view.unmount();
  });

  it('moves the divider with the keyboard and a press, and one picture at a time shows only that one', async () => {
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} view="slider" />);
    expect(slider(view.container).getAttribute('aria-label')).toBe('Compare the design and Built 3');
    await act(async () => { slider(view.container).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    expect(slider(view.container).getAttribute('aria-valuenow')).toBe('55');
    expect(slider(view.container).style.outlineColor).toBe('rgb(0, 119, 255)');
    await act(async () => { slider(view.container).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(slider(view.container).style.outlineColor).toBe('');
    const box = view.container.querySelector<HTMLElement>('[data-testid="pair-slider"]')!;
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 400));
    await act(async () => {
      box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 40, button: 0, buttons: 1 }));
      box.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, button: 0 }));
    });
    expect(slider(view.container).getAttribute('aria-valuenow')).toBe('20');
    await view.render(<HappierPictureComparison {...props} view="before" />);
    expect(view.container.querySelector('[role=slider]')).toBeNull();
    expect(view.container.querySelector('[aria-label="Design"]')).not.toBeNull();
    expect(view.container.querySelector('[aria-label="Built 3"]')).toBeNull();
    await view.unmount();
  });

  it('stands small in a card with both names and nothing to press, and says why a picture is missing', async () => {
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} view="small"
      after={{ label: 'No picture yet', size: props.before.size, placeholder: <span>Not looked at</span> }} />);
    expect(view.container.textContent).toBe('DesignNot looked atNo picture yet');
    expect(view.container.querySelectorAll('img')).toHaveLength(1);
    expect(view.container.querySelector('[role=slider], button, [role=button], [tabindex="0"]')).toBeNull();
    await view.unmount();
  });

  it('shows exactly the closer look on the page, and all of a page in the middle of a wider frame', () => {
    const look = pictureComparisonWindow(844 / 390, 0.8, { x: 0, y: 330 / 390, width: 1 });
    expect([look.y * 390, look.height * 390]).toEqual([330, 487.5]);
    const end = pictureComparisonWindow(0.625, 1, { x: 0.8, y: 0.6, width: 0.44 });
    expect([end.x + end.width, end.y + end.height].map((value) => Number(value.toFixed(6)))).toEqual([1, 0.625]);
    const whole = pictureComparisonWindow(2, 1);
    expect(whole).toEqual({ x: -0.5, y: 0, width: 2, height: 2 });
  });

  it('keeps a long page in the height of its screen and scrolls both pictures together', async () => {
    const long = { width: 390, height: 1160, screen: 844 };
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} before={{ ...props.before, size: long }} after={{ ...props.after, size: long }} />);
    const [before, after] = ['Design', 'Built 3'].map((name) => view.container.querySelector<HTMLElement>(`[role=figure][aria-label="${name}"]`)!);
    expect([...before!.querySelectorAll<HTMLElement>('div')].some(({ style }) => Math.abs(Number.parseFloat(style.width) - 420 * 390 / 844) < 1 && style.width.endsWith('px'))).toBe(true);
    const scroller = (side: HTMLElement) => [...side.querySelectorAll<HTMLElement>('div')].find((item) => getComputedStyle(item).overflowY === 'auto')!;
    const moved = vi.fn();
    scroller(after!).scroll = moved;
    Object.defineProperty(scroller(before!), 'scrollTop', { value: 120, configurable: true });
    await act(async () => { scroller(before!).dispatchEvent(new Event('scroll')); await new Promise((done) => setTimeout(done, 150)); });
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ top: 120 }));
    await view.unmount();
  });

  it('puts a number on its point, and lets it step back while the picture is drawn on', async () => {
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} view="after" />);
    const number = () => view.container.querySelector<HTMLElement>('[aria-label="1: The shop has a fifth colour"]')!;
    const { left, top } = number().parentElement!.style;
    expect([left, top]).toEqual(['74%', '60%']);
    await view.render(<HappierPictureComparison {...props} view="after" marksQuiet />);
    expect(getComputedStyle(number().parentElement!).pointerEvents).toBe('none');
    await view.unmount();
  });

  it('draws a picture in its own proportions on the whole way to a closer look, in the middle of its column', async () => {
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} />);
    const layer = () => view.container.querySelector<HTMLElement>('[aria-label="Built 3"] img')!.closest<HTMLElement>('[style*="left"]')!;
    const column = () => view.container.querySelector<HTMLElement>('[role=figure][aria-label="Built 3"]')!;
    for (const look of [undefined, { x: 0, y: 0.85, width: 1 }]) {
      await view.render(<HappierPictureComparison {...props} look={look} narrowestLook={0.8} />);
      // Width and height never travel each on their own.
      expect(Number.parseFloat(layer().style.aspectRatio)).toBeCloseTo(1170 / 2520);
      expect(getComputedStyle(layer()).transitionProperty).not.toContain('height');
      expect(column().style.maxWidth === '' || column().style.maxWidth === 'max-content').toBe(true);
    }
    await view.unmount();
  });

  it('keeps the proportions of a picture of its own under the divider', async () => {
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props} view="slider" after={{ ...props.after, apart: true, size: { width: 1200, height: 1600 } }} />);
    const page = view.container.querySelector<HTMLElement>('[data-testid="pair-after-page"]')!;
    const picture = page.querySelector<HTMLElement>('img')!.closest<HTMLElement>('[style*="left"]')!;
    expect(Number.parseFloat(picture.style.aspectRatio)).toBeCloseTo(1200 / 1600);
    await view.unmount();
  });

  it('says where a picture of only the first screen ends', async () => {
    const view = await mountThroughReactNativeWeb(<HappierPictureComparison {...props}
      before={{ ...props.before, size: { width: 1440, height: 3000, screen: 900 } }} after={{ ...props.after, size: { width: 1440, height: 900 }, uncovered: 'Not seen' }} />);
    expect(view.container.querySelector('[aria-label="Built 3"]')?.textContent).toContain('Not seen');
    expect(view.container.querySelector('[aria-label="Design"]')?.textContent).not.toContain('Not seen');
    await view.render(<HappierPictureComparison {...props} view="slider"
      before={{ ...props.before, size: { width: 1440, height: 3000, screen: 900 } }} after={{ ...props.after, size: { width: 1440, height: 900 }, uncovered: 'Not seen' }} />);
    const unseen = [...view.container.querySelectorAll<HTMLElement>('[data-testid="pair-after"] *')].filter((part) => part.textContent === 'Not seen' && part.style.left).at(-1)!;
    expect(unseen.style.left).toBe('50%');
    view.unmount();
  });
});
