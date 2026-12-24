// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
  DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  DESIGN_WORK_ARTIFACT_KIND_V1,
} from '@happier-dev/plugin-sdk/resources';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignWorkV1Schema, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { designToggledViewport } from '../designWorkIntents.js';
import { designFramePlacements } from '../editor/designWorkProjection.js';
import { createStarterDesignWork } from './designNativeActions.js';
import { DESIGN_STUDIO_ID } from '../designPage.js';
import { renderSurface as renderHome } from './DesignHomeSurface.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = Readonly<{ id: string; input: unknown }>;
type Opened = Readonly<{ view: unknown; input?: JsonValue; subPath?: string }>;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const page of mounted.splice(0)) await act(async () => page.dispose());
  document.body.replaceChildren();
});

const studio = (subPath: string, input?: JsonValue) => ({
  view: DESIGN_STUDIO_ID,
  subPath,
  ...(input === undefined ? {} : { input }),
});

async function mountHome(rows: readonly Record<string, unknown>[]) {
  const calls: Call[] = [];
  const opened: Opened[] = [];
  let page: PluginUiTestkit | undefined;
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'design', mountNonce: 'design-starters' },
      authorPlugin: { id: 'happier.design', version: '0.0.0' },
      surface: renderHome,
      surfaceContext: createSurfaceContextFixture({
        colorScheme: 'light',
        accountScope: { serverId: 'home', accountId: 'person' },
      } as Partial<SurfaceContext>),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        executeAction: async ({ action, input }) => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push({ id, input });
          if (id === 'artifact.list') {
            const kind = (input as { kind?: string } | undefined)?.kind;
            return {
              items: rows.filter((row) => (row.header as { kind: string }).kind === kind),
              nextCursor: null,
            } as JsonValue;
          }
          if (id === 'artifact.folders.list') return { folders: [], placements: [] } as JsonValue;
          if (id === DESIGN_ACTION_IDS.create) {
            return { artifactId: 'created-work', revision: { headerVersion: 1, bodyVersion: 1 } } as JsonValue;
          }
          if (id === DESIGN_ACTION_IDS.settings) return { preferences: { redesignSessionId: 'design-session' } };
          // The runner's receipt when the saved Session's composer takes the request.
          if (id === 'session.input.handoff') {
            return { kind: 'composed', destination: { kind: 'existing', session: { serverId: 'home', sessionId: 'design-session' } } } as JsonValue;
          }
          return {} as JsonValue;
        },
        openSurface: ({ view, input, subPath }) => {
          opened.push({
            view: typeof view === 'string' ? view : view.pluginId === 'happier.design' ? view.localId : view,
            ...(input === undefined ? {} : { input }),
            ...(subPath === undefined ? {} : { subPath }),
          });
        },
      },
    });
  });
  mounted.push(page!);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await settle();
  return {
    page: page!,
    calls,
    opened,
    text: () => document.body.textContent ?? '',
    press: async (name: string) => {
      const target = await page!.getByRole('button', { name });
      await act(async () => page!.press(target));
      await settle();
    },
    pressStarting: async (prefix: string, role: 'button' | 'menuitem' | 'radio' = 'button') => {
      const targets = await page!.getAllByRole(role);
      const target = targets.find((candidate) => candidate.name?.startsWith(prefix));
      if (!target) throw new Error(`No ${role} starting with ${prefix}: ${targets.map((c) => c.name).join(' | ')}`);
      await act(async () => page!.press(target));
      await settle();
    },
  };
}

