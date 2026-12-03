// @vitest-environment jsdom
/**
 * The hosted Studio page (`design-studio`) as the native Home and Project tab open it: one route per view, read
 * through the shared route owner, and the design-system views that end in the Soul preview.
 */
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { ProjectsListOutputV1 } from '@happier-dev/plugin-sdk/actions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginHostedWebArtifactBinaryOperationV1 } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import {
  DESIGN_PACKAGE_MIME_V1,
  encodeDesignPackageV1,
} from '../artifacts/designPackageV1.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { DESIGN_HOME_ID } from './designPage.js';
import type { DesignStudioLaunch } from './designStudioRoutes.js';

type StudioScenario = Readonly<{
  subPath?: string;
  width?: number;
  launchInput?: DesignStudioLaunch;
  packagedSystem?: boolean;
  projects?: ProjectsListOutputV1['items'];
  replaceTo?: (subPath: string) => string;
}>;

const SYSTEM = {
  v: 1,
  kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  designMarkdown: '# Northstar',
  tokenModes: [
    {
      id: 'light',
      name: 'Light',
      kind: 'light',
      tokens: { '--sc-paper': '#FAF9F6', '--sc-ink': '#222222' },
    },
    {
      id: 'dark',
      name: 'Dark',
      kind: 'dark',
      tokens: { '--sc-paper': '#172820', '--sc-ink': '#F4F5F6' },
    },
  ],
  provenance: [],
  specimens: [],
  assets: [],
};

async function mountStudio(scenario: StudioScenario = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const previousWidth = window.innerWidth;
  window.innerWidth = scenario.width ?? 1440;
  const root = document.createElement('main');
  root.innerHTML =
    '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
  document.body.append(root);
  const lifetime = new AbortController();
  onTestFinished(async () => {
    await act(async () => lifetime.abort());
    root.remove();
    window.innerWidth = previousWidth;
    vi.unstubAllGlobals();
  });
  const work = createPricingWork();
  const systemBytes = encodeDesignPackageV1({
    snapshot: JSON.stringify(SYSTEM),
    assets: [],
    fontFaces: [],
  });
  let opened: string | undefined;
  const binaryRequest = vi.fn(
    async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
      if (operation.operation !== 'artifact.blob.read')
        return { kind: 'data', value: 'released' };
      if (opened !== operation.arguments[0].artifactId)
        return {
          kind: 'error',
          error: { code: 'artifact_blob_stage_unavailable' },
        };
      opened = undefined;
      return { kind: 'data', value: encodeBase64(systemBytes) };
    },
  );
  const rows = [
    { artifactId: 'scratch', header: { kind: work.kind, title: 'Scratch' } },
    {
      artifactId: 'northstar',
      header: { kind: SYSTEM.kind, title: 'Northstar' },
    },
    {
      artifactId: 'imported',
      header: { kind: SYSTEM.kind, title: 'Imported Soul' },
    },
  ];
  const executeAction = vi.fn(
    async (
      id: string,
      input: { artifactId?: string; ref?: { artifactId: string } },
      _options: unknown,
    ) => {
      if (id === 'projects.list')
        return {
          items: scenario.projects ?? [],
          coverage: 'complete',
          truncated: false,
        };
      if (id === DESIGN_ACTION_IDS.update)
        return {
          artifactId: input.ref?.artifactId,
          revision: { headerVersion: 2, bodyVersion: 2 },
        };
      if (id === DESIGN_ACTION_IDS.blend)
        return blendDesignSystem(
          input as Parameters<typeof blendDesignSystem>[0] & typeof input,
        );
      if (id === 'artifact.create')
        return {
          artifactId: 'imported',
          revision: { headerVersion: 1, bodyVersion: 1 },
        };
      if (id === DESIGN_ACTION_IDS.attach)
        return { source: { id: 'landing-source', revision: 2 } };
      if (id === 'projects.sources.read')
        return {
          ok: true,
          source: {
            id: 'landing-source',
            revision: 1,
            name: 'Landing',
            audience: [],
            createdByAccountId: 'person',
          },
        };
      if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
      if (id === DESIGN_ACTION_IDS.commentsList)
        return {
          v: 1,
          serverId: 'home',
          nextCursor: null,
          incomplete: false,
          discussions: [],
        };
      if (id === 'artifact.get') {
        opened = input.artifactId;
        const row = rows.find(
          (candidate) => candidate.artifactId === input.artifactId,
        );
        const isSystem = row?.header.kind === SYSTEM.kind;
        return {
          artifact: {
            ...row,
            ownerAccountId: 'person',
            access: 'owner',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 1 },
            body:
              isSystem && scenario.packagedSystem
                ? {
                    mime: DESIGN_PACKAGE_MIME_V1,
                    blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
                    sizeBytes: systemBytes.length,
                    sha256: computeSha256HexDigest(systemBytes),
                  }
                : JSON.stringify(isSystem ? SYSTEM : work),
          },
        };
      }
      throw new Error(id);
    },
  );
  const replacePageLocation = vi.fn(async (subPath: string) => ({
    subPath: scenario.replaceTo?.(subPath) ?? subPath,
  }));
  const openSurface = vi.fn(async () => undefined);
  let pushContext:
    | ((surface: { colorScheme: 'light' | 'dark' }) => void)
    | undefined;
  const watchContext = vi.fn(async (listener: typeof pushContext) => {
    pushContext = listener;
    return { dispose: () => {} };
  });
  await act(() =>
    mountDesignPageFixture({
      surface: {
        mount: { kind: 'page' },
        target: { kind: 'app' },
        accountScope: { serverId: 'home', accountId: 'person' },
        colorScheme: 'light',
      },
      ...(scenario.subPath === undefined ? {} : { subPath: scenario.subPath }),
      ...(scenario.launchInput ? { launchInput: scenario.launchInput } : {}),
      signal: lifetime.signal,
      hostApi: {
        executeAction,
        replacePageLocation,
        openSurface,
        watchContext,
      },
      [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]:
        {
          kind: 'available',
          acquireTransport: async () => ({ request: binaryRequest }),
        },
    }),
  );
  const setColorScheme = (colorScheme: 'light' | 'dark') =>
    act(async () => pushContext?.({ colorScheme }));
  return {
    root,
    executeAction,
    replacePageLocation,
    openSurface,
    binaryRequest,
    setColorScheme,
  };
}

