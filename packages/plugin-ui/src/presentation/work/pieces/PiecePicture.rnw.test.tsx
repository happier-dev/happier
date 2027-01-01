import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider, type HappierChartDatumRenderer } from '../../data/ChartDatum.js';
import { resolveHappierWorkTheme } from '../workTheme.js';
import { PieceMark, PiecePicture, type PiecePictureGroup } from './PiecePicture.js';
import { layoutPiecePicture } from './piecePictureLayout.js';

it('names squares under the pointer and keyboard and opens a phase by its own name', () => {
  const groups = [
    { key: 'design', title: 'Design', summary: '2', progress: 'now', marks: [
      { key: 'model', state: 'done', step: 0 },
      { key: 'check', state: 'can_start', step: 1 },
    ] },
    { key: 'build', title: 'Build', summary: 'Empty', progress: 'later', marks: [] },
  ] satisfies PiecePictureGroup[];
  const opened = vi.fn();
  const named = vi.fn();
  // The host popover receives the real chart datum. Its transport ends at this renderer.
  const renderDatum: HappierChartDatumRenderer = (datum, _visual, _testID, trigger) => trigger?.({
    onFocusChange: focused => { if (focused) named(datum.label); },
    onHoverChange: hovered => { if (hovered) named(datum.label); },
    onPress: () => {},
  });
  const view = mountThroughReactNativeWeb(
    <ChartInteractionProvider renderDatum={renderDatum}>
      <PiecePicture theme={resolveHappierWorkTheme(SURFACE_CONTEXT_THEME_FIXTURE)} accessibilityLabel="Job"
        groups={groups} describe={key => ({ title: key === 'model' ? 'Model the change' : 'Check it', state: 'Task' })}
        onOpen={() => {}} onOpenGroup={opened} emptyLabel="Empty phase" testID="job-picture" />
    </ChartInteractionProvider>,
  );
  try {
    const width = 800;
    const frame = view.container.querySelector('[data-testid="job-picture"]')!;
    // jsdom has no layout. Feed a measurement through RNW's layout callback.
    const onLayout = Reflect.get(frame, '__reactLayoutHandler');
    act(() => onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } } }));
    const mark = view.container.querySelector<HTMLElement>('[data-testid="job-picture:mark"]')!;
    act(() => mark.focus());
    expect(mark.getAttribute('aria-label')).toContain('Model the change');
    expect(named).toHaveBeenLastCalledWith('Model the change');
    act(() => mark.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' })));
    expect(mark.getAttribute('aria-label')).toContain('Check it');
    expect(named).toHaveBeenLastCalledWith('Check it');

    const first = layoutPiecePicture(groups, width).boxes.find(box => box.key === 'model')!;
    const pointer = new MouseEvent('pointermove', { bubbles: true,
      clientX: first.x + first.size / 2, clientY: first.y + first.size / 2 });
    Object.defineProperty(pointer, 'pointerType', { value: 'mouse' });
    act(() => mark.dispatchEvent(pointer));
    expect(named).toHaveBeenLastCalledWith('Model the change');

    const phase = view.container.querySelector<HTMLElement>('[role="button"][aria-label="Build, Empty"]')!;
    act(() => phase.click());
    expect(opened).toHaveBeenCalledWith('build');
  } finally {
    view.unmount();
  }
});

it('fills the mark of a piece somebody works on as far as its steps are', () => {
  const theme = resolveHappierWorkTheme(SURFACE_CONTEXT_THEME_FIXTURE);
  const draw = (level?: number) => {
    const view = mountThroughReactNativeWeb(<PieceMark state="working" size={16} theme={theme} {...(level === undefined ? {} : { level })} />);
    try { return [...view.container.querySelectorAll('path')].map(path => path.getAttribute('d')); } finally { view.unmount(); }
  };
  expect(new Set([draw(1 / 6), draw(), draw(5 / 6)].map(paths => paths.at(-1))).size).toBe(3);
});