describe('DESIGN-C2 unified 7-starter and anchored New design popover flow', () => {
  it.each([['Choose image', 'image'], ['Capture app window', 'window']])('hands off %s through the saved Session destination', async (label, mediaSource) => {
    const view = await mountHome([]);
    await view.pressStarting('Redesign a live page');
    await view.pressStarting(label, 'radio');
    await view.press('Redesign');
    expect(view.calls.filter(call => call.id === 'session.input.handoff')).toEqual([
      { id: 'session.input.handoff', input: expect.objectContaining({
        defaults: { destination: { kind: 'existing', session: 'design-session' }, delivery: 'compose' },
        input: { text: expect.any(String), mediaSource },
      }) },
    ]);
    expect(view.text()).toContain('Ready in the composer; send it when you are.');
    expect((await view.page.getAllByRole('button')).some((button) => button.name === 'Open Session')).toBe(true);
  });

  it('starts a format as one frame that also comes in every format added later', () => {
    for (const preset of DESIGN_FRAME_PRESETS) {
      const work = DesignWorkV1Schema.parse(createStarterDesignWork(preset.id));
      expect(designFramePlacements(work, work.roots[0]!).map((placed) => [placed.frameId, placed.viewport.id])).toEqual([['frame-1', preset.id]]);
      const other = DESIGN_FRAME_PRESETS.find(({ id }) => id !== preset.id)!;
      const both = { ...work, viewports: designToggledViewport(other.id)(work)! };
      expect(designFramePlacements(both, work.roots[0]!).map((placed) => placed.viewport.id)).toEqual([preset.id, other.id]);
    }
  });

  it('exposes the exact 7 lab starters in Start from on empty Home without duplicate CTAs or inline preset bloat', async () => {
    const view = await mountHome([]);
    const body = view.text();
    expect(body).toContain('Start from');
    expect(body).toContain('Blank');
    expect(body).toContain('Redesign a live page');
    expect(body).toContain('Import from Figma');
    expect(body).toContain('Import DESIGN.md');
    expect(body).toContain('Extract a design system');
    expect(body).toContain('Browse design systems');
    expect(body).toContain('Import assets');
    // Round 7: no duplicate New design / Import DESIGN.md header buttons on empty Home, no dumped presets inline.
    expect(document.querySelector('[data-testid="design.home.new"]')).toBeNull();
    expect(document.querySelector('[data-testid="design.home.import"]')).toBeNull();
    expect(body).not.toContain('Instagram portrait');

    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(0);

    await view.pressStarting('Import from Figma');
    expect(view.opened.at(-1)).toEqual(studio('import', { starter: 'figma' }));

    await view.pressStarting('Import DESIGN.md');
    expect(view.opened.at(-1)).toEqual(studio('import'));

    await view.pressStarting('Extract a design system');
    expect(view.opened.at(-1)).toEqual(studio('systems/create'));

    await view.pressStarting('Browse design systems');
    expect(view.opened.at(-1)).toEqual(studio('systems/registry'));

    await view.pressStarting('Import assets');
    expect(view.opened.at(-1)).toEqual(studio('import', { starter: 'assets' }));

    await view.pressStarting('Blank');
    await view.press('Create design');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(1);
    expect(view.opened.at(-1)).toEqual(studio('work/created-work'));
  });

  it('opens the anchored Menu popover with the same 7 starters from New design on a populated Home without inline header bloat', async () => {
    const view = await mountHome([
      {
        artifactId: 'existing-1',
        header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' },
        revision: { headerVersion: 1, bodyVersion: 1 },
        updatedAt: 1700000000000,
      },
      {
        artifactId: 'sys-1',
        header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Northstar' },
        revision: { headerVersion: 1, bodyVersion: 1 },
        updatedAt: 1700000000000,
      },
    ]);

    // Round 7: no duplicate More Design options menu beside New design.
    expect(document.querySelector('[aria-label="More Design options"]')).toBeNull();

    const trigger = document.querySelector('[data-testid="design.home.new"]');
    expect(trigger?.getAttribute('aria-haspopup')).toBe('menu');

    await view.press('New design');
    // Must not create a Work until a starter is chosen, and must render as a real Menu (menuitem roles), not an inline ItemGroup.
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(0);
    expect(document.querySelector('[data-testid="design.home.starters"]')).toBeNull();
    const menuItems = await view.page.getAllByRole('menuitem');
    expect(menuItems.map((item) => item.name)).toEqual([
      expect.stringContaining('Blank'),
      expect.stringContaining('Redesign a live page'),
      expect.stringContaining('Import from Figma'),
      expect.stringContaining('Import DESIGN.md'),
      expect.stringContaining('Extract a design system'),
      expect.stringContaining('Browse design systems'),
      expect.stringContaining('Import assets'),
    ]);

    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Instagram portrait', 'radio');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(0);
    await view.press('Create design');

    const creates = view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create);
    expect(creates).toHaveLength(1);
    const work = DesignWorkV1Schema.parse((creates[0]!.input as { work: unknown }).work);
    expect(work.viewports).toEqual([
      expect.objectContaining({ id: 'social-instagram-portrait', width: 1080, height: 1350 }),
    ]);
    expect(view.opened.at(-1)).toEqual(studio('work/created-work'));
  });
});
