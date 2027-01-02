// @vitest-environment jsdom
/**
 * Design's native pages through the real plugin-ui host boundary: every read and write is a host Action, and every
 * Studio opening is one `openSurface` to the hosted `design-studio` page with its route and, from a Project, its facts.
 */
import { act, cloneElement, useState, type ReactElement } from 'react';
import type { PluginAccountActionContext, ProjectSourceV1 } from '@happier-dev/plugin-sdk/actions';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest, isRecord, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import {
  ArtifactActionInputSchemasV1,
  DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  DESIGN_WORK_ARTIFACT_KIND_V1,
} from '@happier-dev/plugin-sdk/resources';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { PluginUiActionFailureV1, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { PluginUiHostPresentationScope, PluginUiSurfaceNoticeContext, type PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { designActions } from '../../actions/designActions.js';
import { designBlockActions, DESIGN_BLOCK_ACTION_IDS } from '../../actions/designBlockActions.js';
import { readOpenedDesignBreakpoints } from '../../actions/designWorkBreakpoints.js';
import { designWorkDocument } from '../../artifacts/designWorkCreation.js';
import { DesignWorkV1Schema } from '../../artifacts/designWorkV1.js';
import { designViewports } from '../editor/designWorkProjection.js';
import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../../artifacts/designPackageV1.js';
import { extractDesignEvidence } from '../../sources/extractDesignEvidence.js';
import { mountDesignPageFixture } from '../../testkit/mountDesignPageFixture.js';
import { createPricingWork } from '../../testkit/pricingWork.js';
import { DESIGN_STUDIO_ID } from '../designPage.js';
import { readDesignStudioRoute } from '../designStudioRoutes.js';
import * as designCatalog from './designCatalog.js';
import { renderSurface as renderHome } from './DesignHomeSurface.js';
import { renderSurface as renderProject } from './ProjectDesignSurface.js';
import german from '../../i18n/de.json';
import french from '../../i18n/fr.json';
import { renderSurface as renderSettings } from './DesignSettingsSurface.js';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Call = Readonly<{ id: string; input: unknown }>;
type Opened = Readonly<{ view: unknown; input?: JsonValue; subPath?: string }>;
type Respond = (id: string, input: Record<string, unknown>) => unknown;

async function reopenedStarterWidths(calls: readonly Call[]) {
  const values = calls.find(call => call.id === DESIGN_ACTION_IDS.create)?.input as Record<string, unknown> | undefined;
  const document = designWorkDocument({
    title: 'Untitled design',
    projectSourceId: typeof values?.projectSourceId === 'string' ? values.projectSourceId : undefined,
    work: DesignWorkV1Schema.parse(values?.work),
  });
  const work = DesignWorkV1Schema.parse(JSON.parse(document.snapshot));
  const projection = await readOpenedDesignBreakpoints({ artifact: { provenance: document.filing ?? undefined }, work }, {
    readPreferences: async () => ({ breakpoints: [833] }),
    readProjectBreakpoints: async id => id === 'landing-source' ? [1111] : undefined,
  });
  return designViewports(work, projection).map(viewport => viewport.width);
}

const mounted: PluginUiTestkit[] = [];
// The browser's viewport observer is a platform boundary jsdom lacks: by default every observed row is on screen.
// The tests about first demand replace it with one that reports rows only when the page scrolls to them.
beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  });
});
afterEach(async () => {
  for (const page of mounted.splice(0)) await act(async () => page.dispose());
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function mount(
  surface: typeof renderHome,
  respond: Respond,
  surfaceContext: Partial<SurfaceContext> = {},
  launchInput?: JsonValue,
  selectActionInput?: NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['selectActionInput'],
  presentActionFailure?: NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['presentActionFailure'],
  onOpenSurface?: (subPath: string | undefined) => void,
) {
  const calls: Call[] = [];
  const opened: Opened[] = [];
  const openedResources: unknown[] = [];
  const sideChats: unknown[] = [];
  let page: PluginUiTestkit | undefined;
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'design', mountNonce: 'design-mount' },
      authorPlugin: { id: 'happier.design', version: '0.0.0' },
      surface,
      ...(launchInput === undefined ? {} : { launchInput }),
      surfaceContext: createSurfaceContextFixture({
        colorScheme: 'light',
        accountScope: { serverId: 'home', accountId: 'person' },
        ...surfaceContext,
      } as Partial<SurfaceContext>),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        ...(selectActionInput ? { selectActionInput } : {}),
        ...(presentActionFailure ? { presentActionFailure } : {}),
        executeAction: async ({ action, input }) => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push({ id, input });
          const asked = (input ?? {}) as Record<string, unknown>;
          const answer = await respond(id, asked) as JsonValue;
          // A page of the list names Projects only when asked to; a read of named documents always does.
          return id === 'artifact.list' && !asked.includeFiling && !asked.artifactIds && isRecord(answer) && Array.isArray(answer.items)
            ? { ...answer, items: answer.items.map(item => {
              if (!isRecord(item)) return item;
              const { filing: _filing, ...row } = item;
              return row;
            }) } as JsonValue : answer;
        },
        openResource: ({ resource }) => { openedResources.push(resource); },
        openSurface: ({ view, input, subPath }) => {
          onOpenSurface?.(subPath);
          opened.push({
            // A bare local id reaches the host bound to this plugin.
            view: typeof view === 'string' ? view : view.pluginId === 'happier.design' ? view.localId : view,
            ...(input === undefined ? {} : { input }),
            ...(subPath === undefined ? {} : { subPath }),
          });
        },
        openSideChat: ({ request }) => {
          sideChats.push(request);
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
  // Report a desktop width to Home's folder split and each Collection stage the way the platform's layout pass does;
  // the rail and the cards draw after it.
  for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]')) {
    const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
    if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } } }));
  }
  await settle();
  return {
    page: page!,
    calls,
    opened,
    openedResources,
    sideChats,
    settle,
    text: () => document.body.textContent ?? '',
    press: async (name: string) => {
      const target = await page!.getByRole('button', { name });
      await act(async () => page!.press(target));
      await settle();
    },
    /** Press the first control of this role whose accessible name starts with `prefix` (a card adds its facts). */
    pressStarting: async (prefix: string, role: 'button' | 'menuitem' | 'menuitemradio' | 'radio' | 'switch' = 'button') => {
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

/** A page the App keeps mounted while another tab is shown. */
function keptTab(render: typeof renderHome) {
  let show = (_active: boolean) => {};
  function Tab(props: Readonly<{ context: Parameters<typeof renderHome>[0] }>) {
    const [active, setActive] = useState(true);
    show = setActive;
    return render({ ...props.context, activity: { active } });
  }
  const surface: typeof renderHome = (context) => <Tab context={context} />;
  return { surface, present: (active: boolean) => show(active) };
}

const studio = (subPath: string, input?: JsonValue): Opened => ({
  view: DESIGN_STUDIO_ID,
  ...(input === undefined ? {} : { input }),
  subPath,
});
const list = (items: readonly unknown[]) => ({ items });
/** An `artifact.folders.list` answer: the person's folder tree and where each asked-for Artifact is filed. */
const folderList = (
  items: readonly (readonly [id: string, name: string, parentId: string | null])[],
  placements: readonly (readonly [artifactId: string, folderId: string | null])[],
  revision = 4,
) => ({
  status: 'ready',
  items: items.map(([id, name, parentId]) => ({ id, name, parentId })),
  revision,
  coverage: 'complete',
  nextCursor: null,
  placements: placements.map(([artifactId, folderId]) => ({ artifactId, folderId })),
});
const header = (
  artifactId: string,
  kind: string,
  title: string,
  extra: Record<string, unknown> = {},
  filing: Record<string, unknown> = {},
) => ({ artifactId, header: { kind, title, ...extra }, filing, seq: 1, updatedAt: Date.now() });

/** What `artifact.get` returns for a Work saved as a Design package: a reference to its bytes. */
const packagedBody = { blobId: '00000000-0000-4000-8000-000000000000', mime: DESIGN_PACKAGE_MIME_V1, sizeBytes: 2048, sha256: '0'.repeat(64) };
const artifactDoc = (artifactId: string, kind: string, title: string, body: unknown, bodyVersion = 1) => ({
  artifact: {
    artifactId,
    header: { kind, title },
    body: body === packagedBody ? body : JSON.stringify(body),
    ownerAccountId: 'person',
    access: 'owner',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    revision: { headerVersion: 1, bodyVersion },
  },
});
const redesignUrl = () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
  '[data-testid="design.home.redesign.url"] input, input[data-testid="design.home.redesign.url"], [data-testid="design.home.redesign.url"] textarea, textarea[data-testid="design.home.redesign.url"]',
)!;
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

  it("reads in the App's language, a refused save included", async () => {
    const view = await mount(renderSettings, (id) => {
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: { breakpoints: [1440] } };
      throw new Error(id);
    }, { locale: 'de', translations: german });
    expect(view.text()).toContain('Standardbreiten für Breakpoints');
    expect(view.text()).toContain('Umgestalten öffnet einen neuen Session-Entwurf.');
    await view.commit('design.settings.breakpoints', '1440, 1440');
    expect(view.text()).toContain('Gib unterschiedliche positive ganze Zahlen als Breiten ein.');
    expect(view.text()).not.toMatch(/New design work|Default breakpoint|Redesign|Choose Session/);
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
    // Header and section scroll together, in the host's page column.
    let scroller = header as HTMLElement | null;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    expect(scroller?.textContent).toContain('Breakpoints');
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

  it('says a refused read, save and listing in the host’s words, on every page of its own', async () => {
    const present = ({ failure }: { failure: { errorCode: string } }) => ({
      reason: `Host words for ${failure.errorCode}.`, nextStep: null, technicalDetails: [],
    });
    const refuse = () => { throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' }); };
    const settings = await mount(renderSettings, (id) => id === DESIGN_ACTION_IDS.settings ? { preferences: {} } : refuse(),
      {}, undefined, undefined, present);
    await settings.pressStarting('Always include my default breakpoints', 'switch');
    expect(settings.text()).toContain('Host words for home_unreachable.');
    for (const surface of [renderSettings, renderHome]) {
      const view = await mount(surface, refuse, {}, undefined, undefined, present);
      expect(view.text()).toContain('Host words for home_unreachable.');
      expect(view.text()).not.toContain('Your Home is offline.');
    }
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

  it('says a read failure once when the refusal carries only its code', async () => {
    const view = await mount(renderSettings, (id) => {
      if (id !== DESIGN_ACTION_IDS.settings) throw new Error(id);
      throw new PluginError({ code: 'plugin_action_machine_required' });
    });
    expect(view.text().split('Design preferences are unavailable').length - 1).toBe(1);
    expect(view.text()).not.toContain('plugin_action_machine_required');
  });
});

describe('Design Home (native)', () => {
  const catalog = (id: string, input: Record<string, unknown>) => {
    if (id === 'artifact.list')
      return input.kind === DESIGN_WORK_ARTIFACT_KIND_V1
        ? list([
            header('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing', {}, {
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
              sharedWithTeamScope: 'team',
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
    // No folders yet: every design is unfiled.
    if (id === 'artifact.folders.list') return folderList([], (input.artifactIds as string[]).map((artifactId) => [artifactId, null]));
    if (id === 'artifact.get') {
      if (input.artifactId === 'pricing')
        return artifactDoc('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing', createPricingWork());
      if (input.artifactId === 'northstar')
        return artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', northstar);
      // This fixture does not install a carrier for Scratch's package.
      if (input.artifactId === 'scratch')
        return artifactDoc('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch', packagedBody);
      return { artifact: null };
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

  it('groups designs by the listed owner and filters them without requesting another listing', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id !== 'artifact.list') return catalog(id, input);
      if (input.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
        return list([{ ...header('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar'),
          owner: { kind: 'team', teamId: 'design-team' }, ownerDisplayName: 'Studio', access: 'view' }]);
      }
      return list([
        { ...header('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing'),
          owner: { kind: 'account', accountId: 'person' }, access: 'owner' },
        { ...header('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch'),
          owner: { kind: 'account', accountId: 'designer' }, access: 'view', sharedWithTeamScope: 'team' },
      ]);
    });
    expect(view.text()).toMatch(/Yours.*Pricing.*From Studio.*Northstar.*Shared with you.*Scratch/s);
    const listingCalls = () => view.calls.filter((call) => call.id === 'artifact.list');
    expect(listingCalls()).toHaveLength(2);
    await view.pressStarting('Filter by owner');
    await view.pressStarting('From Studio', 'radio');
    expect(view.text()).toContain('Northstar');
    expect(view.text()).not.toContain('Pricing');
    expect(view.text()).not.toContain('Scratch');
    await view.type('design.home.search', 'pricing');
    expect(view.text()).toContain('No matching designs');
    await view.type('design.home.search', '');
    expect(view.text()).toContain('Northstar');
    await view.pressStarting('Filter by owner');
    await view.pressStarting('All owners', 'radio');
    expect(view.text()).toMatch(/Yours.*Pricing.*From Studio.*Northstar.*Shared with you.*Scratch/s);
    expect(listingCalls()).toHaveLength(2);
  });

  it('shows more Home designs, then reloads on return without native signal composition', async () => {
    const nativeAny = vi.spyOn(AbortSignal, 'any').mockImplementation(() => {
      throw new Error('AbortSignal.any is unavailable on this device');
    });
    onTestFinished(() => { nativeAny.mockRestore(); });
    const tab = keptTab(renderHome);
    const view = await mount(tab.surface, (id, input) => {
      if (id !== 'artifact.list' || input.kind !== DESIGN_WORK_ARTIFACT_KIND_V1) return catalog(id, input);
      return input.cursor === 'next-works'
        ? list([header('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch')])
        : { ...list([header('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing')]), nextCursor: 'next-works' };
    });
    expect(view.text()).toContain('Pricing');
    expect(view.text()).not.toContain('Scratch');
    await view.press('Show more');
    expect(view.text()).toContain('Pricing');
    expect(view.text()).toContain('Scratch');
    expect(await view.page.queryByRole('button', { name: 'Show more' })).toBeUndefined();
    expect(view.calls.filter(call => call.id === 'artifact.list')).toHaveLength(3);
    act(() => tab.present(false));
    act(() => tab.present(true));
    await view.settle();
    expect(view.text()).toContain('Pricing');
    expect(view.text()).not.toContain('Scratch');
    expect(view.calls.filter(call => call.id === 'artifact.list')).toHaveLength(5);
  });

  it('says nothing about the Project of a design it can only view', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id !== 'artifact.list' || input.kind !== DESIGN_WORK_ARTIFACT_KIND_V1) return catalog(id, input);
      const { filing: _filing, ...shared } = header('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch');
      return list([{ ...shared, access: 'view' }]);
    });
    expect(view.text()).toContain('Scratch');
    expect(view.text()).not.toContain('Not linked to a Project');
    expect(view.text()).not.toContain('Linked to a Project, 1');
  });

  it('draws each Work cover from its stored frames and each system specimen from its stored tokens, reading each record once', async () => {
    const view = await mount(renderHome, catalog);
    // The Work's first three frames, at their viewports, with "{Project} · {n} frames" under its name.
    expect(testIds('design.home.cover.pricing.frame')).toHaveLength(3);
    expect(view.text()).toContain('landing · 4 frames');
    // The system: every colour token as a swatch (not two role dots), the "Aa", and its face in the line under its name.
    expect(testIds('design.home.cover.northstar.swatch.')).toHaveLength(5);
    expect(view.text()).toContain('Aa');
    expect(view.text()).toContain('Design system · 7 tokens · Instrument Sans');
    // A Work this page cannot draw keeps its card, named as before.
    expect(view.text()).toContain('Not linked to a Project');
    const reads = () => view.calls.filter((call) => call.id === 'artifact.get').map((call) => (call.input as { artifactId: string }).artifactId).sort();
    expect(reads()).toEqual(['northstar', 'pricing', 'scratch']);
    await view.pressStarting('Design systems', 'radio');
    await view.pressStarting('All', 'radio');
    expect(reads()).toEqual(['northstar', 'pricing', 'scratch']);
  });

  function withCoverBinary(render: typeof renderHome, read: NonNullable<PluginUiDataClient['artifactBinary']>['read'],
    cover?: Pick<NonNullable<PluginUiDataClient['artifactBinary']>, 'readDesignCover' | 'saveDesignCover'>): typeof renderHome {
    const unused = () => { throw new Error('This fixture only reads Artifact packages.'); };
    const dataClient: PluginUiDataClient = {
      artifactBinary: { read, releaseRead: async () => {}, withStagedUpload: unused, ...cover },
      collection: unused, openCollectionQuery: unused, watchAccountData: unused,
      get accountKv() { return unused(); },
    };
    return context => cloneElement(render(context) as unknown as ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient }) as ReturnType<typeof renderHome>;
  }

  const photoAsset = createDesignPackageAssetV1('image/png', Uint8Array.from(atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZQAAAAASUVORK5CYII=',
  ), char => char.charCodeAt(0)));
  const systemPackage = encodeDesignPackageV1({ snapshot: JSON.stringify(northstar), assets: [] });
  const picturePackage = (alt: string) => {
    const work = createPricingWork();
    const first = work.frames['pricing-page']!;
    return encodeDesignPackageV1({ assets: [photoAsset], snapshot: JSON.stringify({
      ...work, assets: [photoAsset.assetId], frames: { ...work.frames, 'pricing-page': {
        ...first, layerTree: { roots: ['photo'], nodes: { photo: {
          kind: 'element', namespace: 'html', tag: 'img', children: [],
          assetId: photoAsset.assetId, attributes: { alt }, styles: {},
        } } },
      } },
    }) });
  };
  const pictureRow = (seq: number) => ({
    ...header('packaged', DESIGN_WORK_ARTIFACT_KIND_V1, 'Packaged pricing'), seq, hasBinaryBody: true,
  });
  const packageReply = (id: string, kind: string, title: string, bytes: Uint8Array, seq: number) => {
    const { artifact } = artifactDoc(id, kind, title, packagedBody, seq);
    return { artifact: { ...artifact, seq, body: {
      ...packagedBody, sha256: computeSha256HexDigest(bytes), sizeBytes: bytes.length,
    } } };
  };

  function coverObjectUrls() {
    let nextUrl = 0;
    const createUrl = vi.fn(() => `blob:design-cover-${++nextUrl}`);
    const revokeUrl = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    });
    return { revokeUrl };
  }

  it('opens the saved Home picture without reading its Work or package', async () => {
    const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => {} });
    coverObjectUrls();
    const bytes = picturePackage('Fallback photo');
    const read = vi.fn(async () => bytes);
    const readDesignCover = vi.fn(async (address: { artifactId: string; bodyVersion: number }) =>
      ({ ...address, jpeg: 'eA==', aspects: [1, 2, 1], frameCount: 4 }));
    try {
      const view = await mount(withCoverBinary(renderHome, read, { readDesignCover }), (id, input) => {
        if (id === 'artifact.list') return list(input.kind === DESIGN_WORK_ARTIFACT_KIND_V1
          ? [{ ...pictureRow(1), bodyVersion: 1 }] : []);
        if (id === 'artifact.get') return packageReply('packaged', DESIGN_WORK_ARTIFACT_KIND_V1, 'Packaged pricing', bytes, 1);
        return catalog(id, input);
      }, { platform: 'web' });
      await view.settle();
      expect(read).not.toHaveBeenCalled();
      expect(view.calls.filter(call => call.id === 'artifact.get')).toHaveLength(0);
      expect(readDesignCover).toHaveBeenCalledWith({ artifactId: 'packaged', bodyVersion: 1 }, expect.anything());
      expect(document.querySelector('img[src="data:image/jpeg;base64,eA=="]')).toBeTruthy();
      await act(async () => view.page.dispose());
    } finally {
      if (originalDecode) Object.defineProperty(HTMLImageElement.prototype, 'decode', originalDecode);
      else Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
    }
  });

  it.each(['edit', 'view'] as const)('draws the missing picture and only an editor saves the strip (%s)', async (access) => {
    coverObjectUrls();
    const decode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => {} });
    const drawImage = vi.fn();
    const raster = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      { fillRect: vi.fn(), drawImage } as unknown as CanvasRenderingContext2D,
    );
    const jpeg = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,eA==');
    const bytes = picturePackage('Fallback photo');
    const read = vi.fn(async () => bytes);
    const readDesignCover = vi.fn(async () => null);
    const saveDesignCover = vi.fn(async () => {});
    const view = await mount(withCoverBinary(renderHome, read, { readDesignCover, saveDesignCover }), (id, input) => {
      if (id === 'artifact.list') return list(input.kind === DESIGN_WORK_ARTIFACT_KIND_V1
        ? [{ ...pictureRow(1), bodyVersion: 1, access }] : []);
      if (id === 'artifact.get') {
        const { artifact } = packageReply('packaged', DESIGN_WORK_ARTIFACT_KIND_V1, 'Packaged pricing', bytes, 1);
        return { artifact: { ...artifact, access } };
      }
      return catalog(id, input);
    }, { platform: 'web' });
    try {
      await view.settle();
      expect(read).toHaveBeenCalledTimes(1);
      expect(readDesignCover).toHaveBeenCalledWith({ artifactId: 'packaged', bodyVersion: 1 }, expect.anything());
      if (access === 'edit') {
        await vi.waitFor(() => expect(saveDesignCover).toHaveBeenCalledWith(expect.objectContaining({
          artifactId: 'packaged', bodyVersion: 1, jpeg: 'eA==', aspects: expect.any(Array), frameCount: 4,
        }), expect.anything()));
        expect(jpeg).toHaveBeenCalledWith('image/jpeg', 0.8);
        expect(drawImage).toHaveBeenCalledTimes(3);
      } else {
        const window = document.defaultView!;
        await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
        expect(saveDesignCover).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => view.page.dispose());
      if (decode) Object.defineProperty(HTMLImageElement.prototype, 'decode', decode);
      else Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
      raster.mockRestore();
      jpeg.mockRestore();
    }
  });

  it('reads all four visible cards, including a packaged Work and System', async () => {
    coverObjectUrls();
    const workPackage = picturePackage('Cover photo');
    const pending = new Map([
      ['northstar', Promise.withResolvers<Uint8Array>()],
      ['packaged', Promise.withResolvers<Uint8Array>()],
    ]);
    const read = vi.fn<NonNullable<PluginUiDataClient['artifactBinary']>['read']>(
      async ({ artifactId }) => pending.get(artifactId)!.promise,
    );
    const view = await mount(withCoverBinary(renderHome, read), (id, input) => {
      if (id === 'artifact.list' && input.kind === DESIGN_WORK_ARTIFACT_KIND_V1) {
        return list([...((catalog(id, input) as ReturnType<typeof list>).items), pictureRow(1)]);
      }
      if (id === 'artifact.get' && input.artifactId === 'northstar') {
        return packageReply('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', systemPackage, 1);
      }
      if (id === 'artifact.get' && input.artifactId === 'packaged') {
        return packageReply('packaged', DESIGN_WORK_ARTIFACT_KIND_V1, 'Packaged pricing', workPackage, 1);
      }
      if (id === 'artifact.get' && input.artifactId === 'scratch') {
        return artifactDoc('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch', createPricingWork());
      }
      return catalog(id, input);
    });
    expect(view.calls.filter(call => call.id === 'artifact.get')
      .map(call => (call.input as { artifactId: string }).artifactId).sort())
      .toEqual(['northstar', 'packaged', 'pricing', 'scratch']);
    expect(read.mock.calls.map(([address]) => address.artifactId).sort()).toEqual(['northstar', 'packaged']);
    await act(async () => {
      pending.get('northstar')!.resolve(systemPackage);
      pending.get('packaged')!.resolve(workPackage);
    });
    await view.settle();
    expect(view.text()).toContain('Design system · 7 tokens · Instrument Sans');
    expect(document.querySelector('[data-testid="design.home.cover.packaged.frame"] .dpc-host')
      ?.shadowRoot?.querySelector('img[alt="Cover photo"]')).toBeTruthy();
    await view.pressStarting('Packaged pricing');
    expect(view.opened).toEqual([studio('work/packaged')]);
  });

  it('draws a packaged picture in the browser Home list on first view and once after a save', async () => {
    const observed = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      private target?: Element;
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { this.target = target; observed.set(target, this.callback); }
      disconnect() { if (this.target) observed.delete(this.target); }
    });
    const { revokeUrl } = coverObjectUrls();
    let version = 1;
    let bytes = picturePackage('Before save');
    const read = vi.fn(async () => bytes);
    const tab = keptTab(withCoverBinary(renderHome, read));
    const view = await mount(tab.surface, (id, input) => {
      if (id === 'artifact.list') return list(input.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? [pictureRow(version)] : []);
      if (id === 'artifact.get') return packageReply('packaged', DESIGN_WORK_ARTIFACT_KIND_V1, 'Packaged pricing', bytes, version);
      return catalog(id, input);
    }, { platform: 'web' });
    await view.pressStarting('List', 'radio');
    const show = async (isIntersecting: boolean) => {
      await act(async () => {
        for (const [target, callback] of [...observed]) {
          callback([{ target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
        }
      });
      await view.settle();
    };
    const photo = (alt: string) => document.querySelector('[data-testid="design.home.picture.packaged.frame"] .dpc-host')
      ?.shadowRoot?.querySelector<HTMLImageElement>(`img[alt="${alt}"]`);
    const reads = () => view.calls.filter(call => call.id === 'artifact.get');
    await show(false);
    expect(reads()).toHaveLength(0);
    expect(read).not.toHaveBeenCalled();
    await show(true);
    expect(reads()).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
    const before = photo('Before save')?.getAttribute('src');
    expect(before).toMatch(/^blob:design-cover-/);
    await show(false);
    await show(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(photo('Before save')?.getAttribute('src')).toBe(before);
    expect(reads()).toHaveLength(1);
    act(() => tab.present(false));
    version = 2;
    bytes = picturePackage('After save');
    act(() => tab.present(true));
    await view.settle();
    await show(true);
    expect(reads()).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(2);
    expect(photo('Before save')).toBeNull();
    const after = photo('After save')?.getAttribute('src');
    expect(after).toMatch(/^blob:design-cover-/);
    expect(after).not.toBe(before);
    expect(revokeUrl).toHaveBeenCalledWith(before);
    await act(async () => view.page.dispose());
    expect(revokeUrl).toHaveBeenCalledWith(after);
  });

  it('draws a packaged cover when the browser reports hidden and visible together on return', async () => {
    const observed = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      private target?: Element;
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { this.target = target; observed.set(target, this.callback); }
      disconnect() { if (this.target) observed.delete(this.target); }
    });
    coverObjectUrls();
    const bytes = picturePackage('Reopened cover');
    const read = vi.fn(async () => bytes);
    const tab = keptTab(withCoverBinary(renderHome, read));
    const view = await mount(tab.surface, (id, input) => {
      if (id === 'artifact.list') return list(input.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? [pictureRow(1)] : []);
      if (id === 'artifact.get') return packageReply('packaged', DESIGN_WORK_ARTIFACT_KIND_V1, 'Packaged pricing', bytes, 1);
      return catalog(id, input);
    }, { platform: 'web' });
    const card = document.querySelector('[data-testid="design.home.work.packaged:card"]');
    expect(card).not.toBeNull();
    const watcher = [...observed].find(([target]) => card?.contains(target));
    expect(watcher).toBeDefined();
    const [target, report] = watcher!;
    const reads = () => view.calls.filter(call => call.id === 'artifact.get');
    expect(reads()).toHaveLength(0);

    act(() => tab.present(false));
    await view.settle();
    act(() => tab.present(true));
    await view.settle();
    await act(async () => report([
      { target, isIntersecting: false } as IntersectionObserverEntry,
      { target, isIntersecting: true } as IntersectionObserverEntry,
    ], {} as IntersectionObserver));
    await view.settle();

    expect(reads()).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="design.home.cover.packaged.frame"] .dpc-host')
      ?.shadowRoot?.querySelector('img[alt="Reopened cover"]')).toBeTruthy();
  });

  it.each(['grid', 'list'] as const)('shows each cover as its own read ends, redrawing only that design (%s)', async (layout) => {
    const pricing = Promise.withResolvers<unknown>();
    let waiting = false;
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.list') {
        const { items } = catalog(id, input) as ReturnType<typeof list>;
        return list(items.map((item) => {
          const { artifactId } = item as ReturnType<typeof header>;
          return { ...(item as ReturnType<typeof header>), updatedAt: Date.UTC(2026, 0, { pricing: 1, scratch: 2, northstar: 3 }[artifactId]) };
        }));
      }
      if (id === 'artifact.get' && input.artifactId === 'pricing') {
        waiting = true;
        return pricing.promise;
      }
      return catalog(id, input);
    });
    if (layout === 'list') {
      await view.pressStarting('List', 'radio');
    }
    expect(waiting).toBe(true);
    // Another design's slow read holds no cover back.
    expect(view.text()).toContain('Design system · 7 tokens · Instrument Sans');
    expect(view.text()).not.toContain('4 frames');
    // A card paints its cover from its record's modes and a list row writes its record's date each time it is drawn, so
    // what they are asked for names the designs drawn again.
    const drawn = layout === 'grid' ? vi.spyOn(designCatalog, 'designNativeSpecimen') : vi.spyOn(designCatalog, 'designDateLabel');
    onTestFinished(() => drawn.mockRestore());
    await act(async () => pricing.resolve(artifactDoc('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing', createPricingWork())));
    await view.settle();
    expect(view.text()).toContain('4 frames');
    expect(drawn).toHaveBeenCalled();
    const own = layout === 'grid' ? createPricingWork().themeModes : Date.UTC(2026, 0, 1);
    for (const [fact] of drawn.mock.calls) expect(fact).toEqual(own);
  });

  it.each(['light', 'dark'] as const)('keeps two editable Work covers across the phone catalog in %s', async (colorScheme) => {
    const view = await mount(renderHome, catalog, { colorScheme });
    const card = (id: string) => document.querySelector<HTMLElement>(`[data-testid="design.home.work.${id}:card"]`)!;
    // The existing desktop readable measure stays intact when the folder rail sits beside the catalog.
    expect(Number.parseFloat(card('pricing').style.width)).toBeGreaterThanOrEqual(220);
    // The host's layout event reaches the real Collection geometry; catalog data alone cannot prove phone density.
    for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]')) {
      const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
      if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }));
    }
    await view.settle();
    const pricing = card('pricing');
    const scratch = card('scratch');
    expect(pricing).not.toBeNull();
    expect(scratch).not.toBeNull();
    expect(pricing.parentElement).toBe(scratch.parentElement);
    expect(Number.parseFloat(pricing.style.width)).toBeGreaterThan(0);
    expect(Number.parseFloat(pricing.style.width)).toBeLessThan(195);
    await view.pressStarting('Pricing');
    expect(view.opened).toEqual([studio('work/pricing')]);
  });

  it('draws a Work cover live from its own markup and tokens on web, and as its token lines on a phone', async () => {
    await mount(renderHome, catalog, { colorScheme: 'dark' });
    const live = [...document.querySelectorAll('[data-testid="design.home.cover.pricing.frame"] .dpc-host')];
    expect(live).toHaveLength(3);
    // The first frame's own headline, drawn from the Work's markup (testkit/pricingWork.ts).
    expect(live[0]?.shadowRoot?.textContent).toContain('Plans that grow with your agents');
    for (const host of live) {
      // Studio's white paper whatever the reader's appearance, and a press on the picture reaches the card.
      const frame = host.closest<HTMLElement>('[data-testid="design.home.cover.pricing.frame"]')!;
      expect(getComputedStyle(frame).backgroundColor).toBe('rgb(255, 255, 255)');
      expect(host.closest('[inert]')).not.toBeNull();
    }
    for (const page of mounted.splice(0)) await act(async () => page.dispose());
    document.body.replaceChildren();
    await mount(renderHome, catalog, { platform: 'ios' });
    expect(testIds('design.home.cover.pricing.frame')).toHaveLength(3);
    expect(document.querySelector('[data-testid="design.home.cover.pricing.frame"] .dpc-host')).toBeNull();
  });

  it('reads and draws only the records whose cards come into view, asking again only for one that could not be read', async () => {
    // The browser's visibility observer is the platform boundary: a card reports in view when the page scrolls to it.
    const observed = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      readonly targets: Element[] = [];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { this.targets.push(target); observed.set(target, this.callback); }
      unobserve(target: Element) { observed.delete(target); }
      disconnect() { for (const target of this.targets.splice(0)) observed.delete(target); }
      takeRecords() { return []; }
    });
    try {
      let reachable = false;
      const view = await mount(renderHome, (id, input) => {
        if (id === 'artifact.get' && input.artifactId === 'pricing' && !reachable)
          throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' });
        return catalog(id, input);
      });
      const reads = () => view.calls.filter((call) => call.id === 'artifact.get').map((call) => (call.input as { artifactId: string }).artifactId);
      const show = async (testId: string, isIntersecting: boolean) => {
        const card = document.querySelector(`[data-testid="${testId}"]`);
        await act(async () => {
          for (const [target, callback] of [...observed])
            if (card?.contains(target)) callback([{ target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
        });
        await view.settle();
      };
      expect(view.text()).toContain('Scratch');
      expect(reads()).toEqual([]);
      await show('design.home.work.pricing:card', false);
      expect(reads()).toEqual([]);
      await show('design.home.work.pricing:card', true);
      expect(reads()).toEqual(['pricing']);
      expect(testIds('design.home.cover.pricing.frame')).toEqual([]);
      // The Home is back: the card asks once more when the page scrolls to it again.
      reachable = true;
      await show('design.home.work.pricing:card', false);
      await show('design.home.work.pricing:card', true);
      expect(reads()).toEqual(['pricing', 'pricing']);
      expect(document.querySelectorAll('[data-testid="design.home.cover.pricing.frame"] .dpc-host')).toHaveLength(3);
      // A design this page cannot draw was read all the same, so it is never asked for again.
      for (const inView of [true, false, true]) await show('design.home.work.scratch:card', inView);
      expect(reads()).toEqual(['pricing', 'pricing', 'scratch']);
      // List keeps each record's own facts, under the same rule.
      await view.pressStarting('List', 'radio');
      expect(reads()).toEqual(['pricing', 'pricing', 'scratch']);
      await show('design.home.system.northstar', true);
      expect(reads()).toEqual(['pricing', 'pricing', 'scratch', 'northstar']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retains a pending cover when search temporarily hides a catalog member', async () => {
    const observed = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      readonly targets: Element[] = [];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { this.targets.push(target); observed.set(target, this.callback); }
      unobserve(target: Element) { observed.delete(target); }
      disconnect() { for (const target of this.targets.splice(0)) observed.delete(target); }
      takeRecords() { return []; }
    });
    try {
      const scratch = Promise.withResolvers<unknown>();
      const view = await mount(renderHome, (id, input) => {
        // The first read of Scratch is still in flight when a search hides it.
        if (id === 'artifact.get' && input.artifactId === 'scratch') return scratch.promise;
        return catalog(id, input);
      });
      const reads = () => view.calls.filter((call) => call.id === 'artifact.get').map((call) => (call.input as { artifactId: string }).artifactId);
      const show = async (testId: string) => {
        const card = document.querySelector(`[data-testid="${testId}"]`);
        await act(async () => {
          for (const [target, callback] of [...observed])
            if (card?.contains(target)) callback([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
        });
        await view.settle();
      };
      await show('design.home.work.scratch:card');
      expect(reads()).toEqual(['scratch']);
      await view.type('design.home.search', 'pricing');
      await view.settle();
      expect(view.text()).not.toContain('Scratch');
      await act(async () => scratch.resolve(artifactDoc('scratch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Scratch', createPricingWork())));
      await view.type('design.home.search', '');
      await view.settle();
      expect(view.text()).toContain('Scratch');
      expect(reads()).toEqual(['scratch']);
      await show('design.home.work.scratch:card');
      expect(reads()).toEqual(['scratch']);
      expect(testIds('design.home.cover.scratch.frame')).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads each visible cover even when two earlier cover reads are still pending', async () => {
    const pending = new Map<string, ReturnType<typeof Promise.withResolvers<unknown>>>();
    const view = await mount(renderHome, (id, input) => {
      if (id !== 'artifact.get' || pending.size === 2) return catalog(id, input);
      const read = Promise.withResolvers<unknown>();
      pending.set(String(input.artifactId), read);
      return read.promise;
    });
    const reads = () => view.calls.filter((call) => call.id === 'artifact.get')
      .map((call) => (call.input as { artifactId: string }).artifactId).sort();
    expect(reads()).toEqual(['northstar', 'pricing', 'scratch']);
    await act(async () => {
      for (const [artifactId, read] of pending) read.resolve(catalog('artifact.get', { artifactId }));
    });
    await view.settle();
    expect(reads()).toEqual(['northstar', 'pricing', 'scratch']);
    expect(testIds('design.home.cover.pricing.frame')).toHaveLength(3);
    expect(testIds('design.home.cover.northstar.swatch.')).toHaveLength(5);
  });

  it('keeps a cover blank when the saved Work changed between listing and reading', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.list' && input.kind === DESIGN_WORK_ARTIFACT_KIND_V1) {
        return list([{ ...header('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing'), seq: 1 }]);
      }
      if (id === 'artifact.get' && input.artifactId === 'pricing') {
        const { artifact } = artifactDoc('pricing', DESIGN_WORK_ARTIFACT_KIND_V1, 'Pricing', createPricingWork());
        return { artifact: { ...artifact, seq: 2, revision: { headerVersion: 1, bodyVersion: 2 } } };
      }
      return catalog(id, input);
    });
    expect(view.text()).toContain('Pricing');
    expect(testIds('design.home.cover.pricing.frame')).toEqual([]);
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

  it('keeps loading and names no count while the computer is off, until the Home has listed the designs', async () => {
    const offline = { sentence: 'Offline, nothing cached yet', claim: () => () => undefined };
    let list = () => {};
    const listed = new Promise<void>((resolve) => { list = resolve; });
    const view = await mount((context) => (
      <PluginUiSurfaceNoticeContext.Provider value={offline}>{renderHome(context)}</PluginUiSurfaceNoticeContext.Provider>
    ), async (id, input) => { await listed; return catalog(id, input); });
    expect(view.text()).not.toContain(offline.sentence);
    expect(view.text()).toMatch(/All designs(?!\d)/u);
    await act(async () => { list(); await listed; });
    await vi.waitFor(() => expect(view.text()).toContain('Pricing'));
    expect(view.text()).not.toContain(offline.sentence);
  });

  it('lists a design made in another tab when the person comes back to this one', async () => {
    const tab = keptTab(renderHome);
    let titles = ['Pricing'];
    const view = await mount(tab.surface, (id, input) => id !== 'artifact.list' ? catalog(id, input)
      : input.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? list(titles.map(title => header(title.toLowerCase(), DESIGN_WORK_ARTIFACT_KIND_V1, title))) : list([]));
    expect(view.text()).toContain('Pricing');
    act(() => tab.present(false));
    titles = ['Launch', 'Pricing'];
    await view.settle();
    expect(view.text()).not.toContain('Launch');
    act(() => tab.present(true));
    await view.settle();
    expect(view.text()).toContain('Launch');
  });

  /** The shortcut to the person's own components is one of Home's rarer places, behind "More". */
  const openComponents = async (view: Awaited<ReturnType<typeof mount>>) => {
    await view.press('More');
    await view.pressStarting('Components', 'menuitem');
  };
  const offersComponents = async (view: Awaited<ReturnType<typeof mount>>) => {
    if (await view.page.queryByRole('button', { name: 'More' }) === undefined) return false;
    await view.press('More');
    const offered = await view.page.queryByRole('menuitem', { name: 'Components' }) !== undefined;
    await view.press('More');
    return offered;
  };

  it('opens the marked personal Components from Home and ignores a Team namesake', async () => {
    const personal = { ...header('personal', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'My saved components', { designPersonalLibrary: true }), access: 'owner' };
    const team = { ...header('team-library', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'My saved components', { designPersonalLibrary: true }),
      access: 'owner', owner: { kind: 'team', teamId: 'launch-team' } };
    let failed = true;
    const view = await mount(renderHome, (id, input) => {
      if (id !== 'artifact.list' || input.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) return catalog(id, input);
      if (failed) throw new Error('Systems unavailable');
      return list([team, personal]);
    });
    expect(await offersComponents(view)).toBe(false);
    failed = false;
    await view.press('Try again');
    await openComponents(view);
    expect(view.opened).toEqual([studio('system/personal', { systemTab: 'components' })]);
    expect(view.calls.some(call => call.id === 'artifact.create')).toBe(false);

    const teamOnly = await mount(renderHome, (id, input) => id === 'artifact.list' && input.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1
      ? list([team]) : catalog(id, input));
    expect(await offersComponents(teamOnly)).toBe(false);
  });

  it.each([
    ['in no Project', {}, true],
    ['in a Project', { projectKey: 'web' }, false],
    ["in a place the list can't tell", undefined, false],
  ] as const)('takes a marked library %s for the personal one: %#', async (_where, filing, personal) => {
    const library = { ...header('personal', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'My saved components', { designPersonalLibrary: true }), access: 'owner', filing };
    const view = await mount(renderHome, (id, input) => id === 'artifact.list' && input.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1
      ? list([library]) : catalog(id, input));
    expect(await offersComponents(view)).toBe(personal);
  });

  it('reopens the older personal Components shortcut after returning to Home', async () => {
    const tab = keptTab(renderHome);
    const team = { ...header('team-library', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Personal library'),
      access: 'owner', owner: { kind: 'team', teamId: 'launch-team' } };
    const personal = { ...header('personal', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'My saved components', { designPersonalLibrary: true }),
      access: 'owner', owner: { kind: 'account', accountId: 'person' } };
    let personalExists = true;
    const view = await mount(tab.surface, (id, input) => {
      if (id !== 'artifact.list') return catalog(id, input);
      if (Array.isArray(input.artifactIds)) return list(personalExists && input.artifactIds.includes('personal') ? [personal] : []);
      if (input.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) return catalog(id, input);
      if (input.cursor === 'older-systems') return list(personalExists ? [personal] : []);
      return { ...list([team]), nextCursor: 'older-systems' };
    }, {}, undefined, undefined, undefined, () => tab.present(false));
    expect(await offersComponents(view)).toBe(false);
    await view.press('Show more');
    await openComponents(view);
    act(() => tab.present(true));
    await view.settle();
    await openComponents(view);
    expect(view.opened).toEqual([
      studio('system/personal', { systemTab: 'components' }),
      studio('system/personal', { systemTab: 'components' }),
    ]);

    act(() => tab.present(true));
    await view.settle();
    await view.press('Show more');
    expect(document.querySelectorAll('[data-testid="design.home.system.personal:card"]')).toHaveLength(1);

    await openComponents(view);
    personalExists = false;
    act(() => tab.present(true));
    await view.settle();
    expect(await offersComponents(view)).toBe(false);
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

  it('opens copies of a Work and a System from their Home row actions', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.duplicate) {
        return { artifactId: input.title === 'Pricing copy' ? 'pricing-copy' : 'northstar-copy' };
      }
      return catalog(id, input);
    }, {}, undefined, () => ({ kind: 'artifactOwner', owner: null, label: 'Yours' }));
    await view.press('Pricing actions');
    await view.pressStarting('Copy to', 'menuitem');
    await view.press('Northstar actions');
    await view.pressStarting('Copy to', 'menuitem');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.duplicate).map((call) => call.input)).toEqual([
      { ref: { serverId: 'home', artifactId: 'pricing' }, title: 'Pricing copy', destination: 'personal' },
      { ref: { serverId: 'home', artifactId: 'northstar' }, title: 'Northstar copy', destination: 'personal' },
    ]);
    expect(view.opened).toEqual([studio('work/pricing-copy'), studio('system/northstar-copy')]);
  });

  it('creates a Work for the selected Team and copies there through one existing Design Action', async () => {
    const owner = { kind: 'team' as const, teamId: 'launch-team' };
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.duplicate) return { artifactId: 'pricing-copy' };
      return catalog(id, input);
    }, {}, undefined, ({ request }) => {
      expect(request).toMatchObject({ hostAction: { action: 'artifact.create', projection: 'artifactOwner' } });
      return { kind: 'artifactOwner', owner, label: 'Launch Team' };
    });
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Owner');
    expect(view.text()).toContain('Launch Team');
    await view.press('Create design');
    await view.press('Pricing actions');
    await view.pressStarting('Copy to', 'menuitem');
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.create || call.id === DESIGN_ACTION_IDS.duplicate)).toMatchObject([
      { id: DESIGN_ACTION_IDS.create, input: { owner } },
      { id: DESIGN_ACTION_IDS.duplicate, input: { ref: { serverId: 'home', artifactId: 'pricing' }, owner } },
    ]);
    expect(view.opened).toEqual([studio('work/untitled'), studio('work/pricing-copy')]);
  });

  it('carries the post text from Social’s Design visual into the Studio, whichever design it opens', async () => {
    const draft = { socialDraft: { text: 'Lumen 1.43 ships today.', draftId: 'draft-1', network: 'instagram' },
      project: { projectKey: 'launch', name: 'Launch project', sourceId: 'launch-source',
        checkout: { serverId: 'home', workspaceId: 'launch-checkout', machineId: 'machine', rootPath: '/work/launch' } } };
    const view = await mount(renderHome, catalog, {}, draft);
    await view.pressStarting('Pricing');
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.press('Create design');
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.create)).toMatchObject([{
      input: { work: { viewports: [{ id: 'social-instagram-portrait', width: 1080, height: 1350 }] } },
    }]);
    expect(view.opened).toEqual([studio('work/pricing', draft), studio('work/untitled', draft)]);

    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Square carousel', 'radio');
    await view.press('Create design');
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.create).at(-1)).toMatchObject({
      input: { work: { viewports: [{ id: 'social-carousel-square', width: 1080, height: 1080 }] } },
    });
  });

  it.each([{ text: 'Lumen 1.43 ships today.' }, {}])('starts a visual for a post in a post’s size, not as a screen (%j)', async socialDraft => {
    const view = await mount(renderHome, catalog, {}, { socialDraft });
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    expect(view.text()).toContain('X and LinkedIn');
    await view.press('Create design');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toMatchObject([{
      input: { work: { viewports: [{ id: 'social-landscape-post', width: 1600, height: 900 }] } },
    }]);
  });

  it('New design starts a blank design at once, with every other way to start beside it', async () => {
    const view = await mount(renderHome, catalog);
    await view.press('More ways to start');
    expect((await view.page.getAllByRole('menuitem')).length).toBe(7);
    await view.press('More ways to start');
    await view.press('New design');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toEqual([]);
    await view.press('Create design');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.create)).toMatchObject([{
      id: DESIGN_ACTION_IDS.create,
      input: { title: 'Untitled design', work: {
        roots: ['page-1'],
        nodes: { 'page-1': { children: ['frame-1'] } },
        frames: { 'frame-1': { layerTree: { roots: [] } } },
      } },
    }]);
    expect(await reopenedStarterWidths(view.calls)).toEqual([833]);
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('chooses a nested folder in the shared picker and keeps the choice when reopening and cancelling', async () => {
    const choose = vi.fn<NonNullable<Parameters<typeof mount>[4]>>()
      .mockResolvedValueOnce({ kind: 'artifactFolder', folderId: 'social' })
      .mockResolvedValueOnce({ kind: 'cancelled' });
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.folders.list') return folderList([['launches', 'Launches', null], ['social', 'Social', 'launches']], [], 5);
      if (id === 'artifact.folder.set') return { status: 'updated', revision: 6 };
      return catalog(id, input);
    }, {}, undefined, choose);
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Open Graph', 'radio');
    await view.pressStarting('Folder');
    expect(choose).toHaveBeenNthCalledWith(1, expect.objectContaining({ request: {
      hostAction: { action: 'artifact.folder.set', projection: 'artifactFolder' }, folderId: null,
    } }));
    expect(view.text()).toContain('Launches / Social');
    await view.pressStarting('Folder');
    expect(choose).toHaveBeenNthCalledWith(2, expect.objectContaining({ request: expect.objectContaining({ folderId: 'social' }) }));
    expect(view.text()).toContain('Launches / Social');
    expect((await view.page.getAllByRole('radio')).find(radio => radio.name?.startsWith('Open Graph'))).toMatchObject({ state: { checked: true } });
    expect(view.calls.some(call => call.id === DESIGN_ACTION_IDS.create)).toBe(false);
    await view.press('Create design');
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.create || call.id === 'artifact.folder.set')).toMatchObject([
      { id: DESIGN_ACTION_IDS.create, input: { title: 'Untitled design' } },
      { id: 'artifact.folder.set', input: { artifactId: 'untitled', expectedRevision: 5, folderId: 'social' } },
    ]);
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('files a new design in the folder the person has open', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.folders.list') return folderList([['launches', 'Launches', null]], [], 5);
      if (id === 'artifact.folder.set') return { status: 'updated', revision: 6 };
      return catalog(id, input);
    });
    await view.pressStarting('Open folder Launches');
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.press('Create design');
    expect(view.calls.filter(call => call.id === 'artifact.folder.set').map(call => call.input)).toEqual([
      { artifactId: 'untitled', expectedRevision: 5, folderId: 'launches' },
    ]);
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('leaves the new design unfiled when None is chosen again', async () => {
    const choose = vi.fn<NonNullable<Parameters<typeof mount>[4]>>()
      .mockResolvedValueOnce({ kind: 'artifactFolder', folderId: 'launches' })
      .mockResolvedValueOnce({ kind: 'artifactFolder', folderId: null });
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.folders.list') return folderList([['launches', 'Launches', null]], [], 5);
      if (id === 'artifact.folder.set') return { status: 'updated', revision: 6 };
      return catalog(id, input);
    }, {}, undefined, choose);
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Folder');
    await view.pressStarting('Folder');
    await view.press('Create design');
    expect(view.calls.filter(call => call.id === 'artifact.folder.set')).toEqual([]);
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('keeps the phone create sheet when the shared picker is cancelled', async () => {
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: ({ content, onRequestClose }: Parameters<PluginUiPresentationHost['renderPopover']>[0]) =>
        content({ requestClose: onRequestClose, maxHeight: 600 }),
      renderIcon: ({ name }: { name: string }) => <span data-glyph={name} />,
      useModalCardPhoneSheet: () => true,
    };
    const view = await mount((context) => (
      <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)} presentationHost={presentationHost}>
        {renderHome(context)}
      </PluginUiHostPresentationScope>
    ), catalog, {}, undefined, () => ({ kind: 'cancelled' }));
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Folder');
    expect(view.text()).toContain('Create a design');
    await view.press('Create design');
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('files in a folder returned by the picker even if its display name could not be read', async () => {
    let listUnavailable = false;
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.folders.list') return listUnavailable ? { status: 'unavailable', reason: 'catalog_unavailable' } : folderList([], [], 6);
      if (id === 'artifact.folder.set') return { status: 'updated', revision: 7 };
      return catalog(id, input);
    }, {}, undefined, () => {
      listUnavailable = true;
      return { kind: 'artifactFolder', folderId: 'new-folder' };
    });
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Folder');
    expect(view.text()).toContain('Chosen');
    listUnavailable = false;
    await view.press('Create design');
    expect(view.calls.find(call => call.id === 'artifact.folder.set')?.input).toEqual(
      { artifactId: 'untitled', expectedRevision: 6, folderId: 'new-folder' });
  });

  it('preserves the create sheet when the shared folder picker fails', async () => {
    const view = await mount(renderHome, catalog, {}, undefined, () => {
      throw new PluginError({ code: 'catalog_unavailable', message: 'Your folders could not be read.' });
    });
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Folder');
    expect(view.text()).toContain('Your folders could not be read.');
    await view.press('Create design');
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('keeps New design waiting for approval without reopening or retrying', async () => {
    const execute = vi.fn(async (id: string, input: unknown) => {
      expect(id).toBe('artifact.create');
      expect(ArtifactActionInputSchemasV1['artifact.create'].parse(input).header).toMatchObject({
        kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Untitled design',
      });
      return { kind: 'approval_request_created', artifactId: 'design-approval', actionId: id };
    });
    const context = {
      accountScope: { serverId: 'home', accountId: 'person' },
      signal: new AbortController().signal,
      services: { actions: { execute } },
    } as unknown as PluginAccountActionContext;
    const view = await mount(renderHome, (id, input) => id === DESIGN_ACTION_IDS.create
      ? designActions[DESIGN_ACTION_IDS.create].run(input as JsonValue, context)
      : catalog(id, input));
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.press('Create design');
    expect(view.text()).toContain('Approve the request to finish creating your design.');
    expect(view.text()).not.toContain('Retry');
    expect(view.opened).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed New design on screen with its cause and creates the Work on Retry', async () => {
    let failures = 1;
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.create && failures-- > 0)
        throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' });
      return catalog(id, input);
    });
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.press('Create design');
    expect(view.text()).toContain('Your Home is offline.');
    expect(view.opened).toEqual([]);
    await view.press('Retry');
    expect(view.opened).toEqual([studio('work/untitled')]);
  });

  it('reopens the created Home design on Retry without creating or filing again', async () => {
    const attempts: (string | undefined)[] = [];
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.folders.list') return folderList([['launches', 'Launches', null]], [], 9);
      if (id === 'artifact.folder.set') return { status: 'updated', revision: 10 };
      return catalog(id, input);
    }, {}, undefined, () => ({ kind: 'artifactFolder', folderId: 'launches' }), undefined, subPath => {
      attempts.push(subPath);
      if (attempts.length === 1) throw new Error('Studio is unavailable.');
    });
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.pressStarting('Folder');
    await view.press('Create design');
    await view.press('Retry');
    expect(view.opened).toEqual([studio('work/untitled')]);
    expect(attempts).toEqual(['work/untitled', 'work/untitled']);
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(1);
    expect(view.calls.filter(call => call.id === 'artifact.folder.set')).toHaveLength(1);
  });

  it('narrows to Design systems and to Shared with Team through the scope chips', async () => {
    const view = await mount(renderHome, catalog);
    // The Grid | List switch is a radio group of its own.
    expect((await view.page.getAllByRole('radio')).map((radio) => radio.name).filter((name) => name !== 'Grid' && name !== 'List')).toEqual([
      // Each says what a press brings.
      'All, 3',
      'Design systems, 1',
      'Shared with Team, 1',
      'Linked to a Project, 1',
    ]);
    // Folded (a phone, or a page under the host's title) the chips still stand under the search, not behind a funnel.
    for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]')) {
      const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
      if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } }));
    }
    await view.settle();
    expect((await view.page.getAllByRole('radio')).map((radio) => radio.name)).toContain('Shared with Team, 1');
    await view.pressStarting('Shared with Team', 'radio');
    expect(view.text()).toContain('Northstar');
    expect(view.text()).not.toContain('Scratch');
  });

  /** Report a phone's width to the catalog, the way the platform's layout pass does. */
  const fold = async (view: Awaited<ReturnType<typeof mount>>) => {
    for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]')) {
      const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
      if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } }));
    }
    await view.settle();
  };
  const order = () => testIds('design.home.')
    .filter((id) => /^design\.home\.(work|system)\.[a-z]+$/u.test(id)).map((id) => id.split('.').at(-1));

  const searchField = () => document.querySelector<HTMLInputElement>('[data-testid="design.home.search"]');
  const shownOnPage = (node: Element | null) => {
    for (let at = node as HTMLElement | null; at; at = at.parentElement) if (getComputedStyle(at).display === 'none') return false;
    return node !== null;
  };

  it('opens with its purpose, an open search field and the order and layout in view', async () => {
    const view = await mount(renderHome, catalog);
    expect(view.text()).toContain('Works and Design systems from every Project and Team you’re in.');
    // The page says its name once: in its header, not again on the toolbar.
    expect([...document.querySelectorAll('[role="heading"]')].filter((heading) => heading.textContent === 'Design')).toHaveLength(1);
    expect(shownOnPage(searchField())).toBe(true);
    expect(await view.page.queryByRole('button', { name: 'Search designs' })).toBeUndefined();
    expect(await view.page.queryByRole('button', { name: 'Sort designs: Recently edited' })).toBeDefined();
    expect(await view.page.queryByRole('radio', { name: 'List' })).toBeDefined();
    await view.press('More');
    expect((await view.page.getAllByRole('menuitem')).map((item) => item.name)).toEqual(['New folder']);
  });

  it('keeps search, order, layout, New folder and every starter in reach on a narrow page', async () => {
    const edited: Record<string, number> = { pricing: 1, scratch: 3, northstar: 2 };
    const view = await mount(renderHome, (id, input) => {
      const answer = catalog(id, input);
      return id === 'artifact.list'
        ? list((answer as { items: { artifactId: string }[] }).items.map((item) => ({ ...item, updatedAt: edited[item.artifactId] })))
        : answer;
    });
    await fold(view);
    // The narrow page keeps its words for the designs: no purpose line, and one round "+" for every start.
    expect(view.text()).not.toContain('Works and Design systems from every');
    expect(shownOnPage(searchField())).toBe(true);
    expect(await view.page.queryByRole('button', { name: 'More ways to start' })).toBeUndefined();
    expect(order()).toEqual(['scratch', 'northstar', 'pricing']);
    await view.press('Sort designs: Recently edited');
    await view.pressStarting('Name', 'menuitemradio');
    expect(order()).toEqual(['northstar', 'pricing', 'scratch']);
    expect(document.querySelector('[data-testid="design.home.work.pricing:card"]')).not.toBeNull();
    await view.pressStarting('List', 'radio');
    expect(document.querySelector('[data-testid="design.home.work.pricing:card"]')).toBeNull();
    await view.press('More');
    expect((await view.page.getAllByRole('menuitem')).map((item) => item.name)).toEqual(['New folder']);
    await view.press('More');
    await view.press('New design');
    expect((await view.page.getAllByRole('menuitem')).length).toBe(7);
  });

  it('opens New design on a phone as the shared sheet, titled, and leaves the page’s other menus anchored', async () => {
    const opened: Parameters<PluginUiPresentationHost['renderPopover']>[0][] = [];
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: (input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => {
        opened.push(input);
        return input.content({ requestClose: input.onRequestClose, maxHeight: 600 });
      },
      renderIcon: ({ name }: { name: string }) => <span data-glyph={name} />,
      useModalCardPhoneSheet: () => true,
    };
    const view = await mount((context) => (
      <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)} presentationHost={presentationHost}>
        {renderHome(context)}
      </PluginUiHostPresentationScope>
    ), catalog);
    await fold(view);
    await view.press('More');
    expect(opened.at(-1)?.sheet).toBeUndefined();
    await view.press('More');
    await view.press('New design');
    const { sheet, menu } = opened.at(-1)!;
    expect(sheet).toEqual({ title: 'New design' });
    // The same starters in three parted groups, each with its glyph and its line.
    expect(menu?.groups?.map((group) => group.items.map((item) => item.label))).toEqual([
      ['Blank', 'Redesign a live page', 'Import from Figma'],
      ['Import DESIGN.md', 'Extract a design system', 'Browse design systems'],
      ['Import assets'],
    ]);
    expect(menu?.groups?.flatMap((group) => group.items).every((item) => item.icon && item.subtitle)).toBe(true);
    await view.pressStarting('Blank', 'menuitem');
    expect(view.text()).toContain('Create a design');
  });

  it('says why a design could not be made in the host’s words for its typed refusal', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.create) throw new PluginError({ code: 'target_unavailable' });
      return catalog(id, input);
    }, {}, undefined, undefined, ({ failure }) => ({
      reason: `Host words for ${failure.errorCode}.`, nextStep: 'What to do next.', technicalDetails: [],
    }));
    await view.press('More ways to start');
    await view.pressStarting('Blank', 'menuitem');
    await view.press('Create design');
    expect(view.text()).toContain('Host words for target_unavailable.');
    expect(view.text()).toContain('What to do next.');
    expect(view.text()).not.toContain('Design work could not be created.');
  });

  it('offers the first-run invitation and the three starters on an empty Home, each through an existing owner', async () => {
    const view = await mount(renderHome, (id, input) => {
      if (id === 'artifact.list') return list([]);
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
      // The runner's receipt for a configured handoff that composes into a new Session draft.
      if (id === 'session.input.handoff') return { kind: 'authoringResult', result: { kind: 'opened', draftId: 'draft-1', destination: 'newSession' } };
      return catalog(id, input);
    });
    expect(view.text()).toContain('Design right next to your code');
    expect(view.text()).toContain('Start from');
    await view.pressStarting('Import DESIGN.md');
    expect(view.opened).toEqual([studio('import')]);
    await view.pressStarting('Blank');
    await view.press('Create design');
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
    expect(testIds('design.home.redesign.')).toEqual([]);
    await view.pressStarting('Redesign a live page');
    expect(redesignUrl().value).toBe('');
  });

  it.each([
    [{ status: 'accepted', localId: 'redesign' }, 'Sent to your Session.'],
    [{ status: 'failed', localId: 'redesign', code: 'session_input_turn_failed' }, 'Sent to your Session.'],
    [{ status: 'held', localId: 'redesign', code: 'autonomous_check_in' }, 'Waiting in your Session.'],
    [{ status: 'failed', localId: 'redesign', code: 'resume_failed', admissionResult: { status: 'accepted', localId: 'redesign' } },
      'Waiting in your Session; it could not resume.'],
  ] as const)('reports an admitted Redesign in its sheet and opens that Session from it: %s', async (receipt, outcome) => {
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
      if (id === 'session.input.handoff')
        return { kind: 'sendResult', session: { serverId: 'home', sessionId: 'launch-posts' }, result: receipt };
      return catalog(id, input);
    });
    await view.press('More ways to start');
    await view.pressStarting('Redesign a live page', 'menuitem');
    await view.type('design.home.redesign.url', 'acme.dev/pricing');
    await view.press('Redesign');
    expect(document.querySelector('[data-testid="design.home.redesign.outcome"]')?.textContent).toBe(outcome);
    await view.press('Open Session');
    expect(view.sideChats).toEqual([{ kind: 'existing', serverId: 'home', sessionId: 'launch-posts' }]);
  });

  it.each([
    ['a refused message', { kind: 'sendResult', session: { serverId: 'home', sessionId: 'launch-posts' },
      result: { status: 'rejected', code: 'session_input_target_unavailable' } }, 'This Session could not accept the request.'],
    ['an unknown admission', { kind: 'sendResult', session: { serverId: 'home', sessionId: 'launch-posts' },
      result: { status: 'outcomeUnknown', localId: 'redesign', code: 'session_input_outcome_unknown' } },
      'Delivery could not be confirmed. Check your Session before retrying.'],
    // A sendResult without its message receipt is not a send.
    ['a receipt the handoff schema refuses', { kind: 'sendResult', session: { serverId: 'home', sessionId: 'launch-posts' } },
      'The request could not be sent.'],
    // The New Session composer could not open: the host that asked has retired.
    ['a draft the composer could not open', { kind: 'authoringResult', result: { kind: 'stale', reason: 'host_retired' } },
      'A new Session could not be opened for this request.'],
  ] as const)('says a Redesign was not delivered for %s, and offers no Session', async (_case, receipt, outcome) => {
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
      if (id === 'session.input.handoff') return receipt;
      return catalog(id, input);
    });
    await view.press('More ways to start');
    await view.pressStarting('Redesign a live page', 'menuitem');
    await view.type('design.home.redesign.url', 'acme.dev/pricing');
    await view.press('Redesign');
    expect(document.querySelector('[data-testid="design.home.redesign.outcome"]')?.textContent).toBe(outcome);
    expect((await view.page.getAllByRole('button')).some((button) => button.name === 'Open Session')).toBe(false);
    expect(document.querySelector('[data-testid="design.home.redesign.url"] input, input[data-testid="design.home.redesign.url"], [data-testid="design.home.redesign.url"] textarea')).toHaveProperty('value', 'acme.dev/pricing');
  });

  it('keeps the Redesign sheet and its page as they were sent until the answer arrives', async () => {
    const answer = Promise.withResolvers<unknown>();
    const view = await mount(renderHome, (id, input) => {
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
      if (id === 'session.input.handoff') return answer.promise;
      return catalog(id, input);
    });
    await view.press('More ways to start');
    await view.pressStarting('Redesign a live page', 'menuitem');
    await view.type('design.home.redesign.url', 'acme.dev/pricing');
    await view.press('Redesign');
    expect(redesignUrl().disabled || redesignUrl().readOnly).toBe(true);
    await view.press('Close');
    expect(redesignUrl().value).toBe('acme.dev/pricing');
    await act(async () => answer.resolve({ kind: 'cancelled' }));
    await view.settle();
    expect(document.querySelector('[data-testid="design.home.redesign.outcome"]')?.textContent).toBe('Not sent.');
    expect(redesignUrl().value).toBe('acme.dev/pricing');
    await view.press('Close');
    expect(testIds('design.home.redesign.')).toEqual([]);
  });

  describe('your folders', () => {
    const FOLDERS = [
      ['marketing', 'Marketing', null],
      ['launches', 'Launches', 'marketing'],
      ['archive', 'Archive', null],
    ] as const;
    const filed = (id: string, input: Record<string, unknown>) =>
      id === 'artifact.folders.list'
        ? folderList(
            FOLDERS,
            (input.artifactIds as string[]).map((artifactId) => [
              artifactId,
              ({ pricing: 'launches', northstar: 'marketing' } as Record<string, string>)[artifactId] ?? null,
            ]),
          )
        : catalog(id, input);
    const folderReads = (view: Awaited<ReturnType<typeof mount>>) =>
      view.calls
        .filter((call) => call.id === 'artifact.folders.list')
        .map((call) => [...(call.input as { artifactIds: string[] }).artifactIds].sort());
    const textOf = (testID: string) => document.querySelector(`[data-testid="${testID}"]`)?.textContent ?? null;
    const shown = (view: Awaited<ReturnType<typeof mount>>, title: string) =>
      view.page.getAllByRole('button').then((buttons) => buttons.some((button) => button.name?.startsWith(title)));

    it('creates a personal folder through Artifact organization and shows it in the current folder', async () => {
      let created: { id: string; name: string; parentId: string | null; expectedRevision: unknown } | undefined;
      const view = await mount(renderHome, (id, input) => {
        if (id === 'artifact.folders.create') {
          created = {
            id: String(input.id),
            name: String(input.name),
            parentId: typeof input.parentId === 'string' ? input.parentId : null,
            expectedRevision: input.expectedRevision,
          };
          return { status: 'updated', revision: 2 };
        }
        if (id === 'artifact.folders.list' && created)
          return folderList([...FOLDERS, [created.id, created.name, created.parentId]], []);
        return filed(id, input);
      });

      await view.pressStarting('Open folder Marketing');
      await view.press('More');
      await view.pressStarting('New folder', 'menuitem');
      expect(document.activeElement).toBe(document.querySelector('[data-testid="design.home.folder.new.name"]'));
      await view.type('design.home.folder.new.name', 'Brand');
      await act(async () => {
        document.querySelector('[data-testid="design.home.folder.new.name"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await view.settle();

      expect(created).toMatchObject({ name: 'Brand', parentId: 'marketing', expectedRevision: 4 });
      await view.pressStarting('Open folder Brand');
      expect(textOf('design.home.folders.path')).toContain('Brand');
    });

    it('shows phone folders as cards and folds them behind their section label on request', async () => {
      const folders = Array.from({ length: 10 }, (_, index) => [`folder-${index}`, `Folder ${index}`, null] as const);
      const view = await mount(renderHome, (id, input) => id === 'artifact.folders.list'
        ? folderList(folders, ['pricing', 'northstar', 'scratch'].map(id => [id, null]))
        : catalog(id, input));
      for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]')) {
        const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
        if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }));
      }
      await view.settle();
      expect(document.querySelector('[data-testid="design.home.work.pricing:card"]')).not.toBeNull();
      expect(textOf('design.home.folder.folder-9')).toContain('Folder 9');
      expect(await view.page.getByRole('button', { name: 'Folders, 10' })).toBeDefined();
      const disclosure = document.querySelector('[aria-label="Folders, 10"]');
      expect(disclosure?.closest('[role="heading"]')?.getAttribute('aria-level')).toBe('2');
      expect(disclosure?.getAttribute('aria-expanded')).toBe('true');
      expect(disclosure?.textContent).toContain('10');
      await view.press('Folders, 10');
      expect(disclosure?.getAttribute('aria-expanded')).toBe('false');
      expect(textOf('design.home.folder.folder-9')).toBeNull();
      await view.press('Folders, 10');
      await view.pressStarting('Open folder Folder 9');
      expect(textOf('design.home.folders.path')).toContain('Folder 9');
    });

    it.each(['grid', 'list'] as const)('scrolls all phone folders and designs together in %s view', async (presentation) => {
      const folders = Array.from({ length: 10 }, (_, index) => [`folder-${index}`, `Folder ${index}`, null] as const);
      const view = await mount(renderHome, (id, input) => id === 'artifact.folders.list'
        ? folderList(folders, ['pricing', 'northstar', 'scratch'].map(id => [id, null]))
        : catalog(id, input));
      for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]')) {
        const layout = (stage as unknown as { __reactLayoutHandler?: (event: unknown) => void }).__reactLayoutHandler;
        if (layout) act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }));
      }
      if (presentation === 'list') {
        await view.pressStarting('List', 'radio');
      }
      await view.settle();

      const scroller = (element: HTMLElement) => {
        let node: HTMLElement | null = element.parentElement;
        while (node && !['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) node = node.parentElement;
        return node;
      };
      const lastFolder = document.querySelector<HTMLElement>('[data-testid="design.home.folder.folder-9"]')!;
      const pricing = document.querySelector<HTMLElement>('[data-testid="design.home.work.pricing"]')!;
      const toolbar = document.querySelector<HTMLElement>('[data-testid="design.home.new"]')!;
      expect(lastFolder).not.toBeNull();
      expect(pricing).not.toBeNull();
      expect(toolbar).not.toBeNull();
      const page = scroller(pricing);
      expect(page).not.toBeNull();
      expect(scroller(lastFolder)).toBe(page);
      expect(scroller(toolbar)).toBe(page);
      expect(lastFolder.compareDocumentPosition(pricing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await view.pressStarting('Pricing');
      expect(view.opened).toEqual([studio('work/pricing')]);
    });

    it('lays the folder cards out as a wrapping grid of card-sized cells, not one full-width bar per folder', async () => {
      const view = await mount(renderHome, filed);
      const grid = document.querySelector('[data-testid="design.home.folders.grid"]') as unknown as
        { __reactLayoutHandler?: (event: unknown) => void } | null;
      expect(grid?.__reactLayoutHandler).toBeDefined();
      act(() => grid!.__reactLayoutHandler!({ nativeEvent: { layout: { x: 0, y: 0, width: 1080, height: 80 } } }));
      // A cell is the card's parent's parent (Column → testID box → Card); two folders share one row at desktop width.
      const cellWidth = (id: string) => (document.querySelector(`[data-testid="design.home.folder.${id}"]`)
        ?.closest('[data-testid="design.home.folders.cell"]')?.parentElement as HTMLElement | undefined)?.style.width;
      expect(cellWidth('marketing')).toBe('25%');
      expect(cellWidth('archive')).toBe('25%');
      // A phone's content column still holds two compact folder cards side by side (lab home-home-390): the page folds first.
      const layoutOf = (node: Element | null) => (node as unknown as { __reactLayoutHandler?: (event: unknown) => void } | null)?.__reactLayoutHandler;
      for (const stage of document.body.querySelectorAll('[data-testid="design.home.layout"], [data-testid$=":stage"]'))
        act(() => layoutOf(stage)?.({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }));
      await view.settle();
      act(() => layoutOf(document.querySelector('[data-testid="design.home.folders.grid"]'))
        ?.({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 80 } } }));
      expect(cellWidth('marketing')).toBe('50%');
    });

    it('files the listed designs with one placement read: the rail, folder cards first with their counts, and a folder’s own designs', async () => {
      const view = await mount(renderHome, filed);
      // One batched read for every listed design, never one per card.
      expect(folderReads(view)).toEqual([['northstar', 'pricing', 'scratch']]);

      // The rail: All designs with the whole count, then the person's folders, each counting what is filed under it.
      expect(textOf('design.home.folders.all')).toContain('All designs');
      expect(textOf('design.home.folders.all')).toContain('3');
      expect(view.text()).toContain('Your folders');
      expect(textOf('design.home.folders.tree:row:marketing')).toContain('2');
      expect(textOf('design.home.folders.tree:row:launches')).toContain('1');
      expect(textOf('design.home.folders.tree:row:archive')).toContain('0');

      // All designs: the top folders as cards, before the designs, with every design still listed (unfiled included).
      expect(textOf('design.home.folder.marketing')).toContain('2 items');
      expect(textOf('design.home.folder.archive')).toContain('0 items');
      expect(textOf('design.home.folder.launches')).toBeNull();
      const card = document.querySelector('[data-testid="design.home.folder.marketing"]')!;
      const design = document.querySelector('[data-testid="design.home.work.scratch"]')!;
      expect(card.compareDocumentPosition(design) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // VN2: the folder card's title stack must apply the canonical grow/shrink contract (`flex: 1, minWidth: 0`)
      // so long folder names ellipsize cleanly inside 390px phone cards instead of overflowing with `flexShrink: 0`.
      const titleLeaf = [...card.querySelectorAll<HTMLElement>('*')].find(
        (node) => node.childElementCount === 0 && node.textContent === 'Marketing',
      );
      expect(titleLeaf).toBeDefined();
      const titleStack = titleLeaf!.parentElement as HTMLElement;
      const titleStackStyle = window.getComputedStyle(titleStack);
      expect(titleStackStyle.flexShrink).toBe('1');
      expect(titleStackStyle.minWidth).toBe('0px');
      for (const title of ['Pricing', 'Scratch', 'Northstar']) expect(await shown(view, title)).toBe(true);

      // A folder card opens the folder: its path, its own folders as cards, and only the designs filed directly in it.
      await view.pressStarting('Open folder Marketing');
      expect(textOf('design.home.folders.path')).toContain('All designs');
      expect(textOf('design.home.folders.path')).toContain('Marketing');
      expect(textOf('design.home.folder.launches')).toContain('1 item');
      expect(textOf('design.home.folder.marketing')).toBeNull();
      expect(await shown(view, 'Northstar')).toBe(true);
      expect(await shown(view, 'Pricing')).toBe(false);
      expect(await shown(view, 'Scratch')).toBe(false);

      // The rail opens a nested folder; the path goes back to All designs, where the unfiled design is again.
      // A tree row is pressed the way the platform's tree takes a pointer press (the testkit has no tree role).
      const launches = document.querySelector<HTMLElement>('[data-testid="design.home.folders.tree:row:launches"]')!;
      await act(async () => launches.click());
      await view.settle();
      expect(await shown(view, 'Pricing')).toBe(true);
      expect(await shown(view, 'Northstar')).toBe(false);
      expect(textOf('design.home.folders.path')).toContain('Launches');
      const back = await view.page.getByRole('link', { name: 'All designs' });
      await act(async () => view.page.press(back));
      await view.settle();
      for (const title of ['Pricing', 'Scratch', 'Northstar']) expect(await shown(view, title)).toBe(true);

      // Moving between folders reads nothing again.
      expect(folderReads(view)).toHaveLength(1);
    });

    it('refreshes placements in one batch when returning to Home and reads nothing when switching folders', async () => {
      const tab = keptTab(renderHome);
      let folder = 'launches';
      const view = await mount(tab.surface, (id, input) => id === 'artifact.folders.list'
        ? folderList(FOLDERS, [['pricing', folder], ['northstar', 'marketing']])
        : catalog(id, input));
      await view.pressStarting('Open folder Archive');
      expect(await shown(view, 'Pricing')).toBe(false);
      act(() => tab.present(false));
      folder = 'archive';
      await view.settle();
      expect(folderReads(view)).toEqual([['northstar', 'pricing', 'scratch']]);

      act(() => tab.present(true));
      await view.settle();
      expect(await shown(view, 'Pricing')).toBe(true);
      const back = await view.page.getByRole('link', { name: 'All designs' });
      await act(async () => view.page.press(back));
      await view.pressStarting('Open folder Marketing');
      expect(await shown(view, 'Pricing')).toBe(false);
      expect(folderReads(view)).toEqual([
        ['northstar', 'pricing', 'scratch'],
        ['northstar', 'pricing', 'scratch'],
      ]);
    });

    /** Works are listed only when asked again, so their designs reach Home after the design systems'. */
    const worksOnRetry = (respond: Respond): Respond => {
      let failures = 1;
      return (id, input) => {
        if (id === 'artifact.list' && input.kind === DESIGN_WORK_ARTIFACT_KIND_V1 && failures-- > 0)
          throw new PluginError({ code: 'home_unreachable', message: 'Your Home is offline.' });
        return respond(id, input);
      };
    };

    it('asks only for the designs a listing read again brings', async () => {
      const view = await mount(renderHome, worksOnRetry(filed));
      expect(textOf('design.home.folders.all')).toContain('1');
      await view.press('Try again');
      expect(folderReads(view)).toEqual([['northstar'], ['pricing', 'scratch']]);
      expect(textOf('design.home.folders.all')).toContain('3');
    });

    it('keeps view and sort available while the folders cannot be read', async () => {
      const view = await mount(renderHome, (id, input) =>
        id === 'artifact.folders.list' ? { status: 'unavailable', reason: 'catalog_unavailable' } : filed(id, input));
      await fold(view);
      // Nothing to make a folder in, so nothing stands behind "More" either.
      expect(await view.page.queryByRole('button', { name: 'More' })).toBeUndefined();
      await view.press('Sort designs: Recently edited');
      await view.pressStarting('Name', 'menuitemradio');
      expect(order()).toEqual(['northstar', 'pricing', 'scratch']);
    });

    it('keeps every design listed when the folders cannot be read, and reads them again on Try again', async () => {
      let failures = 1;
      const view = await mount(renderHome, (id, input) => {
        if (id === 'artifact.folders.list' && failures-- > 0)
          return { status: 'unavailable', reason: 'catalog_unavailable' };
        return filed(id, input);
      });
      for (const title of ['Pricing', 'Scratch', 'Northstar']) expect(await shown(view, title)).toBe(true);
      expect(view.text()).toContain('Your folders could not be read.');
      expect(textOf('design.home.folder.marketing')).toBeNull();
      await view.press('Try again');
      expect(textOf('design.home.folder.marketing')).toContain('2 items');
      expect(folderReads(view)).toEqual([
        ['northstar', 'pricing', 'scratch'],
        ['northstar', 'pricing', 'scratch'],
      ]);
    });

    it('keeps the folder rail retryable when the placement read of a listing read again fails', async () => {
      let failures = 1;
      const view = await mount(renderHome, worksOnRetry((id, input) =>
        id === 'artifact.folders.list' && (input.artifactIds as string[]).includes('pricing') && failures-- > 0
          ? { status: 'unavailable', reason: 'catalog_unavailable' }
          : filed(id, input)));
      expect(textOf('design.home.folders.tree:row:launches')).toContain('0');
      await view.press('Try again');
      expect(view.text()).toContain('Your folders could not be read.');
      // The already-loaded tree stays visible alongside the retry action.
      expect(textOf('design.home.folders.tree:row:marketing')).toContain('1');
      await view.press('Try again');
      expect(view.text()).not.toContain('Your folders could not be read.');
      expect(textOf('design.home.folders.tree:row:launches')).toContain('1');
      expect(folderReads(view)).toEqual([['northstar'], ['pricing', 'scratch'], ['pricing', 'scratch']]);
    });

    it('reads covers only for currently visible cards: a design a later listing brings waits until the search shows it', async () => {
      const view = await mount(renderHome, worksOnRetry((id, input) => {
        if (id === 'artifact.list' && input.kind === DESIGN_WORK_ARTIFACT_KIND_V1)
          return list([header('hidden-work', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hidden Work')]);
        if (id === 'artifact.get' && input.artifactId === 'hidden-work')
          return artifactDoc('hidden-work', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hidden Work', createPricingWork());
        return filed(id, input);
      }));
      const coverReads = () =>
        view.calls
          .filter((call) => call.id === 'artifact.get')
          .map((call) => (call.input as { artifactId: string }).artifactId);
      await view.type('design.home.search', 'Northstar');
      await view.settle();
      await view.press('Try again');
      // 'Hidden Work' does not match the search, so its cover must not be fetched.
      expect(coverReads()).not.toContain('hidden-work');
      // Clearing search makes 'Hidden Work' visible, triggering exactly one cover read.
      await view.type('design.home.search', '');
      await view.settle();
      expect(coverReads().filter((id) => id === 'hidden-work')).toEqual(['hidden-work']);
    });
  });
});

describe('Project Design tab (native)', () => {
  const source = {
    id: 'landing-source',
    revision: 3,
    name: '/tmp/happier/landing',
    owner: { kind: 'account', accountId: 'person' },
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
  } satisfies ProjectSourceV1;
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
  } satisfies SurfaceContext['target'];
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
      if (id === 'artifact.folders.shared.list') return { folders: [] };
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

  /** Re-extract waits in the attached system's own "…" menu. */
  async function reExtract(view: Awaited<ReturnType<typeof mount>>) {
    const row = document.querySelector('[data-testid="design.project.system"]')!;
    const more = [...row.querySelectorAll<HTMLElement>('[aria-haspopup]')].at(-1)!;
    await act(async () => more.click());
    await view.settle();
    await view.pressStarting('Re-extract', 'menuitem');
  }

  it('reads from the system through widths, components and linked designs to the shared folders', async () => {
    const view = await mount(renderProject, respond(), { target });
    const places = ['Design system', 'Default breakpoints', 'Component library', 'Linked design works', 'In repository', 'Account Works', 'Shared folders']
      .map(title => view.text().indexOf(title));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((left, right) => left - right));
  });

  it('shows the published tokens and the current component library until the Project republishes', async () => {
    const base = respond();
    const library = {
      ...system,
      designMarkdown: '# Northstar\n\n## New guidance',
      tokenModes: [{
        ...system.tokenModes[0]!,
        tokens: { ...system.tokenModes[0]!.tokens, '--sc-accent': '#2B43AA' },
      }],
      blocks: [{
        id: 'notice', title: 'Release notice', revision: 1,
        layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: 'Ready' } } },
      }],
    };
    const view = await mount(renderProject, respond({
      'artifact.get': input => {
        if (input.artifactId !== 'northstar' || input.revision) return base('artifact.get', input);
        const { artifact } = artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', library);
        return { artifact: { ...artifact, revision: { headerVersion: 1, bodyVersion: 3 } } };
      },
    }), { target });
    expect(document.querySelector('[data-testid="design.project.system"]')?.textContent).toContain('3 tokens');
    expect(document.querySelector('[data-testid="design.project.components"]')?.textContent).toContain('Release notice');
    await view.press('Open preview');
    await view.press('Open in Studio');
    expect(view.opened).toEqual([
      studio('system/northstar/landing-source/2', LAUNCH),
      studio('system/northstar', { ...LAUNCH, systemTab: 'components' }),
    ]);

    const republished = {
      ...source, revision: 4, attachments: [{
        ...source.attachments[0]!, revision: { kind: 'published', bodyVersion: 3 },
      }],
    } satisfies ProjectSourceV1;
    await act(async () => view.page.updateSurface(createSurfaceContextFixture({
      colorScheme: 'light', accountScope: { serverId: 'home', accountId: 'person' },
      target: { ...target, source: { serverId: 'home', source: republished } },
    })));
    await view.settle();
    expect(document.querySelector('[data-testid="design.project.system"]')?.textContent).toContain('4 tokens');
    await view.press('Open preview');
    expect(view.opened.at(-1)).toEqual(studio('system/northstar/landing-source/3', LAUNCH));
  });

  it('opens the current Project System package and drops the previous Project’s late picture package', async () => {
    const currentSource = { ...source, id: 'alpine-source', name: '/tmp/happier/alpine', attachments: [{
      ...source.attachments[0]!, ref: { kind: 'design_system', artifactId: 'alpine' },
      revision: { kind: 'published', bodyVersion: 6 },
    }] } satisfies ProjectSourceV1;
    const picture = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
    const packageFor = (id: string, title: string) => encodeDesignPackageV1({
      snapshot: JSON.stringify({
        ...system, assets: [picture.assetId], blocks: [{
          id, title, revision: 1, layerTree: {
            roots: ['picture'], nodes: { picture: {
              kind: 'element', namespace: 'html', tag: 'img', children: [],
              assetId: picture.assetId, attributes: { alt: title }, styles: {},
            } },
          },
        }],
      }),
      assets: [picture],
    });
    const previousPackage = packageFor('northstar-picture', 'Northstar picture');
    const currentPackage = packageFor('alpine-picture', 'Alpine picture');
    const previousRead = Promise.withResolvers<Uint8Array>();
    const previousRevision = { headerVersion: 3, bodyVersion: 2 };
    const currentRevision = { headerVersion: 4, bodyVersion: 6 };
    const read = vi.fn<NonNullable<PluginUiDataClient['artifactBinary']>['read']>(
      async ({ artifactId }) => artifactId === 'northstar' ? previousRead.promise : currentPackage,
    );
    const notNeeded = () => { throw new Error('This Project fixture does not access Account storage.'); };
    const dataClient: PluginUiDataClient = {
      artifactBinary: { read, releaseRead: async () => {}, withStagedUpload: notNeeded },
      collection: notNeeded,
      openCollectionQuery: notNeeded,
      watchAccountData: notNeeded,
      get accountKv() { return notNeeded(); },
    };
    const surface: typeof renderProject = context => {
      const entry = renderProject(context) as unknown as ReactElement<{ dataClient?: PluginUiDataClient }>;
      return cloneElement(entry, { dataClient }) as ReturnType<typeof renderProject>;
    };
    const view = await mount(surface, respond({
      'projects.sources.read': ({ sourceId }) => ({ ok: true, source: sourceId === source.id ? source : currentSource, canManage: true }),
      'artifact.get': ({ artifactId }) => {
        if (artifactId === 'hero') return artifactDoc('hero', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hero', createPricingWork());
        const previous = artifactId === 'northstar';
        const bytes = previous ? previousPackage : currentPackage;
        const { artifact } = artifactDoc(previous ? 'northstar' : 'alpine', DESIGN_SYSTEM_ARTIFACT_KIND_V1,
          previous ? 'Northstar' : 'Alpine', packagedBody);
        return { artifact: { ...artifact, revision: previous ? previousRevision : currentRevision, body: {
          ...packagedBody, sha256: computeSha256HexDigest(bytes), sizeBytes: bytes.length,
        } } };
      },
    }), { target });
    expect(read).toHaveBeenCalledWith({ artifactId: 'northstar', revision: previousRevision }, { signal: expect.any(AbortSignal) });
    const previousSignal = read.mock.calls[0]?.[1]?.signal;
    await act(async () => view.page.updateSurface(createSurfaceContextFixture({
      colorScheme: 'light', accountScope: { serverId: 'home', accountId: 'person' },
      target: { ...target, projectKey: 'alpine', source: { serverId: 'home', source: currentSource } },
    })));
    await view.settle();
    expect(previousSignal?.aborted).toBe(true);
    expect(read).toHaveBeenCalledWith({ artifactId: 'alpine', revision: currentRevision }, { signal: expect.any(AbortSignal) });
    expect(view.calls.filter(call => call.id === 'artifact.get'
      && (call.input as { projectSourceId?: string }).projectSourceId).map(call => call.input)).toEqual([
      { artifactId: 'northstar', projectSourceId: source.id }, { artifactId: 'alpine', projectSourceId: currentSource.id },
    ]);
    await act(async () => previousRead.resolve(previousPackage));
    await view.settle();
    expect(view.text()).toContain('Alpine picture');
    expect(view.text()).not.toContain('Northstar picture');
    await view.press('Open preview');
    expect(view.opened[0]).toMatchObject({ subPath: 'system/alpine/alpine-source/6' });
  });

  it('browses the attached System’s component categories and opens it in Studio without a second library read', async () => {
    const layerTree = {
      roots: ['label'],
      nodes: { label: { kind: 'text', text: 'Start now' } },
    };
    const view = await mount(renderProject, respond({
      'artifact.get': input => input.artifactId === 'northstar'
        ? artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', {
            ...system,
            blocks: [
              { id: 'cta', title: 'Primary action', revision: 3, category: 'Buttons', layerTree,
                parameters: [{ key: 'label', kind: 'text', label: 'Label' }] },
              { id: 'hero', title: 'Feature banner', revision: 2, category: 'Cards', layerTree },
            ],
          }, 2)
        : artifactDoc('hero', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hero', createPricingWork()),
    }), { target });

    const library = document.querySelector('[data-testid="design.project.components"]');
    expect(library?.textContent).toContain('Buttons');
    expect(library?.textContent).toContain('Primary action');
    expect(library?.textContent).toContain('v3 · 1 editable parameter');
    expect(library?.textContent).toContain('Cards');
    expect(library?.textContent).toContain('Feature banner');
    expect(testIds('design.project.components.cta.cover.frame')).toHaveLength(1);
    expect(testIds('design.project.components.hero.cover.frame')).toHaveLength(1);
    expect(view.calls.filter(call => call.id === 'artifact.get'
      && (call.input as { artifactId: string }).artifactId === 'northstar')).toHaveLength(1);
    await view.press('Open in Studio');
    expect(view.opened).toEqual([studio('system/northstar', { ...LAUNCH, systemTab: 'components' })]);
  });

  it('creates a Project shared folder and opens its audience, Artifacts and Share sheet', async () => {
    const folder = { id: 'release-assets', name: 'Release assets', parentId: null,
      projectKey: 'landing', ownerAccountId: 'person', access: 'owner',
      summary: { itemCount: 2, audience: [
        { principal: { kind: 'team', teamId: 'design' }, display: { name: 'Design team' } },
      ] } };
    const created = { ...folder, id: 'client-deliverables', name: 'Client deliverables',
      summary: { itemCount: 0, audience: [] } };
    const folders = [folder];
    const view = await mount(renderProject, respond({
      'artifact.folders.shared.list': () => ({ folders: [...folders] }),
      'artifact.folders.shared.create': input => {
        expect(input).toEqual({ projectKey: 'landing', name: created.name });
        folders.push(created);
        return { id: created.id, name: created.name, parentId: null,
          projectKey: 'landing', ownerAccountId: 'person', access: 'owner' };
      },
      'artifact.list': input => input.sharedFolderId === folder.id ? {
        ...list([
          header('campaign', DESIGN_WORK_ARTIFACT_KIND_V1, 'Campaign draft'),
          header('checklist', 'markdown.v1', 'Release checklist'),
        ]),
        sharedFolder: { id: folder.id, coverage: 'complete' },
      } : list([]),
    }), { target });
    expect(view.text()).toContain('Shared folders');
    expect(view.text()).toContain('2 items');
    await view.press('New shared folder');
    await view.type('design.home.folder.new.name', created.name);
    await view.press('Create folder');
    expect(view.text()).toContain(created.name);
    await view.pressStarting(folder.name);
    expect(view.calls.find(call => call.id === 'artifact.folders.shared.list')?.input).toEqual({ projectKey: 'landing', includeSummary: '1' });
    expect(view.calls.filter(call => call.id === 'artifact.list')
      .map(call => call.input).find(input => typeof input === 'object' && input && 'sharedFolderId' in input))
      .toEqual({ sharedFolderId: folder.id });
    expect(view.text()).toContain('Design team');
    await view.pressStarting('Campaign draft');
    expect(view.opened).toEqual([studio('work/campaign', LAUNCH)]);
    await view.pressStarting('Release checklist');
    await view.press('Share');
    expect(view.openedResources).toEqual([
      { kind: 'artifact', artifactId: 'checklist' },
      { kind: 'artifact_shared_folder', presentation: 'share', folder: { id: folder.id, name: folder.name } },
    ]);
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

  it('draws distinct breakpoint glyphs next to French device labels', async () => {
    const view = await mount(renderProject, respond({
      'projects.sources.read': () => ({ ok: true, source: { ...source, designBreakpoints: [1440, 768, 390] }, canManage: false }),
    }), { target, locale: 'fr', translations: french });
    for (const label of ['Ordinateur', 'Tablette', 'Téléphone']) expect(view.text()).toContain(label);
    const [desktop, tablet, phone] = [1440, 768, 390].map(width => {
      const glyph = document.querySelector(`[data-testid^="design.project.breakpoint.${width}."]`);
      const box = getComputedStyle(glyph!.firstElementChild!);
      return { width: Number.parseFloat(box.width), height: Number.parseFloat(box.height) };
    });
    expect.soft(desktop!.width).toBeGreaterThan(desktop!.height);
    expect.soft(tablet!.height).toBeGreaterThan(tablet!.width);
    expect.soft(phone!.width).toBeLessThan(tablet!.width);
  });

  it('starts the attached System read while Project metadata is still in flight', async () => {
    const sourceRead = Promise.withResolvers<{ ok: true; source: ProjectSourceV1; canManage: boolean }>();
    const view = await mount(renderProject, respond({
      'projects.sources.read': () => sourceRead.promise,
    }), { target });
    const systemReads = () => view.calls.filter((call) =>
      call.id === 'artifact.get' && (call.input as { artifactId: string }).artifactId === 'northstar');
    try {
      expect(view.calls.filter((call) => call.id === 'projects.sources.read')).toHaveLength(1);
      expect(systemReads()).toHaveLength(1);
      expect(systemReads()[0]?.input).toMatchObject({ artifactId: 'northstar', projectSourceId: source.id });
    } finally {
      await act(async () => sourceRead.resolve({ ok: true, source, canManage: true }));
      await view.settle();
    }
    expect(await view.page.getByRole('button', { name: 'Open preview' })).toBeDefined();
    expect(systemReads()).toHaveLength(1);
  });

  it.each(['before', 'after'] as const)('shows the current System when its old attachment finishes %s Project metadata', async (delivery) => {
    const sourceRead = Promise.withResolvers<{ ok: true; source: ProjectSourceV1; canManage: boolean }>();
    const oldSystem = Promise.withResolvers<unknown>();
    const original = respond();
    const view = await mount(renderProject, respond({
      'projects.sources.read': () => sourceRead.promise,
      'artifact.get': input => {
        if (input.artifactId === 'northstar') return oldSystem.promise;
        const { artifact } = original('artifact.get', input) as { artifact: Record<string, unknown> };
        return { artifact: { ...artifact, artifactId: 'alpine', header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Alpine' } } };
      },
    }), { target });
    try {
      if (delivery === 'before') {
        await act(async () => oldSystem.resolve(original('artifact.get', { artifactId: 'northstar' })));
        await view.settle();
        expect(view.text()).not.toContain('Northstar');
      }
      await act(async () => sourceRead.resolve({ ok: true, source: { ...source, revision: 4, attachments: [{
        ...source.attachments[0]!, ref: { kind: 'design_system', artifactId: 'alpine' },
      }] }, canManage: true }));
      await view.settle();
      expect(view.text()).toContain('Alpine');
      await act(async () => oldSystem.resolve(original('artifact.get', { artifactId: 'northstar' })));
      await view.settle();
      expect(view.text()).toContain('Alpine');
      expect(view.text()).not.toContain('Northstar');
      expect(view.calls.filter(call => call.id === 'artifact.get').map(({ input }) => (input as { artifactId: string }).artifactId))
        .toEqual(expect.arrayContaining(['northstar', 'alpine']));
    } finally {
      oldSystem.resolve(original('artifact.get', { artifactId: 'northstar' }));
    }
  });

  it('shows a design system that another place saved to the Project while this tab was open', async () => {
    const original = respond();
    const surfaceOf = (current: ProjectSourceV1) => createSurfaceContextFixture({ colorScheme: 'light',
      accountScope: { serverId: 'home', accountId: 'person' }, target: { ...target, source: { serverId: 'home', source: current } } } as Partial<SurfaceContext>);
    const alpine = Promise.withResolvers<void>();
    const view = await mount(renderProject, respond({
      'artifact.get': async input => {
        const answer = original('artifact.get', { ...input, artifactId: 'northstar' }) as { artifact: Record<string, unknown> };
        if (input.artifactId !== 'alpine') return answer;
        await alpine.promise;
        return { artifact: { ...answer.artifact, artifactId: 'alpine', header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Alpine' } } };
      },
    }), { target });
    expect(view.text()).toContain('Northstar');
    const saved = { ...source, revision: source.revision + 1, attachments: [{ ...source.attachments[0]!, ref: { kind: 'design_system', serverId: 'home', artifactId: 'alpine' } }] } as ProjectSourceV1;
    await act(async () => view.page.updateSurface(surfaceOf(saved)));
    await act(async () => alpine.resolve());
    await view.settle();
    expect(view.text()).toContain('Alpine');
    expect(view.text()).not.toContain('Northstar');
    const reads = view.calls.length;
    // What the page already shows, or something older, reads nothing.
    await act(async () => view.page.updateSurface(surfaceOf({ ...saved, name: 'landing' } as ProjectSourceV1)));
    await act(async () => view.page.updateSurface(surfaceOf(source as unknown as ProjectSourceV1)));
    await view.settle();
    expect(view.text()).toContain('Alpine');
    expect(view.calls).toHaveLength(reads);
  });

  it('names a registry item as its preview did', async () => {
    const view = await mount(renderProject, respond({
      'artifact.get': input => input.artifactId === 'northstar' ? artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', {
        ...system, provenance: [{ source: 'https://github.com/example/designs#systems/glassmorphism', revision: 'commit', attributes: ['color'] }],
      }) : respond()('artifact.get', input),
    }), { target });
    expect(view.text()).toContain('Extracted from glassmorphism');
  });

  it('opens the Soul preview, the system flows and linked Works in the Studio with the Project’s short name', async () => {
    const view = await mount(renderProject, respond(), { target });
    await view.press('Open preview');
    await view.press('Change');
    await reExtract(view);
    await view.pressStarting('Hero');
    expect(view.opened).toEqual([
      studio('system/northstar/landing-source/2', LAUNCH),
      studio('project/registry', LAUNCH),
      studio('project/create-repo', LAUNCH),
      studio('work/hero', LAUNCH),
    ]);
    // An attached system's card owns its source actions; the band does not repeat them.
    expect(await view.page.queryByRole('button', { name: 'Add from registry' })).toBeUndefined();
  });

  it('opens the published guidance in Studio after the Project System head advances', async () => {
    const published = { ...system, designMarkdown: '# Northstar\n\n## Published guidance\n\nUse the approved spacing.' };
    const head = { ...system, designMarkdown: '# Northstar\n\n## Draft guidance\n\nUse draft spacing.\n\n## Updated library' };
    const readSystem = (input: Record<string, unknown>) => {
      const revision = input.revision as { bodyVersion?: number } | undefined;
      const isPublished = input.projectSourceId === source.id && revision?.bodyVersion === 2;
      const { artifact } = artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', isPublished ? published : head);
      return { artifact: { ...artifact, access: 'view', revision: { headerVersion: 3, bodyVersion: isPublished ? 2 : 3 } } };
    };
    const view = await mount(renderProject, respond({ 'artifact.get': readSystem }), { target });
    await view.press('Open preview');
    const opened = view.opened.at(-1);
    expect(opened?.view).toBe(DESIGN_STUDIO_ID);

    const lifetime = new AbortController();
    const studioRoot = document.createElement('main');
    studioRoot.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(studioRoot);
    onTestFinished(async () => {
      await act(async () => lifetime.abort());
      studioRoot.remove();
    });
    await act(async () => mountDesignPageFixture({
      surface: { mount: { kind: 'page' }, target: { kind: 'app' },
        accountScope: { serverId: 'home', accountId: 'person' } },
      launchInput: opened?.input,
      subPath: opened?.subPath,
      signal: lifetime.signal,
      hostApi: { executeAction: async (id: string, input: Record<string, unknown>) => respond({ 'artifact.get': readSystem })(id, input) },
    }));
    await vi.waitFor(() => expect(studioRoot.textContent).toContain('Use the approved spacing.'));
    expect(studioRoot.textContent).not.toContain('Use draft spacing.');
  });

  it('refreshes the saved component library in a retained Project tab', async () => {
    const tab = keptTab(renderProject);
    const published = artifactDoc('northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', system, 2).artifact;
    let head = published;
    const read = (input: Record<string, unknown>) => ({ artifact: input.revision ? published : head });
    const mutationContext = {
      accountScope: { serverId: 'home', accountId: 'person' },
      signal: new AbortController().signal,
      services: { actions: { async execute(id: string, value: Record<string, unknown>) {
        if (id === 'artifact.get') return read(value);
        expect(id).toBe('artifact.update');
        const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
        expect(update.expectedRevision).toEqual(head.revision);
        if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected inline System content.');
        head = { ...head, body: update.body, revision: { ...head.revision, bodyVersion: head.revision.bodyVersion + 1 } };
        return { artifactId: head.artifactId, revision: head.revision };
      } } },
    } as unknown as PluginAccountActionContext;
    const view = await mount(tab.surface, respond({ 'artifact.get': read }), { target });
    const componentCover = () => testIds('design.project.components.notice.cover.frame');
    const files = () => document.querySelector('[data-testid="design.project.system"]')?.textContent;
    const publishedFiles = files();
    expect(publishedFiles).toBeTruthy();
    expect(componentCover()).toHaveLength(0);

    const ref = { serverId: 'home', artifactId: 'northstar' };
    act(() => tab.present(false));
    await designBlockActions[DESIGN_BLOCK_ACTION_IDS.put].run({
      ref, expectedRevision: head.revision, blockId: 'notice', title: 'Release notice',
      layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: 'Ready' } } },
    }, mutationContext);
    act(() => tab.present(true));
    await view.settle();
    expect(componentCover()).toHaveLength(1);
    expect(files()).toBe(publishedFiles);

    act(() => tab.present(false));
    await designBlockActions[DESIGN_BLOCK_ACTION_IDS.delete].run({
      ref, expectedRevision: head.revision, blockId: 'notice',
    }, mutationContext);
    act(() => tab.present(true));
    await view.settle();
    expect(componentCover()).toHaveLength(0);
  });

  it('keeps an unavailable Project attachment intact with Retry and Change', async () => {
    let unavailable = true;
    const base = respond({ [DESIGN_ACTION_IDS.listRepo]: () => ({ works: [] }) });
    const view = await mount(renderProject, (id, input) => {
      if (id === 'artifact.get' && input.artifactId === 'northstar' && unavailable) {
        unavailable = false;
        throw new PluginError({ code: 'design_content_unavailable', message: 'Northstar is temporarily unavailable.' });
      }
      return base(id, input);
    }, { target });

    expect(view.text()).toContain('Northstar is temporarily unavailable.');
    expect(await view.page.queryByRole('button', { name: 'Change' })).toBeDefined();
    expect(await view.page.queryByRole('button', { name: 'Add from registry' })).toBeUndefined();
    await view.press('Change');
    expect(view.opened).toEqual([studio('project/registry', LAUNCH)]);
    await view.press('Retry');
    expect(view.text()).not.toContain('Northstar is temporarily unavailable.');
    expect(await view.page.getByRole('button', { name: 'Open preview' })).toBeDefined();
  });

  it('lists repository designs by their metadata and opens the exact checkout alongside Account Works', async () => {
    const ref = {
      kind: 'repo', workspaceId: 'checkout', machineId: 'machine', path: '.happier/designs/launch/work.json',
    };
    let change: (() => void) | undefined;
    let unreadable = true;
    let restricted = false;
    const restrictedCopy = 'You have Restricted access to this computer. To work with designs in its folders, ask its owner for Full access.';
    const second = { ...ref, path: '.happier/designs/review/work.json' };
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: () => null,
      renderIcon: ({ name }: { name: string }) => <span data-glyph={name} />,
      subscribeProjectRepositoryCatalog: (_catalog: unknown, listener: () => void) => {
        change = listener;
        return () => { change = undefined; };
      },
    };
    const view = await mount((context) => (
      <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)} presentationHost={presentationHost}>
        {renderProject(context)}
      </PluginUiHostPresentationScope>
    ), respond({
      [DESIGN_ACTION_IDS.listRepo]: () => {
        if (restricted) throw new PluginError({ code: 'access_denied', message: restrictedCopy, failureCause: {
          phase: 'design.repository.machine_access', errorClass: 'RpcError', errorCode: 'access_denied',
          nativeErrorReason: 'restricted_machine', httpStatus: null,
        } });
        return { works: [{ ref, title: 'Launch checkout' },
          unreadable ? { ref: second, errorCode: 'design_repo_file_invalid' } : { ref: second, title: 'Launch review' }] };
      },
    }), { target });

    expect(view.text()).toContain('Account Works');
    expect(view.text()).toContain('In repository');
    expect(view.text()).toContain('Hero');
    const repoRow = [...document.querySelectorAll('button, [role="button"]')].find(row => row.textContent?.includes('Launch checkout'));
    expect(repoRow?.querySelector('[data-glyph="edit"]')).toBeTruthy();
    expect(repoRow?.textContent).toContain(ref.path);
    expect(repoRow?.textContent).toContain('In repo');
    expect(view.text()).toContain(second.path);
    expect(view.text()).toMatch(/design file in the repository can.t be read/i);
    expect(view.text().indexOf('In repository')).toBeLessThan(view.text().indexOf('Account Works'));
    await view.pressStarting('Launch checkout');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.listRepo)).toEqual([
      { id: DESIGN_ACTION_IDS.listRepo, input: { workspaceId: 'checkout', machineId: 'machine' } },
    ]);
    expect(view.calls.some((call) => call.id === DESIGN_ACTION_IDS.read || call.id.startsWith('daemon.filesystem.'))).toBe(false);
    expect(view.opened).toHaveLength(1);
    expect(view.opened[0]).toMatchObject({ view: DESIGN_STUDIO_ID, input: LAUNCH });
    expect(readDesignStudioRoute(view.opened[0]?.subPath)).toMatchObject({ ref });

    const accountReads = view.calls.filter((call) => call.id === 'artifact.list');
    expect(change).toBeTypeOf('function');
    unreadable = false;
    await act(async () => change?.());
    await view.settle();
    expect(view.text()).toContain('Launch review');
    expect(view.text()).not.toMatch(/design file in the repository can.t be read/i);
    expect(view.text()).toContain('Launch checkout');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.listRepo)).toHaveLength(2);
    expect(view.calls.filter((call) => call.id === 'artifact.list')).toEqual(accountReads);

    const launchButton = () => [...document.querySelectorAll('button, [role="button"]')]
      .find(row => row.textContent?.includes('Launch checkout'));
    restricted = true;
    await act(async () => change?.());
    await view.settle();
    expect(view.text()).toContain(restrictedCopy);
    expect(view.text()).toContain('Launch checkout');
    expect(view.text()).toContain('Account Works');
    expect(launchButton()).toBeUndefined();

    restricted = false;
    await act(async () => change?.());
    await view.settle();
    expect(view.text()).not.toContain(restrictedCopy);
    expect(launchButton()).toBeDefined();
    expect(view.calls.filter((call) => call.id === 'artifact.list')).toEqual(accountReads);
  });

  it.each([
    { machineId: 'machine', name: 'North laptop' },
    { machineId: 'machine-b', name: 'Blue workstation' },
  ])('names the checkout on $name in the Project row and its Studio launch', async ({ machineId, name }) => {
    const checkout = { ...target.checkout, machineId };
    const namedTarget = { ...target, checkout, checkoutMachineName: name };
    const ref = { kind: 'repo', workspaceId: checkout.id, machineId, path: '.happier/designs/launch/work.json' };
    const view = await mount(renderProject, respond({
      [DESIGN_ACTION_IDS.listRepo]: () => ({ works: [{ ref, title: 'Launch checkout' }] }),
    }), { target: namedTarget });

    expect.soft(view.text()).toContain(ref.path);
    expect.soft(view.text()).toContain(name);
    await view.pressStarting('Launch checkout');
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.listRepo)).toEqual([
      { id: DESIGN_ACTION_IDS.listRepo, input: { workspaceId: checkout.id, machineId } },
    ]);
    expect(view.opened[0]?.input).toMatchObject({ project: { checkout: { machineId, machineName: name } } });
  });

  it('lists a design made in another tab when the person comes back to the Project', async () => {
    const tab = keptTab(renderProject);
    let titles = ['Hero'];
    const view = await mount(tab.surface, respond({
      'artifact.list': () => list(titles.map(title => header(title.toLowerCase(), DESIGN_WORK_ARTIFACT_KIND_V1, title))),
    }), { target });
    expect(view.text()).toContain('Hero');
    act(() => tab.present(false));
    titles = ['Launch', 'Hero'];
    act(() => tab.present(true));
    await view.settle();
    expect(view.text()).toContain('Launch');
  });

  it('keeps the refreshed Project list when an older page answers later, without native signal composition', async () => {
    const nativeAny = vi.spyOn(AbortSignal, 'any').mockImplementation(() => {
      throw new Error('AbortSignal.any is unavailable on this device');
    });
    onTestFinished(() => { nativeAny.mockRestore(); });
    const tab = keptTab(renderProject);
    const older = Promise.withResolvers<unknown>();
    let refreshed = false;
    const view = await mount(tab.surface, respond({
      'artifact.list': (input) => {
        if (input.cursor === 'next-works') return older.promise;
        return refreshed
          ? list([header('launch', DESIGN_WORK_ARTIFACT_KIND_V1, 'Launch')])
          : { ...list([header('hero', DESIGN_WORK_ARTIFACT_KIND_V1, 'Hero')]), nextCursor: 'next-works' };
      },
    }), { target });
    await view.press('Show more');
    expect(view.calls.filter(call => call.id === 'artifact.list')).toHaveLength(2);
    act(() => tab.present(false));
    refreshed = true;
    act(() => tab.present(true));
    await view.settle();
    expect(view.text()).toContain('Launch');
    await act(async () => older.resolve(list([header('obsolete', DESIGN_WORK_ARTIFACT_KIND_V1, 'Older Work')])));
    await view.settle();
    expect(view.text()).toContain('Launch');
    expect(view.text()).not.toContain('Older Work');
  });

  it.each(['machine_offline', 'machine_unreachable'])('keeps Account Works usable when the selected checkout answers %s', async errorCode => {
    const namedTarget = { ...target, checkoutMachineName: 'North laptop' };
    const view = await mount(renderProject, respond({
      [DESIGN_ACTION_IDS.listRepo]: () => {
        throw new PluginError({
          code: 'source_unavailable', message: 'Open this Project on the Machine with this checkout.',
          failureCause: { phase: 'machine.rpc', errorClass: 'Error', errorCode, httpStatus: null },
        });
      },
    }), { target: namedTarget });

    expect.soft(view.text()).toContain('North laptop is offline.');
    await view.pressStarting('Hero');
    expect(view.opened).toEqual([studio('work/hero', {
      ...LAUNCH, project: { ...LAUNCH.project, checkout: { ...LAUNCH.project.checkout, machineName: 'North laptop' } },
    })]);
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.listRepo)).toHaveLength(1);
  });

  it('opens the exact repository Work while Account Works cannot be listed', async () => {
    const ref = {
      kind: 'repo', workspaceId: 'checkout', machineId: 'machine', path: '.happier/designs/launch/work.json',
    };
    const view = await mount(renderProject, respond({
      'artifact.list': () => {
        throw new PluginError({ code: 'source_unavailable', message: 'Account Works could not be reached.' });
      },
      [DESIGN_ACTION_IDS.listRepo]: () => ({ works: [{ ref, title: 'Launch checkout' }] }),
    }), { target });

    expect(view.text()).toContain('Account Works could not be reached.');
    await view.pressStarting('Launch checkout');
    expect(view.opened).toHaveLength(1);
    expect(view.opened[0]).toMatchObject({ view: DESIGN_STUDIO_ID, input: LAUNCH });
    expect(readDesignStudioRoute(view.opened[0]?.subPath)).toMatchObject({ ref });
  });

  it('lets the host present the repository checkout refusal with its typed recovery data', async () => {
    const details = { reason: 'checkout_missing' };
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null } as const;
    const recovery = 'Reconnect the Machine with this checkout.';
    const presented = vi.fn(({ failure }: { failure: PluginUiActionFailureV1 }) => ({
      reason: failure.errorCode === 'source_unavailable' ? recovery : 'Unexpected checkout refusal.',
      nextStep: null, technicalDetails: [],
    }));
    const view = await mount(renderProject, respond({
      [DESIGN_ACTION_IDS.listRepo]: () => {
        throw new PluginError({ code: 'source_unavailable', details, failureCause });
      },
    }), { target }, undefined, undefined, presented);

    expect.soft(view.text(), 'REPO_CATALOG_TYPED_RECOVERY').toContain(recovery);
    expect(presented).toHaveBeenCalledWith(expect.objectContaining({
      failure: expect.objectContaining({ errorCode: 'source_unavailable', details, failureCause }),
    }));
  });

  it('shows the repository list failure once and retries without a recovery detail', async () => {
    let available = false;
    const hostFallback = 'Request failed.';
    const view = await mount(renderProject, respond({
      [DESIGN_ACTION_IDS.listRepo]: () => {
        if (!available) throw new PluginError({ code: 'internal_error', details: { requestId: 'repository-list-request' } });
        return { works: [] };
      },
    }), { target }, undefined, undefined, () => ({
      reason: hostFallback, nextStep: null, technicalDetails: [],
    }));

    const failure = 'Repository designs could not be listed';
    expect(view.text().split(failure), 'REPO_CATALOG_SINGLE_FAILURE').toHaveLength(2);
    expect(view.text(), 'REPO_CATALOG_SINGLE_FAILURE').not.toContain(hostFallback);
    available = true;
    await view.press('Retry');
    expect(view.text()).toContain('No designs in this checkout');
    expect(view.text()).not.toContain(failure);
  });

  it('Refresh from repo reports working, unchanged, and changed source for a repo-made system', async () => {
    const repoSystem = {
      ...system,
      provenance: [{ source: 'workspace:home/checkout', revision: 'rev-saved', attributes: ['color'] }],
    };
    let extracted = 'rev-saved';
    let firstRead: ((result: JsonValue) => void) | undefined;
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
        [DESIGN_ACTION_IDS.extract]: () => firstRead
          ? { evidenceRef: 'e', completeness: 'complete', evidence: { revision: extracted } }
          : new Promise<JsonValue>((resolve) => { firstRead = resolve; }),
      }),
      { target },
    );
    await view.press('Refresh from repo');
    expect((await view.page.getByRole('button', { name: 'Refresh from repo' })).state?.disabled).toBe(true);
    const completeFirstRead = firstRead;
    if (!completeFirstRead) throw new Error('Refresh did not start a repository read.');
    await act(async () => completeFirstRead({ evidenceRef: 'e', completeness: 'complete', evidence: { revision: extracted } }));
    await view.settle();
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

  it('keeps manual Re-extract alongside Refresh for a repo-made system', async () => {
    const repoSystem = {
      ...system,
      provenance: [{ source: 'workspace:home/checkout', revision: 'rev-saved', attributes: ['color'] }],
    };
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
      }),
      { target },
    );

    expect(await view.page.getByRole('button', { name: 'Refresh from repo' })).toBeDefined();
    await reExtract(view);
    expect(view.opened).toEqual([studio('project/create-repo', LAUNCH)]);
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.extract)).toEqual([]);
  });

  it('Refresh from repo carries validated repo evidence into Studio launch input so Studio skips a second extract', async () => {
    const repoSystem = {
      ...system,
      provenance: [{ source: 'workspace:home/checkout', revision: 'rev-saved', attributes: ['color'] }],
    };
    const validEvidence = extractDesignEvidence({
      source: 'repo',
      locator: 'workspace:home/checkout',
      revision: 'rev-new',
      tokensCss: ':root{--primary:#C4471F;--background:#FBFAF8;--foreground:#1F1E1C}',
    });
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
        [DESIGN_ACTION_IDS.extract]: () => ({ evidenceRef: 'ev-repo-new', completeness: 'complete', evidence: validEvidence }),
      }),
      { target },
    );
    await view.press('Refresh from repo');
    expect(view.calls.filter((call) => call.id === DESIGN_ACTION_IDS.extract)).toHaveLength(1);
    expect(view.opened).toEqual([studio('project/create-repo', { ...LAUNCH, repoEvidence: validEvidence })]);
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

  it('files a new Project Work in its chosen folder and opens Studio with the Project retained', async () => {
    const base = respond();
    const view = await mount(renderProject, (id, input) => {
      if (id === 'artifact.folders.list') return folderList([['project-folder', 'Project designs', null]], [], 9);
      if (id === 'artifact.folder.set') return { status: 'updated', revision: 10 };
      return base(id, input);
    }, { target }, undefined, () => ({ kind: 'artifactFolder', folderId: 'project-folder' }));
    await view.press('New work');
    await view.pressStarting('Folder');
    await view.press('Create design');
    expect(
      view.calls.find((call) => call.id === DESIGN_ACTION_IDS.create)?.input,
    ).toMatchObject({
      title: 'Untitled design',
      projectKey: 'landing',
      projectSourceId: 'landing-source',
    });
    expect(await reopenedStarterWidths(view.calls)).toEqual([1111]);
    expect(view.calls.find(call => call.id === 'artifact.folder.set')?.input).toEqual({ artifactId: 'untitled', expectedRevision: 9, folderId: 'project-folder' });
    expect(view.opened).toEqual([studio('work/untitled', LAUNCH)]);
  });

  it('offers to reopen a created Project work when Studio could not open it', async () => {
    const attempts: (string | undefined)[] = [];
    const base = respond();
    const view = await mount(renderProject, (id, input) =>
      id === DESIGN_ACTION_IDS.listRepo ? { works: [] } : base(id, input),
    { target }, undefined, undefined, undefined, subPath => {
      attempts.push(subPath);
      if (attempts.length === 1) throw new PluginError({ code: 'target_unavailable' });
    });
    await view.press('New work');
    await view.press('Create design');
    expect(view.text()).toContain('Design could not be opened.');
    await view.press('Retry');
    expect(view.opened).toEqual([studio('work/untitled', LAUNCH)]);
    expect(attempts).toEqual(['work/untitled', 'work/untitled']);
    expect(view.calls.filter(call => call.id === DESIGN_ACTION_IDS.create)).toHaveLength(1);
  });

  it('undoes adding the first Project breakpoint override on its saved revision', async () => {
    const inherited: ProjectSourceV1 = { ...source };
    delete inherited.designBreakpoints;
    const view = await mount(
      renderProject,
      respond({
        'projects.sources.read': () => ({ ok: true, source: inherited, canManage: true }),
        'projects.sources.update': (input) => {
          const { designBreakpoints } = input.patch as { designBreakpoints: number[] | null };
          return {
            ok: true,
            canManage: true,
            source: {
              ...inherited,
              revision: Number(input.expectedRevision) + 1,
              ...(designBreakpoints ? { designBreakpoints } : {}),
            },
          };
        },
      }),
      { target },
    );

    await view.press('Add a width');
    await view.type('design.project.breakpoint.width', '768');
    await view.press('Add');
    expect(view.text()).toContain('Undo');
    await view.press('Undo');

    expect(view.calls.filter((call) => call.id === 'projects.sources.update').map((call) => call.input)).toEqual([
      { serverId: 'home', sourceId: source.id, expectedRevision: 3, patch: { designBreakpoints: expect.arrayContaining([768]) } },
      { serverId: 'home', sourceId: source.id, expectedRevision: 4, patch: { designBreakpoints: null } },
    ]);
    expect(view.text()).not.toContain('768');
    expect(view.text()).not.toContain('Undo');
  });

  it('uses the owner’s current widths after stale Undo and lets the next Project edit use that revision', async () => {
    const view = await mount(
      renderProject,
      respond({
        'projects.sources.update': (input) => {
          if (input.expectedRevision === 4) {
            return { ok: false, error: 'source_conflict', current: { ...source, revision: 5, designBreakpoints: [1440, 1280, 768, 390] } };
          }
          const { designBreakpoints } = input.patch as { designBreakpoints: number[] };
          return { ok: true, canManage: true, source: { ...source, revision: Number(input.expectedRevision) + 1, designBreakpoints } };
        },
      }),
      { target },
    );

    await view.press('Add a width');
    await view.type('design.project.breakpoint.width', '768');
    await view.press('Add');
    expect(view.text()).toContain('Undo');
    const systemReads = view.calls.filter((call) => call.id === 'artifact.get');
    await view.press('Undo');
    expect(view.text()).toContain('1280');
    expect(view.text()).not.toContain('Undo');
    expect(view.text()).toContain('Northstar');
    expect(view.calls.filter((call) => call.id === 'artifact.get')).toEqual(systemReads);
    expect(document.querySelector('[data-testid="design.project.breakpoint.message"]')).not.toBeNull();

    await view.press('Remove 1280');
    expect(view.text()).not.toContain('1280');
    expect(view.calls.filter((call) => call.id === 'projects.sources.update').at(-1)?.input).toEqual({
      serverId: 'home',
      sourceId: source.id,
      expectedRevision: 5,
      patch: { designBreakpoints: [1440, 768, 390] },
    });
    await view.press('Undo');
    expect(view.text()).toContain('1280');
    expect(view.calls.filter((call) => call.id === 'projects.sources.update').at(-1)?.input).toMatchObject({
      expectedRevision: 6,
      patch: { designBreakpoints: [1440, 1280, 768, 390] },
    });
  });

  it.each(['settled', 'pending'] as const)('removes an obsolete Design system card with an initially %s attachment', async (initial) => {
    let finishOriginal: ((result: JsonValue) => void) | undefined;
    let finishReplacement: ((result: JsonValue) => void) | undefined;
    const base = respond();
    const replacementSource: ProjectSourceV1 = {
      ...source,
      revision: 5,
      attachments: [{
        purpose: 'design_system',
        ref: { kind: 'design_system', artifactId: 'southstar' },
        revision: { kind: 'published', bodyVersion: 3 },
      }],
    };
    const view = await mount(renderProject, (id, input) => {
      if (id === 'projects.sources.update') {
        return { ok: false, error: 'source_conflict', current: replacementSource };
      }
      if (id === 'artifact.get' && input.artifactId === 'northstar' && initial === 'pending') {
        return new Promise<JsonValue>((resolve) => { finishOriginal = resolve; });
      }
      if (id === 'artifact.get' && input.artifactId === 'southstar') {
        return new Promise<JsonValue>((resolve) => { finishReplacement = resolve; });
      }
      return base(id, input);
    }, { target });

    expect(view.text()).toContain(initial === 'settled' ? 'Northstar' : 'Loading the design system');
    await view.press('Add a width');
    await view.type('design.project.breakpoint.width', '768');
    await view.press('Add');

    expect(view.text()).toContain('Loading the design system');
    expect(view.text()).not.toContain('Northstar');
    expect(await view.page.queryByRole('button', { name: 'Open preview' })).toBeUndefined();
    expect(view.calls.filter((call) => call.id === 'artifact.get').at(-1)?.input).toEqual({
      artifactId: 'southstar',
      projectSourceId: source.id,
    });

    const respondToReplacement = finishReplacement;
    if (!respondToReplacement) throw new Error('The replacement Design system read did not start.');
    await act(async () => respondToReplacement(artifactDoc(
      'southstar',
      DESIGN_SYSTEM_ARTIFACT_KIND_V1,
      'Southstar',
      { ...system, designMarkdown: '# Southstar' },
      3,
    )));
    await view.settle();

    expect(view.text()).toContain('Southstar');
    if (initial === 'pending') {
      const respondToOriginal = finishOriginal;
      if (!respondToOriginal) throw new Error('The original Design system read did not start.');
      await act(async () => respondToOriginal(artifactDoc(
        'northstar', DESIGN_SYSTEM_ARTIFACT_KIND_V1, 'Northstar', system,
      )));
      await view.settle();
      expect(view.text()).toContain('Southstar');
      expect(view.text()).not.toContain('Northstar');
    }
    await view.press('Open preview');
    expect(view.opened).toEqual([studio('system/southstar/landing-source/3', LAUNCH)]);
  });

  it('holds width changes during a breakpoint write and presents the typed Project Source refusal', async () => {
    let finishUpdate: ((result: JsonValue) => void) | undefined;
    const view = await mount(renderProject, respond({
      'projects.sources.update': () => new Promise<JsonValue>(resolve => { finishUpdate = resolve; }),
    }), { target });

    await view.press('Add a width');
    await view.type('design.project.breakpoint.width', '768');
    await view.press('Add');
    expect((await view.page.getByRole('button', { name: 'Remove 390' })).state?.disabled).toBe(true);
    expect(view.calls.filter((call) => call.id === 'projects.sources.update')).toHaveLength(1);

    const respondToUpdate = finishUpdate;
    if (!respondToUpdate) throw new Error('The breakpoint write did not reach Project Sources.');
    await act(async () => respondToUpdate({ ok: false, error: 'source_access_denied' }));
    await view.settle();
    expect(view.text()).toContain('You no longer have permission to change these Project breakpoints.');
    expect(view.text()).not.toContain('Undo');
    expect(await view.page.queryByRole('button', { name: 'Remove 390' })).toBeUndefined();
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
    await view.press('Add a width');
    await view.type('design.project.breakpoint.width', '768');
    await view.press('Add');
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
