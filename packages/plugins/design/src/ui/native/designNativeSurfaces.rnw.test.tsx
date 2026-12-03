// @vitest-environment jsdom
/**
 * Design's native pages through the real plugin-ui host boundary: every read and write is a host Action, and every
 * Studio opening is one `openSurface` to the hosted `design-studio` page with its route and, from a Project, its facts.
 */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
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
import { createPricingWork } from '../../testkit/pricingWork.js';
import { DESIGN_STUDIO_ID } from '../designPage.js';
import { renderSurface as renderHome } from './DesignHomeSurface.js';
import { renderSurface as renderProject } from './ProjectDesignSurface.js';
import { renderSurface as renderSettings } from './DesignSettingsSurface.js';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Call = Readonly<{ id: string; input: unknown }>;
type Opened = Readonly<{ view: unknown; input?: JsonValue; subPath?: string }>;
type Respond = (id: string, input: Record<string, unknown>) => unknown;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const page of mounted.splice(0)) await act(async () => page.dispose());
  document.body.replaceChildren();
});

async function mount(
  surface: typeof renderHome,
  respond: Respond,
  surfaceContext: Partial<SurfaceContext> = {},
) {
  const calls: Call[] = [];
  const opened: Opened[] = [];
  let page: PluginUiTestkit | undefined;
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'design', mountNonce: 'design-mount' },
      authorPlugin: { id: 'happier.design', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({
        colorScheme: 'light',
        accountScope: { serverId: 'home', accountId: 'person' },
        ...surfaceContext,
      } as Partial<SurfaceContext>),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        executeAction: async ({ action, input }) => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push({ id, input });
          return respond(
            id,
            (input ?? {}) as Record<string, unknown>,
          ) as JsonValue;
        },
        openSurface: ({ view, input, subPath }) => {
          opened.push({
            // A bare local id reaches the host bound to this plugin.
            view: typeof view === 'string' ? view : view.pluginId === 'happier.design' ? view.localId : view,
            ...(input === undefined ? {} : { input }),
            ...(subPath === undefined ? {} : { subPath }),
          });
        },
      },
    });
  });
  mounted.push(page!);
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  await settle();
  // Report a desktop width to each Collection stage the way the platform's layout pass does; cards draw after it.
  for (const stage of document.body.querySelectorAll('[data-testid$=":stage"]')) {
    const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
    if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } } }));
  }
  await settle();
  return {
    page: page!,
    calls,
    opened,
    settle,
    text: () => document.body.textContent ?? '',
    press: async (name: string) => {
      const target = await page!.getByRole('button', { name });
      await act(async () => page!.press(target));
      await settle();
    },
    /** Press the first control of this role whose accessible name starts with `prefix` (a card adds its facts). */
    pressStarting: async (prefix: string, role: 'button' | 'radio' | 'switch' = 'button') => {
      const targets = await page!.getAllByRole(role);
      const target = targets.find((candidate) => candidate.name?.startsWith(prefix));
      if (!target) throw new Error(`No ${role} named ${prefix}…: ${targets.map((candidate) => candidate.name).join(' | ')}`);
      await act(async () => page!.press(target));
      await settle();
    },
    /** Type into a field and leave it, the way a person commits a saved-on-leaving field. */
    commit: async (testID: string, value: string) => {
      const field = document.querySelector(
        `[data-testid="${testID}"] input, input[data-testid="${testID}"]`,
      );
      if (!(field instanceof HTMLInputElement)) throw new Error(`No field ${testID}`);
      await act(async () => {
        field.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        field.dispatchEvent(new FocusEvent('blur'));
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      });
      await settle();
    },
    type: async (testID: string, value: string) => {
      const field = document.querySelector(
        `[data-testid="${testID}"] input, input[data-testid="${testID}"], [data-testid="${testID}"] textarea`,
      );
      if (
        !(
          field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement
        )
      )
        throw new Error(`No field ${testID}`);
      const prototype =
        field instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : HTMLTextAreaElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
  };
}

const studio = (subPath: string, input?: JsonValue): Opened => ({
  view: DESIGN_STUDIO_ID,
  ...(input === undefined ? {} : { input }),
  subPath,
});
const list = (items: readonly unknown[], nextCursor?: string) => ({
  items,
  ...(nextCursor ? { nextCursor } : {}),
});
const header = (
  artifactId: string,
  kind: string,
  title: string,
  extra: Record<string, unknown> = {},
) => ({ artifactId, header: { kind, title, ...extra }, updatedAt: Date.now() });

