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
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('wraps secondary Code export actions inside the 284px Inspector rail so Preflight never clips', async () => {
    const work = createPricingWork();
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
            canEdit={true}
            onEdit={vi.fn()}
            readCode={async () => '<div />'}
            renderExports={{
              pdf: async () => new Blob(),
              preflight: async () => ({ issues: [] }),
              saveImage: async () => {},
              sendToSocial: async () => {},
            }}
          />,
        );
      });
      const exportBtn = [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((btn) => btn.textContent?.includes('Export / Code'));
      expect(exportBtn).toBeDefined();
      await act(async () => exportBtn!.click());
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent?.trim() === 'Image')!.click());
      const preflight = [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((btn) => btn.textContent?.trim() === 'Preflight');
      expect(preflight).toBeDefined();
      expect(preflight!.parentElement?.classList.contains('wrap')).toBe(true);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('defines canonical stylesheet fixes for dark segmented tabs, code wrap, library block actions, layout pad, switches, and fill textareas', () => {
    expect(DESIGN_EDITOR_CSS).toContain('.dce[data-appearance=dark] .dce-seg button.on');
    expect(DESIGN_EDITOR_CSS).toContain('.dce-row2.wrap{flex-wrap:wrap;gap:6px}');
    expect(DESIGN_LIBRARY_CSS).toContain('.dce-libins-actions{display:flex;flex-wrap:wrap;gap:6px}');
    expect(DESIGN_LIBRARY_CSS).toContain('.dce-libins .dce-sh .dce-hint{');
    expect(DESIGN_LAYOUT_CSS).toContain('height:34px');
    expect(DESIGN_EFFECTS_CSS).toContain('.dce-switch i{');
    expect(DESIGN_EFFECTS_CSS).toContain('background:#fff');
    expect(DESIGN_FILL_CSS).toContain('resize:none');
    expect(DESIGN_FILL_CSS).toContain('textarea.dcf-in{');
  });
});
