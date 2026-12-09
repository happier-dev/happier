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
import { createPresetDesignWork } from './designNativeActions.js';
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
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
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
          if (id === 'session.input.handoff') return { kind: 'sendResult' } as JsonValue;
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
    pressStarting: async (prefix: string) => {
      const targets = await page!.getAllByRole('button');
      const target = targets.find((candidate) => candidate.name?.startsWith(prefix));
      if (!target) throw new Error(`No button starting with ${prefix}: ${targets.map((c) => c.name).join(' | ')}`);
      await act(async () => page!.press(target));
      await settle();
    },
  };
}

describe('DESIGN-C2 unified 7-starter and initial preset entry flow', () => {
  it('creates a schema-valid Work with its preset frame reachable from the root', () => {
    for (const preset of DESIGN_FRAME_PRESETS) {
      const work = DesignWorkV1Schema.parse(createPresetDesignWork(preset.id));
      expect(work.nodes[work.roots[0]!]!.children).toContain('frame-1');
      expect(work.frames['frame-1']!.viewportId).toBe(preset.id);
    }
  });

  it('exposes all 7 starters on empty Home and creates an Instagram feed portrait Work only after choosing the preset', async () => {
    const view = await mountHome([]);
    const body = view.text();
    expect(body).toContain('Blank canvas');
    expect(body).toContain('Redesign a live page');
    expect(body).toContain('Import from Figma');
    expect(body).toContain('From a Project’s DESIGN.md');
    expect(body).toContain('Extract a design system');
    expect(body).toContain('Browse design systems');
    expect(body).toContain('Import assets');

    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(0);

    await view.pressStarting('Import from Figma');
    expect(view.opened.at(-1)).toEqual(studio('import', { starter: 'figma' }));

    await view.pressStarting('Extract a design system');
    expect(view.opened.at(-1)).toEqual(studio('project/create'));

    await view.pressStarting('Browse design systems');
    expect(view.opened.at(-1)).toEqual(studio('project/registry'));

    await view.pressStarting('Import assets');
    expect(view.opened.at(-1)).toEqual(studio('import', { starter: 'assets' }));

    await view.pressStarting('Instagram feed portrait');
    const createCalls = view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create);
    expect(createCalls).toHaveLength(1);
    const createdWork = (createCalls[0]!.input as { work?: DesignWorkV1 }).work;
    expect(createdWork?.viewports).toEqual([
      { id: 'social-instagram-portrait', name: 'Instagram feed portrait', width: 1080, height: 1350 },
    ]);
    expect(view.opened.at(-1)).toEqual(studio('work/created-work'));
  });

  it('opens the same 7-starter + preset chooser from New design on a populated Home without immediate creation', async () => {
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

    await view.press('New design');
    // Must not create a Work until a starter or preset is chosen.
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(0);
    expect(view.text()).toContain('Import from Figma');
    expect(view.text()).toContain('Extract a design system');
    expect(view.text()).toContain('Browse design systems');
    expect(view.text()).toContain('Import assets');

    await view.pressStarting('Blank canvas');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(1);
    expect(view.opened.at(-1)).toEqual(studio('work/created-work'));
  });
});