const artifactDoc = (artifactId: string, kind: string, title: string, body: unknown) => ({
  artifact: {
    artifactId,
    header: { kind, title },
    body: JSON.stringify(body),
    ownerAccountId: 'person',
    access: 'owner',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    revision: { headerVersion: 1, bodyVersion: 1 },
  },
});
const testIds = (prefix: string) =>
  [...document.querySelectorAll('[data-testid]')]
    .map((node) => node.getAttribute('data-testid')!)
    .filter((id) => id.startsWith(prefix));

describe('Design Settings (native)', () => {
  it('reads the Account preference and saves each change when it is made, refusing a list that is not widths', async () => {
    const view = await mount(renderSettings, (id, input) => {
      if (id === DESIGN_ACTION_IDS.settings)
        return {
          preferences: {
            breakpoints: [1440, 390],
            alwaysIncludePersonalBreakpoints: false,
          },
        };
      if (id === DESIGN_ACTION_IDS.updateSettings) return { preferences: input };
      throw new Error(id);
    });
    expect(
      (
        document.querySelector(
          '[data-testid="design.settings.breakpoints"] input, input[data-testid="design.settings.breakpoints"]',
        ) as HTMLInputElement
      ).value,
    ).toBe('1440, 390');
    // Happier's settings save as they change: there is no separate Save step to find.
    expect(await view.page.queryByRole('button', { name: 'Save' })).toBeUndefined();
    await view.commit('design.settings.breakpoints', '1440, 1440');
    expect(view.text()).toContain(
      'Enter different positive whole-number widths.',
    );
    expect(view.calls.map((call) => call.id)).toEqual([
      DESIGN_ACTION_IDS.settings,
    ]);
    await view.commit('design.settings.breakpoints', '1280, 768');
    expect(view.calls.at(-1)).toEqual({
      id: DESIGN_ACTION_IDS.updateSettings,
      input: { breakpoints: [1280, 768] },
    });
    expect(view.text()).not.toContain('Enter different positive whole-number widths.');
    await view.pressStarting('Always include my default breakpoints', 'switch');
    expect(view.calls.at(-1)).toEqual({
      id: DESIGN_ACTION_IDS.updateSettings,
      input: { alwaysIncludePersonalBreakpoints: true },
    });
  });

  it('opens with the page header every Settings page draws, its section beneath it', async () => {
    await mount(renderSettings, (id) => {
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: { breakpoints: [1440] } };
      throw new Error(id);
    });
    const header = document.querySelector('[data-testid="design.settings.header"]');
    expect(header?.textContent).toContain('How new design work starts.');
    // The page header comes first; the Breakpoints section follows it.
    expect(document.body.textContent!.indexOf('How new design work starts.')).toBeLessThan(
      document.body.textContent!.indexOf('Breakpoints'),
    );
  });

  it('puts a refused include toggle back and says why', async () => {
    const view = await mount(renderSettings, (id) => {
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: { breakpoints: [1440] } };
      throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' });
    });
    await view.pressStarting('Always include my default breakpoints', 'switch');
    expect(view.text()).toContain('Your Home is offline.');
    const toggle = (await view.page.getAllByRole('switch')).find((candidate) =>
      candidate.name?.startsWith('Always include my default breakpoints'));
    expect(toggle?.state?.checked).toBe(false);
  });

  it('offers Retry when the preference cannot be read', async () => {
    let reads = 0;
    const view = await mount(renderSettings, (id) => {
      if (id !== DESIGN_ACTION_IDS.settings) throw new Error(id);
      reads += 1;
      if (reads === 1) throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' });
      return { preferences: {} };
    });
    expect(view.text()).toContain('Your Home is offline.');
    await view.press('Retry');
    expect(reads).toBe(2);
    expect(view.text()).toContain('Default breakpoint widths');
  });
});