function button(root: HTMLElement, label: string) {
  const match = [...root.querySelectorAll('button')].find(
    (item) =>
      (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label,
  );
  expect(match, label).toBeDefined();
  return match!;
}

const LANDING: DesignStudioLaunch = {
  project: {
    projectKey: 'landing',
    name: 'Landing',
    sourceId: 'landing-source',
  },
};

it('sends the empty Studio root back to the native Design Home', async () => {
  const { openSurface, executeAction } = await mountStudio();
  expect(openSurface).toHaveBeenCalledWith(
    DESIGN_HOME_ID,
    undefined,
    expect.anything(),
  );
  expect(executeAction).not.toHaveBeenCalled();
});

it('opens a saved Design System on system/<id> in its Soul preview, and its Back returns to Design Home', async () => {
  const { root, openSurface } = await mountStudio({
    subPath: 'system/northstar',
  });
  expect(root.textContent).toContain('Tokens');
  expect(root.textContent).toContain('Soul');
  await act(async () => button(root, 'Back').click());
  expect(openSurface).toHaveBeenCalledWith(
    DESIGN_HOME_ID,
    undefined,
    expect.anything(),
  );
});

it('L-3 puts the Back control and the system heading in the same phone toolbar', async () => {
  const { root } = await mountStudio({
    subPath: 'system/northstar',
    width: 390,
  });
  expect(
    button(root, 'Back').closest('header')?.querySelector('h1')?.textContent,
  ).toBe('Northstar');
});

it('H-4 keeps Type and Colour alongside Components in the phone Specimens tab', async () => {
  const { root } = await mountStudio({
    subPath: 'system/northstar',
    width: 390,
  });
  await act(async () => button(root, 'Specimens').click());
  const specimens = root.querySelector('[aria-label="System specimens"]');
  expect(specimens?.textContent).toContain('Colour and contrast');
  expect(specimens?.textContent).toContain('Foreground');
});

it('M-3 follows the host switching to dark and back while the Soul preview is open', async () => {
  const { root, setColorScheme } = await mountStudio({
    subPath: 'system/northstar',
  });
  const selectedMode = () =>
    [
      ...root.querySelectorAll(
        '[role="tablist"][aria-label="Specimen mode"] [aria-selected="true"]',
      ),
    ].map((tab) => tab.textContent);
  expect(selectedMode()).toEqual(['Light']);
  await setColorScheme('dark');
  expect(selectedMode()).toEqual(['Dark']);
});

it('M-N1 opens a design system saved as a Design package through the hosted byte carrier', async () => {
  const { root, binaryRequest } = await mountStudio({
    subPath: 'system/northstar',
    packagedSystem: true,
  });
  expect(root.querySelector('h1')?.textContent).toBe('Northstar');
  expect(
    binaryRequest.mock.calls.some(
      ([operation]) => operation.operation === 'artifact.blob.read',
    ),
  ).toBe(true);
});

it('imports a DESIGN.md through the Soul preview, saves it, and shows the saved system on its own location', async () => {
  const { root, executeAction, replacePageLocation } = await mountStudio({
    subPath: 'import',
    width: 390,
  });
  const picker = root.querySelector<HTMLInputElement>('input[type=file]')!;
  const markdown = '# Imported Soul\n\n## Voice\nShort and clear.';
  const file = Object.assign(new File([markdown], 'DESIGN.md'), {
    text: async () => markdown,
  });
  Object.defineProperty(picker, 'files', { value: [file] });
  await act(async () =>
    picker.dispatchEvent(new Event('change', { bubbles: true })),
  );
  expect(root.querySelector('h1')?.textContent).toBe('Imported Soul');
  await act(async () => button(root, 'Soul').click());
  await act(async () => button(root, 'Save').click());
  expect(executeAction).toHaveBeenCalledWith(
    'artifact.create',
    {
      header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Imported Soul' },
      body: expect.stringContaining('Short and clear.'),
    },
    expect.anything(),
  );
  expect(replacePageLocation).toHaveBeenCalledWith(
    'system/imported',
    expect.anything(),
  );
  expect(root.querySelectorAll('.dss-pv')).toHaveLength(1);
});

it('says how to reopen a Project flow whose Project facts a restored page no longer has', async () => {
  const { root, executeAction } = await mountStudio({
    subPath: 'project/registry',
  });
  expect(root.querySelector('#status')?.textContent).toBe(
    'Open this from the Project’s Design tab.',
  );
  expect(executeAction).not.toHaveBeenCalled();
});

it('runs a Project registry flow with the tab’s Project facts and reads its Project Source once', async () => {
  const { root, executeAction } = await mountStudio({
    subPath: 'project/registry-add',
    launchInput: LANDING,
  });
  expect(root.textContent).toContain('Landing');
  expect(
    executeAction.mock.calls.filter(([id]) => id === 'projects.sources.read'),
  ).toEqual([
    [
      'projects.sources.read',
      { serverId: 'home', sourceId: 'landing-source' },
      expect.anything(),
    ],
  ]);
});

it('opens a Project-linked Work through its Project Source and renames it from the Studio title', async () => {
  const workspace = {
    serverId: 'home',
    workspaceId: 'checkout',
    machineId: 'machine',
    rootPath: '/repo',
  };
  const { root, executeAction } = await mountStudio({
    subPath: 'work/scratch',
    launchInput: LANDING,
    projects: [
      {
        serverId: 'home',
        rootPath: '/repo',
        label: 'Web',
        machineId: 'machine',
        workspaceAddress: workspace,
        projectKey: { serverId: 'home', id: 'checkout' },
        project: { serverId: 'home', projectKey: 'web' },
        sourceId: 'web-source',
        hidden: false,
        pinned: false,
        listed: true,
        reachable: false,
        worktrees: [],
      },
    ],
  });
  expect(executeAction).toHaveBeenCalledWith(
    'artifact.get',
    expect.objectContaining({
      artifactId: 'scratch',
      projectSourceId: 'landing-source',
    }),
    expect.anything(),
  );
  const band = root.querySelector<HTMLElement>('#work .dce-band')!;
  await act(async () =>
    button(band, 'Scratch: rename or link to a Project').click(),
  );
  const name = root.querySelector<HTMLInputElement>(
    '[role="dialog"][aria-label="Name and Project"] input[name="title"]',
  )!;
  name.value = 'Campaign';
  await act(async () =>
    name.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(executeAction).toHaveBeenCalledWith(
    DESIGN_ACTION_IDS.update,
    {
      ref: { serverId: 'home', artifactId: 'scratch' },
      expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      title: 'Campaign',
    },
    expect.anything(),
  );
});
