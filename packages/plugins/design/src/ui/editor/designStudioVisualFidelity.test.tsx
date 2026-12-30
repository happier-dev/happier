// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import { DesignCanvasEditor } from './DesignCanvasEditor.js';
import { DESIGN_EDITOR_CSS } from './designEditorCss.js';
import { DESIGN_EFFECTS_CSS } from './designEffectsSection.js';
import { DESIGN_LAYOUT_CSS } from './designLayoutCss.js';
import { DESIGN_LIBRARY_CSS } from './DesignLibrary.js';
import { DESIGN_FILL_CSS } from './DesignFill.js';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

describe('Design Studio inner visual fidelity contracts', () => {
  it('places Typography first in the Style inspector when a text layer is selected', async () => {
    const work = createPricingWork();
    const frameId = Object.keys(work.frames)[0]!;
    const headlineId = layerIdByName(work, frameId, 'Headline');
    const headline = work.frames[frameId]!.layerTree.nodes[headlineId]!;
    if (headline.kind === 'element') headline.styles = { ...headline.styles, 'line-height': '60.480000000000004px' };
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <DesignCanvasEditor
            work={work}
            title="Pricing page refresh"
            chrome="studio"
            onEdit={vi.fn()}
            readCode={async () => ''}
            initialSelection={{ frameId, layerId: headlineId }}
          />,
        );
      });
      const headings = [...container.querySelectorAll<HTMLElement>('.dce-ibody .dce-sec > .dce-sh')]
        .map((el) => el.textContent?.trim() ?? '');
      expect(headings[0]).toContain('Typography');
      expect(container.querySelector<HTMLInputElement>('input[aria-label="Leading"]')?.value).toBe('60.48px');
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('defines canonical stylesheet fixes for dark segmented tabs, code wrap, library block actions, layout pad, switches, and fill textareas', () => {
    expect(DESIGN_EDITOR_CSS).toContain('.dce[data-appearance=dark] .dce-seg button.on');
    expect(DESIGN_EDITOR_CSS).toContain('.dce-row2.wrap{flex-wrap:wrap;gap:6px}');
    expect(DESIGN_LIBRARY_CSS).toContain('.dce-libins-actions{display:flex;flex-wrap:wrap;gap:6px}');
    expect(DESIGN_LAYOUT_CSS).toContain('height:34px');
    expect(DESIGN_EFFECTS_CSS).toContain('.dce-switch i{');
    expect(DESIGN_EFFECTS_CSS).toContain('background:#fff');
    expect(DESIGN_FILL_CSS).toContain('resize:none');
    expect(DESIGN_FILL_CSS).toContain('textarea.dcf-in{');
  });
});