describe('Design Home (native)', () => {
  const catalog = (id: string, input: Record<string, unknown>) => {
    if (id === 'artifact.list')
      return input.kind === DESIGN_WORK_ARTIFACT_KIND_V1
        ? list([
            header('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing', {
              projectKey: 'web',
            }),
            header('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch'),
          ])
        : list([
            {
              ...header(
                'northstar',
                DESIGN_SYSTEM_ARTIFACT_KIND_V1,
                'Northstar',
              ),
              sharedWithTeamScope: { teamId: 'team' },
            },
          ]);
    if (id === 'projects.list')
      return {
        coverage: 'complete',
        truncated: false,
        items: [
          {
            serverId: 'home',
            rootPath: '/tmp/landing',
            machineId: 'machine',
            workspaceAddress: {
              serverId: 'home',
              workspaceId: 'checkout',
              machineId: 'machine',
              rootPath: '/tmp/landing',
            },
            projectKey: { serverId: 'home', id: 'checkout' },
            project: { serverId: 'home', projectKey: 'web' },
            hidden: false,
            pinned: false,
            listed: true,
            reachable: true,
            worktrees: [],
          },
        ],
      };
    if (id === DESIGN_ACTION_IDS.create) return { artifactId: 'untitled' };
    if (id === 'artifact.get') {
      if (input.artifactId === 'pricing')
        return artifactDoc('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing', createPricingWork());
      if (input.artifactId === 'northstar')
        return artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', northstar);
      // A packaged Work's bytes reach only the Studio; its card stays quiet.
      throw new PluginError({ code: 'design_content_unavailable', message: 'The Design package could not be opened.' });
    }
    throw new Error(id);
  };
  const northstar = {
    v: 1,
    kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
    designMarkdown: '# Northstar\n## Colour\n- Calm\n## Type\n- Inter',
    provenance: [],
    specimens: [],
    assets: [],
    tokenModes: [
      {
        id: 'light',
        name: 'Light',
        kind: 'light',
        tokens: {
          '--sc-background': '#FAF9F6',
          '--sc-foreground': '#1C2B22',
          '--sc-primary': '#D4F06A',
          '--sc-border': '#E3E1DA',
          '--sc-muted': '#EFEDE6',
          '--sc-radius': '10px',
          '--sc-font-body': '"Instrument Sans", sans-serif',
        },
      },
    ],
  };

  it('draws each Work cover from its stored frames and each system specimen from its stored tokens, reading each record once', async () => {
    const view = await mount(renderHome, catalog);
    // The Work's first three frames, at their viewports, with "{Project} · {n} frames" under its name.
    expect(testIds('design.home.cover.pricing.frame')).toHaveLength(3);
    expect(view.text()).toContain('landing · 4 frames');
    // The system: every colour token as a swatch (not two role dots), its face, the "Aa" and its source.
    expect(testIds('design.home.cover.northstar.swatch.')).toHaveLength(5);
    expect(document.querySelector('[data-testid="design.home.cover.northstar.face"]')?.textContent).toBe('Instrument Sans');
    expect(view.text()).toContain('Aa');
    expect(view.text()).toContain('7 tokens · from DESIGN.md');
    // A Work this page cannot draw keeps its card, named as before.
    expect(view.text()).toContain('Not linked to a Project');
    const reads = () => view.calls.filter((call) => call.id === 'artifact.get').map((call) => (call.input as { artifactId: string }).artifactId).sort();
    expect(reads()).toEqual(['northstar', 'pricing', 'scratch']);
    await view.pressStarting('Design systems', 'radio');
    await view.pressStarting('All', 'radio');
    expect(reads()).toEqual(['northstar', 'pricing', 'scratch']);
  });

  it('lists Works and Design systems from the host Artifact listing and names a linked Project by its folder', async () => {
    const view = await mount(renderHome, catalog);
    expect(
      view.calls
        .filter((call) => call.id === 'artifact.list')
        .map((call) => (call.input as { kind: string }).kind)
        .sort(),
    ).toEqual(
      [DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1].sort(),
    );
    expect(view.text()).toContain('Pricing');
    expect(view.text()).toContain('Northstar');
    expect(view.text()).toContain('landing');
    expect(view.text()).not.toContain('/tmp/landing');
    expect(view.text()).not.toContain('web');
  });

  it('opens a Work in the Studio canvas and a Design system in its Soul preview through openSurface', async () => {
    const view = await mount(renderHome, catalog);
    await view.pressStarting('Pricing');
    await view.pressStarting('Northstar');
    expect(view.opened).toEqual([
      studio('work/pricing'),
      studio('system/northstar'),
    ]);
  });

  it('New design creates an Untitled Work in one press and opens it in the Studio', async () => {
    const view = await mount(renderHome, catalog);
    await view.press('New design');
    expect(
      view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create),
    ).toEqual([
      { id: DESIGN_ACTION_IDS.create, input: { title: 'Untitled design' } },
    ]);
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('keeps a failed New design on screen with its cause and creates the Work on Retry', async () => {
    let failures = 1;
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.create && failures-- > 0)
        throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' });
      return catalog(id, input);
    });
    await view.press('New design');
    expect(view.text()).toContain('Your Home is offline.');
    expect(view.opened).toEqual([]);
    await view.press('Retry');
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('narrows to Design systems and to Shared with Team through the counted scope chips', async () => {
    const view = await mount(renderHome, catalog);
    // The Grid | List switch is a radio group of its own.
    expect((await view.page.getAllByRole('radio')).map((radio) => radio.name).filter((name) => /\d$/u.test(name ?? ''))).toEqual([
      'All 3',
      'Shared with Team 1',
      'Linked to a Project 1',
      'Design systems 1',
    ]);
    // Folded (a phone, or a page under the host's title) the chips still stand under the search, not behind a funnel.
    for (const stage of document.body.querySelectorAll('[data-testid$=":stage"]')) {
      const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
      if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } }));
    }
    await view.settle();
    expect((await view.page.getAllByRole('radio')).map((radio) => radio.name)).toContain('Shared with Team 1');
    await view.pressStarting('Shared with Team', 'radio');
    expect(view.text()).toContain('Northstar');
    expect(view.text()).not.toContain('Scratch');
  });

  it('offers the first-run invitation and the three starters on an empty Home, each through an existing owner', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.list') return list([]);
      if (id === 'session.input.handoff') return { kind: 'sendResult' };
      return catalog(id, input);
    });
    expect(view.text()).toContain('Design right next to your code');
    expect(view.text()).toContain('Or start from');
    await view.pressStarting('From a Project’s DESIGN.md');
    expect(view.opened).toEqual([studio('import')]);
    await view.pressStarting('Blank canvas');
    expect(view.opened.at(-1)).toEqual(studio('work/untitled'));
    await view.pressStarting('Redesign a live page');
    await view.type('design.home.redesign.url', 'example.com/pricing');
    await view.press('Redesign');
    const handoff = view.calls.find(
      (call) => call.id === 'session.input.handoff',
    );
    expect((handoff?.input as { input: { text: string } }).input.text).toBe(
      'Redesign https://example.com/pricing as frames in a new Design work.',
    );
    expect(view.text()).toContain('Sent to your Session.');
  });
});

describe('Project Design tab (native)', () => {
  const source = {
    id: 'landing-source',
    revision: 3,
    name: '/tmp/happier/landing',
    audience: [],
    createdByAccountId: 'person',
    designBreakpoints: [1440, 390],
    attachments: [
      {
        purpose: 'design_system',
        ref: { kind: 'design_system', artifactId: 'northstar' },
        revision: { kind: 'published', bodyVersion: 2 },
      },
    ],
  };
  const system = {
    v: 1,
    kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
    designMarkdown: '# Northstar',
    provenance: [],
    specimens: [],
    assets: [],
    tokenModes: [
      {
        id: 'light',
        name: 'Light',
        kind: 'light',
        tokens: {
          '--sc-background': '#FAF9F6',
          '--sc-foreground': '#222222',
          '--sc-primary': 'oklch(0.7 0.1 120)',
        },
      },
    ],
  };
  const target = {
    kind: 'project',
    projectKey: 'landing',
    source: { serverId: 'home', source },
    checkout: {
      serverId: 'home',
      id: 'checkout',
      machineId: 'machine',
      rootPath: '/tmp/happier/landing',
      createdAtMs: 1,
    },
  } as unknown as SurfaceContext['target'];
  const LAUNCH = {
    project: {
      projectKey: 'landing',
      name: 'landing',
      sourceId: 'landing-source',
      checkout: {
        serverId: 'home',
        workspaceId: 'checkout',
        machineId: 'machine',
        rootPath: '/tmp/happier/landing',
      },
    },
  };
  const respond =
    (
      overrides: Partial<
        Record<string, (input: Record<string, unknown>) => unknown>
      > = {},
    ): Respond =>
    (id, input) => {
      const override = overrides[id];
      if (override) return override(input);
      if (id === DESIGN_ACTION_IDS.settings)
        return { preferences: { breakpoints: [1024] } };
      if (id === 'projects.sources.read')
        return { ok: true, source, canManage: true };
      if (id === 'artifact.get')
        return {
          artifact: {
            artifactId: 'northstar',
            header: {
              kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
              title: 'Northstar',
            },
            body: JSON.stringify(system),
            ownerAccountId: 'person',
            access: 'owner',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 2 },
          },
        };
      if (id === 'artifact.list')
        return list([header('hero', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hero')]);
      if (id === DESIGN_ACTION_IDS.create) return { artifactId: 'untitled' };
      throw new Error(id);
    };

  it('summarizes the attached system with its specimen, every paintable swatch and its source files, read at the published revision', async () => {
    const view = await mount(renderProject, respond(), { target });
    expect(view.text()).toContain('Northstar');
    expect(view.text()).toContain('3 tokens');
    // Every token a native view can paint (the oklch primary is left out, never guessed at).
    expect(testIds('design.project.specimen.swatch.')).toHaveLength(2);
    expect(document.querySelector('[data-testid="design.project.specimen"]')?.textContent).toContain('Aa');
    expect(document.querySelector('[data-testid="design.project.files"]')?.textContent).toContain('DESIGN.md · 1 section');
    expect(document.querySelector('[data-testid="design.project.files"]')?.textContent).toContain('tokens.css · 3 tokens');
    expect(
      view.calls.find((call) => call.id === 'artifact.get')?.input,
    ).toMatchObject({
      artifactId: 'northstar',
      projectSourceId: 'landing-source',
      revision: { bodyVersion: 2 },
    });
    expect(
      view.calls.find((call) => call.id === 'artifact.list')?.input,
    ).toMatchObject({
      kind: DESIGN_WORK_ARTIFACT_KIND_V1,
      projectKey: 'landing',
    });
  });

  it('marks each breakpoint with its device and draws a linked Work with its cover and frame count', async () => {
    const view = await mount(
      renderProject,
      respond({
        'projects.sources.read': () => ({ ok: true, source: { ...source, designBreakpoints: [1440, 768, 390] }, canManage: true }),
        'artifact.get': (input) =>
          input.artifactId === 'hero'
            ? artifactDoc('hero', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hero', createPricingWork())
            : artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', system),
      }),
      { target },
    );
    expect(testIds('design.project.breakpoint.1440.')).toEqual(['design.project.breakpoint.1440.desktop']);
    expect(testIds('design.project.breakpoint.768.')).toEqual(['design.project.breakpoint.768.tablet']);
    expect(testIds('design.project.breakpoint.390.')).toEqual(['design.project.breakpoint.390.phone']);
    expect(testIds('design.project.work.hero.cover.frame')).toHaveLength(3);
    expect(view.text()).toContain('Canvas · 4 frames');
    expect(view.calls.filter((call) => call.id === 'artifact.get' && (call.input as { artifactId: string }).artifactId === 'hero')).toHaveLength(1);
  });

  it('opens the Soul preview, the system flows and linked Works in the Studio with the Project’s short name', async () => {
    const view = await mount(renderProject, respond(), { target });
    await view.press('Open preview');
    await view.press('Change');
    await view.press('Re-extract');
    await view.pressStarting('Hero');
    expect(view.opened).toEqual([
      studio('system/northstar', LAUNCH),
      studio('project/registry', LAUNCH),
      studio('project/create-repo', LAUNCH),
      studio('work/hero', LAUNCH),
    ]);
    // An attached system's card owns its source actions; the band does not repeat them.
    expect(await view.page.queryByRole('button', { name: 'Add from registry' })).toBeUndefined();
  });

  it('Refresh from repo re-reads a repo-made system’s checkout once and opens the save flow only when the repo changed', async () => {
    const repoSystem = {
      ...system,
      provenance: [{ source: 'workspace:home/checkout', revision: 'rev-saved', attributes: ['color'] }],
    };
    let extracted = 'rev-saved';
    const view = await mount(
      renderProject,
      respond({
        'artifact.get': () => ({
          artifact: {
            artifactId: 'northstar',
            header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Northstar' },
            body: JSON.stringify(repoSystem),
            ownerAccountId: 'person', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 2 },
          },
        }),
        [DESIGN_ACTION_IDS.extract]: () => ({ evidenceRef: 'e', completeness: 'complete', evidence: { revision: extracted } }),
      }),
      { target },
    );
    // A repo-made system refreshes from its repo instead of a generic Re-extract.
    expect(await view.page.queryByRole('button', { name: 'Re-extract' })).toBeUndefined();
    await view.press('Refresh from repo');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.extract)).toEqual([{
      id: DESIGN_ACTION_IDS.extract,
      input: { kind: 'repo', checkout: { projectKey: 'landing', workspace: LAUNCH.project.checkout } },
    }]);
    expect(view.text()).toContain('Already matches the repo.');
    expect(view.opened).toEqual([]);
    extracted = 'rev-new';
    await view.press('Refresh from repo');
    expect(view.opened).toEqual([studio('project/create-repo', LAUNCH)]);
  });

  it('says why Refresh from repo could not read the checkout', async () => {
    const repoSystem = { ...system, provenance: [{ source: 'workspace:home/checkout', revision: 'r', attributes: [] }] };
    const view = await mount(
      renderProject,
      respond({
        'artifact.get': () => ({
          artifact: {
            artifactId: 'northstar', header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Northstar' },
            body: JSON.stringify(repoSystem), ownerAccountId: 'person', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 2 },
          },
        }),
        [DESIGN_ACTION_IDS.extract]: () => {
          throw new PluginError({ code: 'design_source_unavailable', message: 'Open this Project on a Machine with the selected checkout.' });
        },
      }),
      { target },
    );
    await view.press('Refresh from repo');
    expect(view.text()).toContain('Open this Project on a Machine with the selected checkout.');
    expect(view.opened).toEqual([]);
  });

  it('New work creates an Untitled Work linked to the Project and opens it in the Studio', async () => {
    const view = await mount(renderProject, respond(), { target });
    await view.press('New work');
    expect(
      view.calls.find((call) => call.id === DESIGN_ACTION_IDS.create)?.input,
    ).toEqual({
      title: 'Untitled design',
      projectKey: 'landing',
      projectSourceId: 'landing-source',
    });
    expect(view.opened).toEqual([studio('work/untitled', LAUNCH)]);
  });

  it('edits the Project breakpoints against the read revision and saves the personal include preference once', async () => {
    const view = await mount(
      renderProject,
      respond({
        'projects.sources.update': (input) => ({
          ok: true,
          source: {
            ...source,
            revision: 4,
            designBreakpoints: (input.patch as { designBreakpoints: number[] })
              .designBreakpoints,
          },
        }),
        [DESIGN_ACTION_IDS.updateSettings]: () => ({
          preferences: {
            breakpoints: [1024],
            alwaysIncludePersonalBreakpoints: true,
          },
        }),
      }),
      { target },
    );
    await view.type('design.project.breakpoint.width', '768');
    await view.press('Add a width');
    expect(
      view.calls.find((call) => call.id === 'projects.sources.update')?.input,
    ).toEqual({
      serverId: 'home',
      sourceId: 'landing-source',
      expectedRevision: 3,
      patch: { designBreakpoints: [1440, 768, 390] },
    });
    await view.pressStarting('Always include my personal breakpoints', 'switch');
    expect(
      view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.updateSettings),
    ).toEqual([
      {
        id: DESIGN_ACTION_IDS.updateSettings,
        input: { alwaysIncludePersonalBreakpoints: true },
      },
    ]);
  });

  it('invites a first design system when none is attached, extracting from the repo when the Project has a checkout', async () => {
    const view = await mount(
      renderProject,
      respond({
        'projects.sources.read': () => ({
          ok: true,
          source: { ...source, attachments: [] },
          canManage: true,
        }),
      }),
      { target },
    );
    expect(view.text()).toContain('Give agents in landing a sense of taste');
    await view.press('Extract from repo');
    await view.press('Add from registry');
    expect(view.opened).toEqual([
      studio('project/create-repo', LAUNCH),
      studio('project/registry-add', LAUNCH),
    ]);
  });
});
