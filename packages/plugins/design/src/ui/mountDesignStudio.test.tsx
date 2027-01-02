// @vitest-environment jsdom
/**
 * The hosted Studio page (`design-studio`) as the native Home and Project tab open it: one route per view, read
 * through the shared route owner, and the design-system views that end in the Soul preview.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest, PluginError, type JsonValue, type PluginServices } from '@happier-dev/plugin-sdk';
import { ArtifactActionInputSchemasV1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, writeZipEntriesV1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { DiscussionReplyInputV1Schema, PROJECT_SOURCE_READ_ACTION_ID_V1, ProjectPagesListOutputV1Schema, REGISTRY_UPDATES_CHECK_ACTION_ID_V1, REGISTRY_SOURCE_CREATE_ACTION_ID_V1, type ActionExecutionOptions, type ActionsService, type DiscussionOpenedMessageV1, type ProjectsListOutputV1 } from '@happier-dev/plugin-sdk/actions';
import { decodeBase64, encodeBase64, type DiscussionMessagePartV1 } from '@happier-dev/plugin-sdk/protocol';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginHttpFixture, createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { ArtifactReviewAnchorV1, PluginHostedWebArtifactBinaryOperationV1, PluginUiActionExecutionOptions, PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { configuration } from '../../../../../apps/cli/src/configuration';
import { createPublicShareReviewClient } from '../../../../../apps/server/sources/app/api/routes/share/publicShareReviewClient';
import { PublicShareReviewCommentV1Schema } from '../../../../protocol/src/sharing/storedContentPublicShareV1.js';
import { openLocalWorktreeCheckout } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/worktreeCheckout';
import { createWorktreeReadTransferHost } from '../../../../../apps/cli/src/transfers/worktreeReadTransfer';
import { TransferSessionStore } from '../../../../transfers/src/node/transferSessionStore.js';
import { EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES } from '../../../../protocol/src/actions/externalActionLimits.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { copyDesignWorkToRepo, openDesignRepoWork } from '../actions/designRepoWork.js';
import { decodeDesignRepoActionMedia, DesignRepoActionMediaSchema, DesignRepoWorkReadResultSchema, encodeDesignRepoActionMedia } from '../actions/designRepoContracts.js';
import { exportDesignCode } from '../artifacts/designExport.js';
import {
  createDesignPackageAssetV1,
  decodeDesignPackageV1,
  DESIGN_PACKAGE_MIME_V1,
  encodeDesignPackageV1,
} from '../artifacts/designPackageV1.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { designRepoBuildArtifactId } from '../artifacts/designRepoBuildSource.js';
import { decodeDesignRepoManifest } from '../artifacts/designRepoFormat.js';
import { projectDesignTokensCss } from '../artifacts/designSystemV1.js';
import { DesignLayerEditBatchV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';
import { freezeDesignPreview } from '../artifacts/freezeDesignPreview.js';
import { decodePublishedDesignContentV1 } from '../artifacts/publishedDesignContentV1.js';
import * as design from '../manifest.js';
import designPreviewBrowser from '../render/designPreviewBrowser.js';
import { compileDesignRenderSvg } from '../render/compileDesignRenderDocument.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { insertChoice, openInsertPanel } from '../testkit/insertPanel.js';
import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { DESIGN_PAGE_ID, DESIGN_HOME_ID, DESIGN_PROJECT_REPO_FILE_VIEWER_ID, DESIGN_SESSION_REPO_FILE_VIEWER_ID, DESIGN_STUDIO_ID } from './designPage.js';
import type { DesignStudioLaunch } from './designStudioRoutes.js';
import { extractDesignEvidence } from '../sources/extractDesignEvidence.js';
import { buildDesignCommentParts } from './editor/designCollaboration.js';

type StudioScenario = Readonly<{
  subPath?: string;
  width?: number;
  accountEncryptionMode?: SurfaceContext['accountEncryptionMode'];
  launchInput?: DesignStudioLaunch & { artifactId?: string; revision?: ArtifactRevisionV1; originalRevision?: ArtifactRevisionV1; frameId?: string };
  beforeArtifactRead?: (artifactId: string | undefined) => void;
  readArtifact?: (input: { artifactId?: string; revision?: { bodyVersion: number; headerVersion?: number } }) => Promise<{ result: JsonValue; bytes: Uint8Array }>;
  readResource?: PluginUiHostApi['readResource'];
  packagedSystem?: boolean;
  systemSnapshot?: unknown;
  storeCopy?: boolean;
  /** What the host knows about the Project of a Work; `null` for a host that can't tell. */
  filing?: Readonly<{ projectKey?: string }> | null;
  projects?: ProjectsListOutputV1['items'];
  replaceTo?: (subPath: string, signal?: AbortSignal) => string | Promise<string>;
  watchCurrentUiAction?: PluginUiHostApi['watchCurrentUiAction'];
  workAction?: (id: string, input: unknown, options?: { file?: Blob; externalActionTarget?: PluginUiActionExecutionOptions['externalActionTarget'] }) => Promise<unknown>;
  actionFileUploads?: true;
  presentActionFailure?: NonNullable<PluginUiHostApi['presentActionFailure']>;
  artifactUpload?: {
    stage(operation: Extract<PluginHostedWebArtifactBinaryOperationV1, { operation: 'artifact.blob.stage' }>): string;
    create(input: unknown): Promise<unknown>;
  };
  comments?: (work: ReturnType<typeof createPricingWork>) => unknown;
  browseMedia?: NonNullable<PluginUiHostApi['browseMedia']>;
  otherWork?: ReturnType<typeof createPricingWork>;
  pickExpression?: () => Promise<Readonly<{ kind: 'unicode'; emoji: string }> | null>;
  suggestExpressions?: PluginUiHostApi['suggestExpressions'];
  resolveExpression?: NonNullable<PluginUiHostApi['resolveExpression']>;
  reactionHost?: Pick<PluginUiHostApi, 'mutateDiscussionReaction' | 'presentActionFailure' | 'version'>;
  selectActionInput?: PluginUiHostApi['selectActionInput'];
  actionControl?: PluginUiHostApi['actionControl'];
  watchResource?: PluginUiHostApi['watchResource'];
  fileViewer?: { owner: 'session' | 'project'; checkout?: { workspaceId: string; machineId: string; path: string } };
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

/** The Machine's real checkout admission and picture transfers over one temporary checkout. */
function checkoutEnvironment(checkout: NonNullable<Awaited<ReturnType<typeof openLocalWorktreeCheckout>>>): import('@happier-dev/plugin-sdk').WorktreeEnvironmentServiceV1 {
  const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
  onTestFinished(() => store.dispose());
  const transfers = createWorktreeReadTransferHost(store);
  const context = { surface: 'agent', authority: 'account_automation', serverId: 'home',
    machineAdmission: { actorAccountId: 'designer', custodianAccountId: 'installed-owner', machineId: REPO.machineId,
      installationId: 'installation', role: 'use', encryptionMode: 'plain' } } as const;
  return {
    readDotenv: async () => undefined, listDotenv: async () => undefined,
    readTransfer: input => transfers.read(context, input),
    closeTransfer: input => transfers.close(context, input),
    async admitCheckout({ workspaceId, machineId }) {
      if (workspaceId !== REPO.workspaceId || machineId !== REPO.machineId) return undefined;
      return transfers.open({ context, signal: new AbortController().signal,
        retainCleanup: cleanup => onTestFinished(() => cleanup.dispose()), open: async () => checkout });
    },
  };
}

function emptyBuiltSummary() {
  return vi.fn<PluginUiHostApi['readResource']>(async () => ({
    contentType: 'application/json',
    digest: 'sha256:example',
    bytes: new TextEncoder().encode(JSON.stringify({ builds: [] })),
  }));
}

async function mountStudio(scenario: StudioScenario = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const previousWidth = window.innerWidth;
  window.innerWidth = scenario.width ?? 1440;
  const root = document.createElement('main');
  root.innerHTML =
    '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
  document.body.append(root);
  const lifetime = new AbortController();
  const unmount = async () => {
    if (lifetime.signal.aborted) return;
    await act(async () => lifetime.abort());
    root.remove();
    window.innerWidth = previousWidth;
    vi.unstubAllGlobals();
  };
  onTestFinished(unmount);
  const work = createPricingWork();
  const systemBytes = encodeDesignPackageV1({
    snapshot: JSON.stringify(SYSTEM),
    assets: [],
    fontFaces: [],
  });
  const activity = { active: true };
  let opened: string | undefined;
  let openedBytes = systemBytes;
  const binaryRequest = vi.fn(
    async (operation: PluginHostedWebArtifactBinaryOperationV1) => {
      if (operation.operation === 'artifact.blob.stage' && scenario.artifactUpload)
        return { kind: 'data', value: scenario.artifactUpload.stage(operation) };
      if (operation.operation !== 'artifact.blob.read')
        return { kind: 'data', value: 'released' };
      if (opened !== operation.arguments[0].artifactId)
        return {
          kind: 'error',
          error: { code: 'artifact_blob_stage_unavailable' },
        };
      opened = undefined;
      return { kind: 'data', value: encodeBase64(openedBytes) };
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
    ...(scenario.otherWork ? [{ artifactId: 'launch', access: 'owner', filing: {}, header: { kind: work.kind, title: 'Launch kit' } }] : []),
  ];
  const executeAction = vi.fn(
    async (
      id: string,
      input: { artifactId?: string; revision?: ArtifactRevisionV1; ref?: { artifactId: string } },
      options?: Parameters<NonNullable<StudioScenario['workAction']>>[2],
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
        return scenario.artifactUpload?.create(input) ?? {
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
      if (id === 'discussion.list')
        return scenario.comments?.(work) ?? {
          v: 1,
          serverId: 'home',
          nextCursor: null,
          incomplete: false,
          discussions: [],
        };
      if (id === 'artifact.get') {
        opened = input.artifactId;
        scenario.beforeArtifactRead?.(input.artifactId);
        if (scenario.readArtifact) {
          const { result, bytes } = await scenario.readArtifact(input);
          openedBytes = bytes;
          return result;
        }
        const row = rows.find(
          (candidate) => candidate.artifactId === input.artifactId,
        );
        const isSystem = row?.header.kind === SYSTEM.kind;
        const body = JSON.stringify(isSystem ? scenario.systemSnapshot ?? SYSTEM : input.artifactId === 'launch' ? scenario.otherWork : work);
        return {
          artifact: {
            ...row,
            ...(scenario.storeCopy ? { header: { ...row?.header, storeLineage: {
              source: { sourceId: 'community', itemId: 'northstar', version: '1' },
              baseContentHash: computeSha256HexDigest('before local edits'),
            } } } : {}),
            ownerAccountId: 'person',
            access: 'owner',
            ...(scenario.filing === null ? {} : { filing: scenario.filing ?? {} }),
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
                : body,
          },
        };
      }
      if (scenario.otherWork && id === 'artifact.list') return { items: rows.filter(row => row.header.kind === (input as { kind?: string }).kind), nextCursor: null };
      if (scenario.workAction) return scenario.workAction(id, input, options);
      throw new Error(id);
    },
  );
  const replacePageLocation = vi.fn(async (subPath: string, options?: { signal?: AbortSignal }) => ({
    subPath: (await scenario.replaceTo?.(subPath, options?.signal)) ?? subPath,
  }));
  const openSurface = vi.fn<PluginUiHostApi['openSurface']>(async () => undefined);
  const openResource = vi.fn(async () => undefined);
  const publishCurrentUiContext = vi.fn<PluginUiHostApi['publishCurrentUiContext']>();
  const openSideChat = vi.fn<PluginUiHostApi['openSideChat']>();
  let surface = createSurfaceContextFixture({
    mount: scenario.fileViewer ? {
      kind: 'destination',
      destination: { pluginId: DESIGN_PLUGIN_ID, localId: scenario.fileViewer.owner === 'project'
        ? DESIGN_PROJECT_REPO_FILE_VIEWER_ID : DESIGN_SESSION_REPO_FILE_VIEWER_ID },
      container: 'detailsTab',
    } : { kind: 'destination', destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID }, container: 'appPage' },
    target: scenario.fileViewer?.owner === 'session'
      ? { kind: 'session', sessionId: 'session' }
      : { kind: scenario.fileViewer?.owner ?? 'app' },
    accountScope: { serverId: 'home', accountId: 'person' },
    colorScheme: 'light',
    accountEncryptionMode: scenario.accountEncryptionMode,
    ...(scenario.resolveExpression ? { postedGifRevision: 0 } : {}),
  });
  const listeners = new Set<(surface: SurfaceContext) => void>();
  const watchContext = vi.fn<PluginUiHostApi['watchContext']>(async listener => {
    listeners.add(listener);
    return { dispose: () => { listeners.delete(listener); } };
  });
  const pushContext = (update: Partial<SurfaceContext>) => {
    surface = { ...surface, ...update };
    for (const listener of listeners) listener(surface);
  };
  await act(() =>
    mountDesignPageFixture({
      surface,
      ...(scenario.subPath === undefined ? {} : { subPath: scenario.subPath }),
      ...(scenario.fileViewer ? { launchInput: { workspaceFile: scenario.fileViewer.checkout } }
        : scenario.launchInput ? { launchInput: scenario.launchInput } : {}),
      activity,
      signal: lifetime.signal,
      hostApi: {
        executeAction,
        replacePageLocation,
        openSurface,
        openResource,
        publishCurrentUiContext,
        openSideChat,
        ...(scenario.watchCurrentUiAction ? { watchCurrentUiAction: scenario.watchCurrentUiAction } : {}),
        ...(scenario.actionControl ? { actionControl: scenario.actionControl } : {}),
        ...(scenario.selectActionInput ? { selectActionInput: scenario.selectActionInput } : {}),
        ...(scenario.presentActionFailure ? {
          presentActionFailure: scenario.presentActionFailure,
          version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
        } : {}),
        ...(scenario.pickExpression ? {
          openExpressionPicker: scenario.pickExpression,
          version: () => ({ apiVersion: '1.6.0', wireVersion: 1, methods: ['openExpressionPicker'] }),
          watchResource: async () => ({ dispose() {} }),
        } : {}),
        ...(scenario.suggestExpressions ? {
          suggestExpressions: scenario.suggestExpressions,
          version: () => ({ apiVersion: '1.10.0', wireVersion: 1, methods: ['openExpressionPicker', 'suggestExpressions'] }),
        } : {}),
        ...(scenario.resolveExpression ? {
          resolveExpression: scenario.resolveExpression,
          version: () => ({ apiVersion: '1.6.0', wireVersion: 1, methods: ['resolveExpression', 'watchContext', 'openResource'] }),
          watchResource: async () => ({ dispose() {} }),
        } : {}),
        ...(scenario.browseMedia ? {
          browseMedia: scenario.browseMedia,
          version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['browseMedia'] }),
        } : {}),
        ...(scenario.actionFileUploads ? {
          version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['executeAction'], actionFileUploads: true }),
        } : {}),
        ...(scenario.presentActionFailure ? {
          version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
          presentActionFailure: scenario.presentActionFailure,
        } : {}),
        ...scenario.reactionHost,
        watchContext,
        ...(scenario.watchResource ? { watchResource: scenario.watchResource } : {}),
        ...(scenario.readResource ? { readResource: scenario.readResource } : {}),
      },
      [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]:
        {
          kind: 'available',
          acquireTransport: async () => ({ request: binaryRequest }),
        },
    }),
  );
  const setColorScheme = (colorScheme: 'light' | 'dark') =>
    act(async () => pushContext({ colorScheme }));
  return {
    root,
    unmount,
    executeAction,
    replacePageLocation,
    openSurface,
    openResource,
    publishCurrentUiContext,
    openSideChat,
    binaryRequest,
    setColorScheme,
    /** Another page was in front; this one comes back. */
    comeBack: async () => {
      for (const active of [false, true]) {
        activity.active = active;
        await setColorScheme('light');
      }
    },
    setPostedGifRevision: (revision: number) => act(async () => pushContext({ colorScheme: 'light', postedGifRevision: revision })),
  };
}

it('opens a saved System from Project Design directly to its actual component library', async () => {
  const snapshot = {
    ...SYSTEM,
    blocks: [{
      id: 'notice', title: 'Release message', category: 'Campaigns', revision: 3,
      layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: 'Ready to publish' } } },
      parameters: [{ key: 'headline', kind: 'text', label: 'Headline' }],
    }],
  };
  const launch = { project: { projectKey: 'release', name: 'Release' }, systemTab: 'components' } as const;
  const { root, executeAction } = await mountStudio({ subPath: 'system/northstar', launchInput: launch, systemSnapshot: snapshot });
  expect([...root.querySelectorAll('button[role="tab"][aria-selected="true"]')].map(button => button.textContent))
    .toContain('Components');
  const library = root.querySelector('[aria-label="Component library"]');
  expect(library?.textContent).toContain('Campaigns');
  expect(library?.textContent).toContain('Release message');
  expect(library?.textContent).toContain('v3');
  expect(library?.textContent).toContain('1 editable parameter');
  expect([...library!.querySelectorAll('*')].some(element => element.shadowRoot?.textContent?.includes('Ready to publish'))).toBe(true);
  expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(1);
});

it('checks an unreachable Store source again on Retry while the editor stays open', async () => {
  let checks = 0;
  const { root } = await mountStudio({ subPath: 'work/scratch', storeCopy: true, workAction: async id => {
    if (id !== 'registries.updates.check') throw new Error(id);
    checks += 1;
    if (checks < 3) throw new Error('offline');
    return { checkedAt: 1, results: [{ kind: 'designTemplate', key: 'northstar',
      upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } } }] };
  } });
  await vi.waitFor(() => expect(root.textContent).toContain('Can’t check updates.'));
  const editor = root.querySelector('.dce-main');
  expect(editor).not.toBeNull();
  const retry = () => button(root.querySelector<HTMLElement>('.dce-repo-notice')!, 'Retry');
  await act(async () => retry().click());
  await vi.waitFor(() => expect(checks).toBe(2));
  await vi.waitFor(() => expect(retry().disabled).toBe(false));
  await act(async () => retry().click());
  await vi.waitFor(() => expect(root.textContent).toContain('Update available · v2'));
  expect(root.textContent).not.toContain('Can’t check updates.');
  expect(root.querySelector('.dce-main')).toBe(editor);
});

it.each(['work/scratch', 'system/northstar'])('retires the Store offer when the saved copy changes in %s', async subPath => {
  const isSystem = subPath.startsWith('system');
  const kind = isSystem ? 'designSystem' : 'designTemplate';
  const content = isSystem ? SYSTEM : createPricingWork();
  const body = JSON.stringify(content);
  let accepted = 1;
  const { root, executeAction } = await mountStudio({ subPath,
    readArtifact: async ({ artifactId = 'scratch' }) => ({
      bytes: new Uint8Array(),
      result: { artifact: { artifactId, body, access: 'owner', ownerAccountId: 'person',
        header: { kind: content.kind, title: 'Northstar', storeLineage: {
          source: { sourceId: 'community', itemId: 'northstar', version: String(accepted) },
          baseContentHash: computeSha256HexDigest(body),
        } },
        revision: { headerVersion: accepted, bodyVersion: accepted }, seq: 1, updatedAt: 1, createdAt: 1,
      } },
    }),
    workAction: async id => {
      if (id === REGISTRY_UPDATES_CHECK_ACTION_ID_V1) return { checkedAt: 1, results: [{ kind, key: 'northstar',
        upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } } }] };
      if (id === DESIGN_ACTION_IDS.restore) return { artifactId: 'scratch', revision: { headerVersion: 4, bodyVersion: 4 } };
      throw new Error(id);
    },
  });
  const offer = await vi.waitFor(() => button(root, 'Update available · v2'));
  accepted = 3;
  await act(async () => offer.click());
  expect(executeAction).not.toHaveBeenCalledWith(DESIGN_ACTION_IDS.restore, expect.anything(), expect.anything());
  expect(offer.isConnected).toBe(false);
  expect(root.querySelector(isSystem ? '.dss-pvb' : '.dce-main')).not.toBeNull();
});

it.each([
  { subPath: 'work/scratch', failOpen: false },
  { subPath: 'work/scratch', failOpen: true },
  { subPath: 'system/northstar', failOpen: false },
])('compares the saved Store copy in $subPath (first open fails: $failOpen)', async ({ subPath, failOpen }) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const isSystem = subPath.startsWith('system');
  const kind = isSystem ? 'designSystem' : 'designTemplate';
  const version = '2';
  const savedWork = createPricingWork();
  const frame = savedWork.frames['pricing-page']!;
  const headline = frame.layerTree.nodes[layerIdByName(savedWork, frame.frameId, 'Headline')];
  const headlineTextId = headline?.kind === 'element'
    ? headline.children.find(id => frame.layerTree.nodes[id]?.kind === 'text') : undefined;
  if (!headlineTextId) throw new Error('Pricing fixture has no headline text');
  const workWithHeadline = (text: string) => editDesignWorkLayers(savedWork, frame.frameId,
    [{ op: 'set_text', nodeId: headlineTextId, text }], frame.frameRevision + 1).work;
  const previous = isSystem ? { ...SYSTEM, designMarkdown: '# Original Northstar' } : workWithHeadline('Original pricing headline');
  const updatedWork = workWithHeadline('Updated pricing headline');
  const updated = isSystem ? { ...SYSTEM, designMarkdown: '# Updated Northstar' } : updatedWork;
  const exactReads: unknown[] = [];
  const writes: unknown[] = [];
  const pointer = { kind, sourceId: 'community', itemId: 'northstar' };
  const checks: unknown[] = [];
  let copyReads = 0;
  const { root, executeAction, replacePageLocation } = await mountStudio({
    subPath, storeCopy: true, otherWork: failOpen ? updatedWork : undefined,
    beforeArtifactRead(artifactId) {
      if (failOpen && artifactId === 'launch' && ++copyReads === 1) throw new Error('The saved Work could not be opened.');
    },
    workAction: async (id, input) => {
      if (id === 'registries.updates.check') {
        checks.push(input);
        return { checkedAt: 1, results: [{ kind, key: pointer.itemId,
          upstream: { state: 'update_available', latest: { kind: 'version', version } } }] };
      }
      if (id === 'registries.items.read') {
        exactReads.push(input);
        const selectedVersion = (input as { version?: string }).version ?? version;
        const selected = selectedVersion === '1' ? previous : updated;
        return { item: { summary: { sourceId: 'community', itemId: 'northstar', kind, title: 'Updated Northstar', version: selectedVersion },
          payload: { kind, ...(isSystem ? { state: 'published' } : {}), version: selectedVersion,
            contentBase64: encodeBase64(new TextEncoder().encode(JSON.stringify(selected))) }, fetchedAt: 1 } };
      }
      if (id === DESIGN_ACTION_IDS.restore || id === DESIGN_ACTION_IDS.storeAdopt) {
        writes.push({ id, input });
        return { artifactId: failOpen ? 'launch' : isSystem ? 'imported' : 'scratch', revision: { headerVersion: 2, bodyVersion: 2 } };
      }
      throw new Error(id);
    },
  });
  const review = await vi.waitFor(() => {
    const button = [...root.querySelectorAll('button')].find(item => item.textContent?.includes('Update available · v2'));
    expect(button).toBeDefined();
    return button!;
  });
  const editorBody = isSystem ? '.dss-pvb' : '.dce-main';
  expect(root.querySelector(editorBody)).not.toBeNull();
  await act(async () => review.click());
  await vi.waitFor(() => {
    expect(root.textContent).toContain('Your saved copy');
    expect(root.textContent).toContain('Store version v2');
    expect(root.textContent).toContain('Replace my changes');
    expect(root.textContent).toContain('What changed in v2');
    expect(root.textContent).toContain('You edited this too');
    if (isSystem) expect(root.textContent).toContain('Updated Northstar');
    else {
      expect(root.textContent).toContain('Original pricing headline');
      expect(root.textContent).toContain('Updated pricing headline');
      expect(root.querySelector('section[aria-label="Store version v2"] [role="region"][aria-label="Design canvas"]')).not.toBeNull();
    }
  });
  // Opening asks for the newest version only; the two designs are read once the person compares them.
  expect(checks).toEqual([{ kind, source: { sourceId: pointer.sourceId, itemId: pointer.itemId, version: '1' } }]);
  expect(exactReads).toHaveLength(2);
  expect(exactReads).toEqual(expect.arrayContaining([{ ...pointer, version: '1' }, { ...pointer, version }]));
  expect(writes).toEqual([]);
  expect(root.querySelector(editorBody), 'the comparison replaces the editor body').toBeNull();
  expect(root.querySelector(isSystem ? '.dss-pvbar' : '.dce-band')).not.toBeNull();
  expect(review.isConnected).toBe(false);
  const choice = (label: string) => {
    const option = [...root.querySelectorAll<HTMLElement>('[role="radio"]')].find(item => item.getAttribute('aria-label') === label);
    expect(option, label).toBeDefined();
    return option!;
  };
  const keepCopy = () => choice('Keep mine as a separate copy');
  const replace = () => choice('Replace my changes');
  expect(keepCopy().getAttribute('aria-checked')).toBe('true');
  expect(replace().getAttribute('aria-checked')).toBe('false');
  expect(button(root, 'Apply v2 as a copy').disabled).toBe(false);
  if (!isSystem && !failOpen) {
    await act(async () => replace().click());
    expect(replace().getAttribute('aria-checked')).toBe('true');
    expect(writes).toEqual([]);
    await act(async () => button(root, 'Cancel').click());
    expect(root.querySelector(editorBody)).not.toBeNull();
    expect(writes).toEqual([]);
    await act(async () => button(root, 'Update available · v2').click());
    expect(keepCopy().getAttribute('aria-checked')).toBe('true');
    expect(checks).toHaveLength(1);
    await act(async () => replace().click());
    expect(writes).toEqual([]);
  }
  await act(async () => button(root, isSystem || failOpen ? 'Apply v2 as a copy' : 'Replace with v2').click());
  const source = { sourceId: 'community', itemId: 'northstar', version };
  if (failOpen) {
    expect(copyReads).toBe(1);
    expect(root.querySelector('.dce-store-compare-apply')).toBeNull();
    await act(async () => button(root, 'Open').click());
    expect(copyReads).toBe(2);
    expect(replacePageLocation).toHaveBeenCalledWith('work/launch', expect.anything());
  }
  expect(writes).toEqual(isSystem || failOpen ? [{ id: DESIGN_ACTION_IDS.storeAdopt, input: { kind, source } }] : [{
    id: DESIGN_ACTION_IDS.restore,
    input: { ref: { serverId: 'home', artifactId: 'scratch' }, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, store: { kind, source } },
  }]);
  if (isSystem) expect(executeAction.mock.calls.some(([id, input]) => id === 'artifact.get' && input.artifactId === 'imported')).toBe(true);
});

function anchoredStudioComment(parts: readonly DiscussionMessagePartV1[]) {
  const discussionId = 'expression-thread';
  const ref = { serverId: 'home', artifactId: 'scratch' };
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const messages = (work: ReturnType<typeof createPricingWork>): DiscussionOpenedMessageV1 => {
    const frame = work.frames['pricing-page']!;
    const nodeId = layerIdByName(work, frame.frameId, 'Start a Team');
    return {
      id: 'expression-message', seq: 1, discussionId, createdAt: 1, localId: null,
      authorAccountId: 'person', accountActor: null, producerV1: null, mentionedAccountIds: [],
      messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'expression-message' },
      content: { kind: 'canvas_node_comment',
        node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId, nodeId, frameRevision: frame.frameRevision },
        content: { v: 1, parts } },
    };
  };
  const firstMessage = messages(createPricingWork());
  const discussion = {
    id: discussionId, ownerAccountId: 'person', encryptionMode: 'plain', title: 'Review',
    anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
    creationLocalId: null, messageSeq: 1, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
    recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
      restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
    latestMessage: { id: firstMessage.id, seq: 1, localId: null, authorAccountId: 'person', accountActor: null, producerV1: null, createdAt: 1 },
  };
  return {
    discussionId,
    firstMessage,
    comments: (work: ReturnType<typeof createPricingWork>) => ({
      v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [{ ...discussion, firstMessage: messages(work) }],
    }),
    messagePage: { v: 1, serverId: 'home', discussionId, messages: [firstMessage],
      hasMoreOlder: false, messageSeq: 1, incomplete: false },
  };
}

it('picks an offline emoji through the hosted Studio comment picker and posts it as text', async () => {
  const { discussionId, firstMessage, comments, messagePage } = anchoredStudioComment([{ t: 'text', text: 'Looks good' }]);
  const pickExpression = vi.fn(async () => ({ kind: 'unicode' as const, emoji: '👍' }));
  const posted: unknown[] = [];
  const { root } = await mountStudio({ subPath: 'work/scratch', pickExpression, comments,
    workAction: async (id, value) => {
      if (id === 'discussion.read') return messagePage;
      if (id === 'discussion.reply') {
        posted.push(value);
        return { v: 1, serverId: 'home', messageSeq: 2, message: { ...firstMessage, id: 'reply', seq: 2 } };
      }
      throw new Error(id);
    },
  });
  const pin = root.querySelector<HTMLButtonElement>('.dce-pin')!;
  expect(pin).not.toBeNull();
  await act(async () => pin.click());
  const composer = root.querySelector<HTMLElement>('.dce-thread')!;
  expect(composer.textContent).toContain('Looks good');
  await act(async () => button(composer, 'Comment on design').click());
  await act(async () => button(composer, 'Add expression').click());
  expect(pickExpression).toHaveBeenCalledOnce();
  const field = composer.querySelector<HTMLTextAreaElement>('textarea')!;
  expect(field.value).toBe('👍');
  await act(async () => button(composer, 'Send').click());
  expect(posted).toEqual([expect.objectContaining({
    discussionId,
    replyTarget: { kind: 'message', messageId: firstMessage.id },
    content: expect.objectContaining({ kind: 'canvas_node_comment', content: { v: 1, parts: [{ t: 'text', text: '👍' }] } }),
  })]);
});

it('selects an installed shortcode in a cold Studio comment, sends it and reopens the exact reply', async () => {
  const { discussionId, firstMessage, comments, messagePage } = anchoredStudioComment([{ t: 'text', text: 'Looks good' }]);
  const expression = { kind: 'pack_asset', packId: 'published-icons', assetId: 'shipit', version: '2', label: 'shipit' } as const;
  const suggestExpressions: NonNullable<PluginUiHostApi['suggestExpressions']> = async ({ text }) => ({
    rows: text === ':shipit' ? [{ key: 'shipit', label: ':shipit:', choice: expression,
      replacement: { start: 0, end: text.length, text: '' } }] : [],
  });
  let reply: typeof firstMessage | undefined;
  let submissions = 0;
  const scenario: StudioScenario = {
    subPath: 'work/scratch', comments, suggestExpressions,
    pickExpression: async () => ({ kind: 'unicode', emoji: '👍' }),
    workAction: async (id, value) => {
      if (id === 'discussion.read') return reply ? { ...messagePage, messageSeq: 2, messages: [firstMessage, reply] } : messagePage;
      if (id !== 'discussion.reply') throw new Error(id);
      const input = DiscussionReplyInputV1Schema.parse(value);
      expect(input.discussionId).toBe(discussionId);
      expect(input.content).toMatchObject({
        kind: 'canvas_node_comment', content: { v: 1, parts: [{ t: 'expression', attachment: { value: expression } }] },
      });
      if (++submissions === 1) throw new Error('Rejected once by Home');
      if (input.content.kind !== 'canvas_node_comment') throw new Error('Expected canvas comment');
      reply = {
        ...firstMessage, id: 'reply', seq: 2, content: input.content,
        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'reply' },
      };
      return { v: 1, serverId: 'home', messageSeq: 2, message: reply };
    },
  };
  const open = async () => {
    const studio = await mountStudio(scenario);
    await act(async () => studio.root.querySelector<HTMLButtonElement>('.dce-pin')!.click());
    return studio;
  };
  const studio = await open();
  const thread = studio.root.querySelector<HTMLElement>('.dce-thread')!;
  expect(thread.textContent).toContain('Looks good');
  const field = thread.querySelector<HTMLTextAreaElement>('textarea')!;
  const type = (text: string) => act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.setSelectionRange(text.length, text.length);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // A Session's input has no place for expressions, so telling the agent suggests none.
  await type(':shipit');
  expect(thread.querySelector('[role="option"]')).toBeNull();
  await act(async () => button(thread, 'Comment on design').click());
  await type('');
  await type(':shipit');
  const choice = await vi.waitFor(() => {
    const option = thread.querySelector<HTMLButtonElement>('[role="option"]');
    expect(option?.textContent?.trim()).toBe(':shipit:');
    return option!;
  });
  await act(async () => choice.click());
  expect(field.value).toBe('');
  await act(async () => button(thread, 'Send').click());
  expect(thread.querySelector('[aria-label="Attached expressions"]')?.textContent).toContain('shipit');
  await act(async () => button(thread, 'Send').click());
  expect(reply?.id).toBe('reply');
  await studio.unmount();

  const reopened = await open();
  await vi.waitFor(() => expect(reopened.root.querySelectorAll('.dce-thread .msg')).toHaveLength(2));
  expect(reopened.root.querySelector('.dce-thread .msg:last-child')?.textContent).toContain(':shipit:');
});

it('opens a posted sticker pack from the same saved comment after reopening Studio', async () => {
  const expression = { kind: 'pack_asset', packId: 'published-icons', assetId: 'shipit', version: '2', label: 'Ship it' } as const;
  const privateSticker = { ...expression, packId: '7d858a53-4679-41b5-ade6-58ca8e9ae465', label: 'Private sticker' };
  const emoji = { ...expression, label: 'Custom emoji', expressionItemType: 'emoji' } as const;
  const { comments, messagePage } = anchoredStudioComment(buildDesignCommentParts({ text: '', expressions: [expression, privateSticker, emoji] }));
  const resolveExpression = vi.fn<NonNullable<PluginUiHostApi['resolveExpression']>>(async ({ expression: ref, includePackAction }) =>
    ref.kind === 'pack_asset' && ref.label === expression.label && includePackAction ? { kind: 'unavailable', canOpenPack: true }
      : { kind: 'pack_asset', mediaType: 'image/gif', contentBase64: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' });
  const scenario = { subPath: 'work/scratch', comments, resolveExpression,
    workAction: async (id: string) => {
      if (id === 'discussion.read') return messagePage;
      throw new Error(id);
    },
  };
  const open = async (viewer: StudioScenario) => {
    const studio = await mountStudio(viewer);
    await act(async () => studio.root.querySelector<HTMLButtonElement>('.dce-pin')!.click());
    return studio;
  };
  for (const visit of ['first', 'reopened'] as const) {
    const studio = await open(scenario);
    const thread = studio.root.querySelector<HTMLElement>('.dce-thread')!;
    const sticker = await vi.waitFor(() => button(thread, ':Ship it:'));
    expect(sticker.type).toBe('button');
    sticker.focus();
    expect(document.activeElement).toBe(sticker);
    await vi.waitFor(() => {
      expect(thread.querySelector('img[alt=":Private sticker:"]')?.closest('button')).toBeNull();
      expect(thread.querySelector('img[alt=":Custom emoji:"]')?.closest('button')).toBeNull();
    });
    const rect = new DOMRect(30, 40, 50, 60);
    vi.spyOn(sticker, 'getBoundingClientRect').mockReturnValue(rect);
    await act(async () => sticker.click());
    expect(studio.openResource, visit).toHaveBeenCalledExactlyOnceWith(
      { kind: 'expression_pack', packId: 'published-icons', version: '2' },
      { anchor: { rect: { x: 30, y: 40, width: 50, height: 60 },
        viewport: { width: window.innerWidth, height: window.innerHeight } }, signal: expect.any(AbortSignal) },
    );
    await studio.unmount();
  }
  const guest = await open({ ...scenario, resolveExpression: undefined });
  const guestThread = guest.root.querySelector('.dce-thread');
  expect(guestThread?.textContent).toContain(':Ship it:');
  expect(guestThread?.querySelector('button[aria-label=":Ship it:"]')).toBeNull();
  expect(guest.openResource).not.toHaveBeenCalled();
});

it('withdraws a posted GIF in the same Studio thread on a pushed Host availability change', async () => {
  const expression = { kind: 'linked_gif' as const, providerId: 'klipy', vendorId: 'celebration',
    label: 'Celebration', attribution: 'via KLIPY' };
  const { comments, messagePage } = anchoredStudioComment(buildDesignCommentParts({ text: '', expressions: [expression] }));
  const url = 'https://media.example.test/celebration.gif';
  const replacementUrl = 'https://media.example.test/replacement.gif';
  let availability: 'automatic' | 'ask' | 'withdrawn' = 'automatic';
  const resolveExpression = vi.fn<NonNullable<PluginUiHostApi['resolveExpression']>>()
    .mockImplementation(async ({ consent }) => {
      if (availability === 'withdrawn') return { kind: 'unavailable' };
      if (availability === 'ask' && !consent) return { kind: 'consent_required' };
      return { kind: 'linked_gif', url: availability === 'automatic' ? url : replacementUrl,
        alt: expression.label, attribution: expression.attribution };
    });
  const { root, setPostedGifRevision } = await mountStudio({ subPath: 'work/scratch', comments, resolveExpression,
    workAction: async id => {
      if (id === 'discussion.read') return messagePage;
      throw new Error(id);
    },
  });
  await act(async () => root.querySelector<HTMLButtonElement>('.dce-pin')!.click());
  const thread = await vi.waitFor(() => {
    expect(resolveExpression).toHaveBeenCalledWith({ expression, consent: false }, expect.anything());
    const mounted = root.querySelector('.dce-thread');
    expect(mounted?.querySelector('img.dce-expr-gif')?.getAttribute('src'), mounted?.textContent ?? undefined).toBe(url);
    return mounted;
  });

  availability = 'ask';
  await setPostedGifRevision(1);

  expect(root.querySelector('.dce-thread')).toBe(thread);
  expect(thread?.querySelector('img.dce-expr-gif')).toBeNull();
  const loadGif = thread?.querySelector<HTMLButtonElement>('button[data-action="load-gif"]');
  expect(loadGif).toBeTruthy();
  await act(async () => loadGif!.click());
  expect(thread?.querySelector('img.dce-expr-gif')?.getAttribute('src')).toBe(replacementUrl);

  availability = 'withdrawn';
  await setPostedGifRevision(2);
  expect(thread?.querySelector('img.dce-expr-gif')).toBeNull();
  expect(thread?.textContent).toContain('GIF unavailable');

  availability = 'ask';
  await setPostedGifRevision(3);
  expect(root.querySelector('.dce-thread')).toBe(thread);
  expect(thread?.querySelector('img.dce-expr-gif')?.getAttribute('src')).toBe(replacementUrl);
});

/** The Studio's rarer actions (Refresh checkout, Commit) live in the band's "…". */
async function openMore(root: HTMLElement) {
  await act(async () => root.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
}

function button(root: HTMLElement, label: string) {
  const match = [...root.querySelectorAll('button')].find(
    (item) =>
      (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label,
  );
  expect(match, label).toBeDefined();
  return match!;
}

it('saves selected Home assets as one reusable Asset Pack from the import preview', async () => {
  const { root, executeAction, openResource } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' } });
  const picker = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>';
  const file = new File([], 'square.svg', { type: 'image/svg+xml' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
  Object.defineProperty(picker, 'files', { value: [file] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  expect(executeAction.mock.calls.some(([id]) => id === 'artifact.create')).toBe(false);
  const licence = root.querySelector<HTMLInputElement>('input[name="licence"]')!;
  licence.value = 'CC0-1.0';
  await act(async () => button(root, 'Save as Asset Pack').click());
  const saved = ArtifactActionInputSchemasV1['artifact.create'].parse(executeAction.mock.calls.find(([id]) => id === 'artifact.create')?.[1]);
  expect(saved.header).toMatchObject({ kind: 'asset_pack.v1', title: 'square' });
  if (!('body' in saved)) throw new Error('Expected the installed pack body');
  const body: unknown = JSON.parse(saved.body);
  expect(body).toMatchObject({ rights: { label: 'CC0-1.0' }, items: [expect.objectContaining({
    mediaType: 'image/svg+xml', contentBase64: encodeBase64(new TextEncoder().encode(svg)),
  })] });
  await act(async () => button(root, 'Open pack').click());
  expect(openResource).toHaveBeenCalledWith({ kind: 'artifact', artifactId: 'imported' }, expect.anything());
});

it.each([false, true])('retries a partially saved attributed import (changed name: %s)', async changed => {
  const installed: string[] = [];
  let refuseSecond = true;
  const { root } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' },
    artifactUpload: {
      stage() { throw new Error('These small packs save inline'); },
      async create(input) {
        const { header } = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
        if (header.title === 'Imported assets — Second author' && refuseSecond) {
          refuseSecond = false;
          throw new Error('Second pack could not be saved.');
        }
        installed.push(header.title!);
        return { artifactId: `pack-${installed.length}`, revision: { headerVersion: 1, bodyVersion: 1 } };
      },
    },
  });
  const encoder = new TextEncoder();
  const archive = async (author: string) => {
    const bytes = await writeZipEntriesV1([
      { path: 'info.json', bytes: encoder.encode(JSON.stringify({ author: { name: author } })) },
      { path: 'mark.svg', bytes: encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>') },
    ]);
    const file = new File([], `${author}.zip`, { type: 'application/zip' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => Uint8Array.from(bytes).buffer });
    return file;
  };
  const picker = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  Object.defineProperty(picker, 'files', { value: await Promise.all(['First author', 'Second author'].map(archive)) });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  await act(async () => button(root, 'Save as Asset Pack').click());
  expect(root.querySelector('[role=alert]')?.textContent).toBe('Second pack could not be saved.');
  expect(installed).toEqual(['Imported assets — First author']);
  expect(button(root, 'Open pack')).toBeTruthy();

  if (changed) root.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'New pack';
  await act(async () => button(root, 'Save as Asset Pack').click());
  expect(installed).toEqual(changed
    ? ['Imported assets — First author', 'New pack — First author', 'New pack — Second author']
    : ['Imported assets — First author', 'Imported assets — Second author']);
});

it('imports Home images as one populated Design Work and leaves no Work for an invalid batch', async () => {
  let staged: Extract<PluginHostedWebArtifactBinaryOperationV1, { operation: 'artifact.blob.stage' }>['arguments'][0] | undefined;
  let bytes: Uint8Array | undefined;
  const persist = vi.fn(async (value: unknown) => {
    const request = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
    expect(request).toMatchObject({ artifactId: staged?.artifactId, uploadHandle: staged?.uploadHandle });
    expect(Object.keys(request)).toEqual(expect.arrayContaining(['artifactId', 'header', 'uploadHandle']));
    expect(JSON.stringify(request).length).toBeLessThan(1024);
    expect(staged?.expectedRevision).toBeUndefined();
    bytes = staged ? decodeBase64(staged.base64) : undefined;
    return { artifactId: 'scratch', revision: { headerVersion: 1, bodyVersion: 1 } };
  });
  const { root, replacePageLocation } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' },
    artifactUpload: {
      stage(operation) {
        staged = operation.arguments[0];
        return staged.uploadHandle;
      },
      create: persist,
    },
  });
  const imageInput = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  const file = (name: string, data: Uint8Array<ArrayBuffer>, type = 'image/png') => {
    const image = new File([], name, { type });
    Object.defineProperty(image, 'arrayBuffer', { value: async () => data.buffer });
    return image;
  };
  const svg = (color: string) => new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="${color}"/><!--${' '.repeat(38 * 1024 * 1024)}--></svg>`,
  );
  const hero = file('hero.png', Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
  const select = async (files: readonly File[]) => {
    Object.defineProperty(imageInput, 'files', { value: files, configurable: true });
    await act(async () => imageInput.dispatchEvent(new Event('change', { bubbles: true })));
  };
  await select([hero, file('corrupt.png', Uint8Array.of(1, 2))]);
  expect(root.querySelector('[role=alert]')?.textContent).toContain('does not match its file type');
  expect(persist).not.toHaveBeenCalled();
  expect(staged).toBeUndefined();
  const first = svg('red');
  const second = svg('blue');
  // Base64 alone would exceed the external Action route's 100 MiB JSON cap.
  expect([first, second].reduce((length, asset) => length + 4 * Math.ceil(asset.length / 3), 0))
    .toBeGreaterThan(100 * 1024 * 1024);
  await select([file('hero.svg', first, 'image/svg+xml'), file('logo.svg', second, 'image/svg+xml')]);
  expect(persist).not.toHaveBeenCalled();
  await act(async () => button(root, 'Import into design').click());
  expect(persist).toHaveBeenCalledOnce();
  const content = decodeDesignPackageV1(bytes!);
  const saved = DesignWorkV1Schema.parse(JSON.parse(content.snapshot));
  expect(Object.values(saved.frames).flatMap(frame => Object.values(frame.layerTree.nodes))).toEqual([
    expect.objectContaining({ tag: 'img', attributes: expect.objectContaining({ alt: 'hero.svg' }), assetId: saved.assets[0] }),
    expect.objectContaining({ tag: 'img', attributes: expect.objectContaining({ alt: 'logo.svg' }), assetId: saved.assets[1] }),
  ]);
  expect(content.assets.get(saved.assets[0]!)?.bytes.byteLength).toBe(first.length);
  expect(content.assets.get(saved.assets[1]!)?.bytes.byteLength).toBe(second.length);
  expect(replacePageLocation).toHaveBeenCalledWith('work/scratch', expect.objectContaining({ signal: expect.anything() }));
});

it('previews editable SVG losses before creating layers and offers Keep original recovery', async () => {
  let bytes: Uint8Array | undefined;
  const persist = vi.fn(async () => ({ artifactId: 'scratch', revision: { headerVersion: 1, bodyVersion: 1 } }));
  const { root } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' },
    artifactUpload: {
      stage(operation) {
        bytes = decodeBase64(operation.arguments[0].base64);
        return operation.arguments[0].uploadHandle;
      },
      create: persist,
    },
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>danger()</script><path d="M1 1L4 4" onclick="danger()" style="fill:red;position:fixed;cursor:crosshair"/></svg>';
  const image = new File([], 'badge.svg', { type: 'image/svg+xml' });
  Object.defineProperty(image, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
  const imageInput = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  Object.defineProperty(imageInput, 'files', { value: [image], configurable: true });
  await act(async () => imageInput.dispatchEvent(new Event('change', { bubbles: true })));
  expect(persist).not.toHaveBeenCalled();
  const mode = (value: string) => root.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
  await act(async () => mode('editable').click());
  expect(root.textContent).toContain('badge.svg');
  expect(root.textContent).toContain('script');
  expect(root.textContent).toContain('onclick');
  expect(root.textContent).toContain('cursor');
  await act(async () => mode('keep-original').click());
  expect(root.textContent).not.toContain('onclick');
  await act(async () => mode('editable').click());
  await act(async () => button(root, 'Import into design').click());
  expect(persist).toHaveBeenCalledOnce();
  const content = decodeDesignPackageV1(bytes!);
  const saved = DesignWorkV1Schema.parse(JSON.parse(content.snapshot));
  const layers = Object.values(saved.frames).flatMap(frame => Object.values(frame.layerTree.nodes));
  expect(layers).toMatchObject([{ tag: 'svg' }, { tag: 'path', attributes: { d: 'M1 1L4 4' }, styles: { fill: 'red' } }]);
  expect(layers[1]).not.toHaveProperty('attributes.onclick');
  expect(content.assets.size).toBe(0);
});

it('shows the typed import refusal and retries with the retained file', async () => {
  const presentActionFailure = vi.fn(async (_failure: unknown) => ({
    reason: 'No machine could run this.', nextStep: 'Choose an online machine, or add one first.', technicalDetails: [],
  }));
  type StagedUpload = Extract<PluginHostedWebArtifactBinaryOperationV1, { operation: 'artifact.blob.stage' }>['arguments'][0];
  let staged: StagedUpload | undefined;
  const persist = vi.fn(async (value: unknown) => {
    const request = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
    expect(request).toMatchObject({ uploadHandle: staged?.uploadHandle });
    return { artifactId: 'scratch', revision: { headerVersion: 1, bodyVersion: 1 } };
  });
  persist.mockRejectedValueOnce(new PluginError({ code: 'target_unavailable' }));
  const { root, replacePageLocation } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' },
    presentActionFailure,
    artifactUpload: {
      stage(operation) {
        staged = operation.arguments[0];
        return staged.uploadHandle;
      },
      create: persist,
    },
  });
  const imageInput = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>');
  const file = new File([], 'square.svg', { type: 'image/svg+xml' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
  Object.defineProperty(imageInput, 'files', { value: [file] });
  await act(async () => imageInput.dispatchEvent(new Event('change', { bubbles: true })));
  const confirm = button(root, 'Import into design');
  await act(async () => confirm.click());

  expect(persist).toHaveBeenCalledOnce();
  expect(root.querySelector('[role=alert]')?.textContent)
    .toBe('No machine could run this. Choose an online machine, or add one first.');
  expect(presentActionFailure).toHaveBeenCalledWith({ ok: false, errorCode: 'target_unavailable' }, expect.anything());
  expect(replacePageLocation).not.toHaveBeenCalledWith('work/scratch', expect.anything());
  expect(root.querySelector('[aria-label="Import preview"]')?.textContent).toContain('square.svg');
  expect(confirm.disabled).toBe(false);

  await act(async () => confirm.click());
  expect(persist).toHaveBeenCalledTimes(2);
  expect(replacePageLocation).toHaveBeenCalledWith('work/scratch', expect.objectContaining({ signal: expect.anything() }));
  const content = decodeDesignPackageV1(decodeBase64(staged!.base64));
  // Compare bytes, not the realm that allocated them.
  expect([...content.assets.values()].map(asset => [...asset.bytes])).toEqual([[...bytes]]);
});

const REPO = { kind: 'repo', workspaceId: 'ws', machineId: 'desktop', path: '.happier/designs/pricing/work.json' } as const;
// The host keeps a page location as plain segments: an escaped slash does not survive a reload.
const REPO_PATH = `repo-work/ws/desktop/${REPO.path}`;
const FRAME = 'pricing-page';
const FILE = 'frames/pricing.html';
const repoBasis = (hash: string) => ({ manifestHash: 'a'.repeat(64), files: { [FILE]: hash.repeat(64) } });

function repoWork(text: string, frameRevision: number, extraMarkup = '') {
  const work = createPricingWork();
  work.frames[FRAME] = {
    ...work.frames[FRAME]!,
    frameRevision,
    layerTree: importDesignHtml(`<div data-node-id="headline">${text}</div>${extraMarkup}`, {
      repo: { issue: () => {}, frameStyles: () => {} },
    }),
  };
  return work;
}

it('adds and applies a checkout font through Typography', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-font-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const work = repoWork('Pricing', 1);
  work.frames[FRAME]!.layerTree = importDesignHtml('<p data-node-id="headline" data-name="Headline" style="font-family: system-ui, sans-serif">Pricing</p>', {
    repo: { issue: () => {}, frameStyles: () => {} },
  });
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Checkout design', work });
  const { repoSaveBasis } = await openDesignRepoWork(checkout, REPO, { includeAssets: 'scene' });

  const accountScope = { serverId: 'home', accountId: 'designer' };
  const fontUrl = 'https://fonts.gstatic.com/s/example/latin.woff2';
  const face = Uint8Array.of(119, 79, 70, 50);
  const family = 'Playfair Display';
  const request = vi.fn(async ({ url }: { url: string }) => ({
    status: 200, headers: {}, body: url === fontUrl ? face : new TextEncoder()
      .encode(`@font-face { font-family: '${family}'; src: url(${fontUrl}) format('woff2'); }`),
  }));
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
    http: createPluginHttpFixture({ request }),
  } });
  const invokeDaemon = (id: string, value: JsonValue) => daemon.invokeAction(id, value, {
    surface: 'plugin', requesterAccount: { accountId: accountScope.accountId },
  });
  const actions = { async execute(id: string | { localId: string }, value: JsonValue, options?: ActionExecutionOptions) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return invokeDaemon(id.localId, value);
  } } as ActionsService;
  const storage = { account: { kv: { async get() { return null; } } } } as unknown as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  let acceptLayerWrite!: (result: Promise<unknown>) => void;
  const layerWrite = new Promise<unknown>(resolve => { acceptLayerWrite = resolve; });
  const workAction: NonNullable<StudioScenario['workAction']> = (id, value, options) => {
    if (id === DESIGN_ACTION_IDS.fontsAdd) {
      expect(value).toEqual({ ref: REPO, repoSaveBasis, family });
      expect(options?.externalActionTarget).toEqual({ kind: 'machine', machineId: REPO.machineId });
      return invokeDaemon(id, value as JsonValue);
    }
    const result = account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
    if (id === DESIGN_ACTION_IDS.edit) acceptLayerWrite(result);
    return result;
  };
  await expect(invokeDaemon(DESIGN_ACTION_IDS.fontsAdd, {
    ref: { ...REPO, workspaceId: 'another-checkout' }, repoSaveBasis, family,
  })).rejects.toMatchObject({ code: 'source_unavailable' });
  expect(request).not.toHaveBeenCalled();

  const studio = await mountStudio({ subPath: REPO_PATH, workAction });
  const layer = await vi.waitFor(() => {
    const row = [...studio.root.querySelectorAll<HTMLElement>('[role=treeitem]')].find(item => item.textContent?.includes('Headline'));
    expect(row).toBeDefined();
    return row!;
  });
  await act(async () => layer.click());
  await act(async () => button(studio.root, 'Font: system-ui').click());
  const picker = studio.root.querySelector('[role=dialog][aria-label=Font]')!;
  expect(picker).not.toBeNull();
  await typeInto(picker.querySelector<HTMLInputElement>('[aria-label="Search fonts"]')!, family);
  const choose = [...picker.querySelectorAll<HTMLButtonElement>('[role=option]')]
    .find(row => row.querySelector('.t')?.textContent === family);
  expect(choose).toBeDefined();
  await act(async () => {
    choose!.click();
    await expect(layerWrite).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
  });

  const path = join(directory, REPO.path);
  const manifest = decodeDesignRepoManifest(await readFile(path)).value;
  expect(manifest.fontFaces).toMatchObject([{ family }]);
  const file = manifest.assets[manifest.fontFaces[0]!.assetId]!.file;
  expect([...await readFile(join(dirname(path), file))]).toEqual([...face]);
  const html = await readFile(join(dirname(path), manifest.frames[FRAME]!.file), 'utf8');
  expect(html).toContain(family);
  expect(repoHeadline(studio.root).style.fontFamily).toContain(family);
  await studio.unmount();
  const reopened = await mountStudio({ subPath: REPO_PATH, workAction });
  expect(repoHeadline(reopened.root).style.fontFamily).toContain(family);
});

function repoOpen(work: ReturnType<typeof repoWork>, hash: string, diagnostics: readonly unknown[] = []) {
  const title = 'Pricing from Git';
  const breakpoints = [1440, 390];
  return { ref: REPO, work, title, header: { title, kind: work.kind }, breakpoints,
    breakpointProjection: { breakpoints, personalBreakpoints: [] }, repoSaveBasis: repoBasis(hash), diagnostics };
}

function repoHeadline(root: HTMLElement) {
  const layer = root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer]');
  expect(layer).toBeDefined();
  return layer!;
}

function setRepoHeadline(root: HTMLElement, text: string) {
  return setRepoLayerText(repoHeadline(root), text);
}

async function setRepoLayerText(layer: HTMLElement, text: string) {
  await act(async () => {
    layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
    layer.textContent = text;
    layer.dispatchEvent(new FocusEvent('blur'));
  });
}


it.each(['route', 'project file', 'session file'] as const)(
  'keeps the repo Work editor mounted through a fine-pointer warm resize from %s', async entry => {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === '(pointer: fine)' || query === '(hover: hover)', media: query,
    onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
  })));
  const pointer = () => ['(pointer: fine)', '(pointer: coarse)', '(hover: hover)'].map(query => matchMedia(query).matches);
  const originalPointer = pointer();
  const head = repoOpen(repoWork('Warm resize retained headline', 58), '1');
  const { root, executeAction } = await mountStudio({ width: 1440,
    ...(entry === 'route' ? { subPath: REPO_PATH } : { fileViewer: {
      owner: entry === 'project file' ? 'project' as const : 'session' as const, checkout: REPO,
    } }),
    async workAction(id) {
      if (id === DESIGN_ACTION_IDS.read) return head;
      throw new Error(id);
    },
  });
  const mountedWork = root.querySelector('#work')!;
  const mountedDocument = mountedWork.ownerDocument;
  const dark = () => root.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Dark"]')!;
  expect(dark()).not.toBeNull();
  await act(async () => dark().click());
  expect(dark().getAttribute('aria-checked')).toBe('true');
  expect(mountedWork.querySelector('.dce-band')).not.toBeNull();
  for (const width of [390, 1440]) {
    await act(async () => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
    expect(root.querySelector('#work')).toBe(mountedWork);
    expect(mountedWork.ownerDocument).toBe(mountedDocument);
    expect(mountedWork.isConnected).toBe(true);
    expect(pointer()).toEqual(originalPointer);
    expect(Boolean(mountedWork.querySelector('.dce-touch [aria-label="Design canvas"]'))).toBe(width === 390);
    expect(repoHeadline(root).textContent).toBe('Warm resize retained headline');
  }
  expect(dark().getAttribute('aria-checked')).toBe('true');
  expect(mountedWork.querySelector('.dce-band')).not.toBeNull();
  expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.read)).toHaveLength(1);
});

it('keeps the repository import form and its draft through a warm resize', async () => {
  const { root } = await mountStudio({ width: 1440, subPath: REPO_PATH,
    async workAction(id) {
      if (id === DESIGN_ACTION_IDS.read) return repoOpen(repoWork('In Git', 58), '1');
      throw new Error(id);
    },
  });
  const uploads = await openInsertPanel(root, 'uploads');
  await act(async () => insertChoice(uploads, 'Import assets…').click());
  const form = () => root.querySelector<HTMLFormElement>('form[aria-label="Import assets"]')!;
  const original = form();
  expect(original).not.toBeNull();
  original.querySelector<HTMLInputElement>('input[name="folder"]')!.value = 'icons/brand';
  original.querySelector<HTMLSelectElement>('select[name="folder-svg-mode"]')!.value = 'keep-original';

  for (const width of [390, 1440]) {
    await act(async () => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
    expect(root.querySelector('.dce-touch') !== null).toBe(width === 390);
    expect(form() === original).toBe(true);
    expect(new FormData(form()).get('folder')).toBe('icons/brand');
    expect(new FormData(form()).get('folder-svg-mode')).toBe('keep-original');
  }
  await act(async () => button(form(), 'Close').click());
  expect(form()).toBeNull();
});

it('saves queued repo edits against the acknowledged predecessor and keeps the draft on a Git conflict', async () => {
  const image = createDesignPackageAssetV1('image/svg+xml', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
  const initial = repoWork('In Git', 58);
  const frame = initial.frames[FRAME]!;
  const work = { ...initial, assets: [image.assetId], frames: { ...initial.frames, [FRAME]: {
    ...frame, layerTree: { roots: [...frame.layerTree.roots, 'picture'], nodes: { ...frame.layerTree.nodes,
      picture: { kind: 'element' as const, namespace: 'html' as const, tag: 'img', children: [], attributes: {}, styles: {}, assetId: image.assetId },
    } },
  } } };
  let head = { ...repoOpen(work, '1'), media: encodeDesignRepoActionMedia({ assets: [image], fontFaces: [] }) };
  const first = Promise.withResolvers<void>();
  const conflict = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  const stagedDrafts: ReturnType<typeof decodeDesignPackageV1>[] = [];
  const persistedDrafts: unknown[] = [];
  let draftUploadHandle: string | undefined;
  let reads = 0;
  const readResource = emptyBuiltSummary();
  const studio = await mountStudio({ subPath: REPO_PATH, readResource, watchResource: async () => ({ dispose() {} }), artifactUpload: {
    stage(operation) {
      const [input] = operation.arguments;
      expect(input.mime).toBe(DESIGN_PACKAGE_MIME_V1);
      stagedDrafts.push(decodeDesignPackageV1(decodeBase64(input.base64)));
      draftUploadHandle = input.uploadHandle;
      return input.uploadHandle;
    },
    async create(value) {
      persistedDrafts.push(value);
      return { artifactId: 'draft-copy' };
    },
  }, async workAction(id, value) {
    if (id === DESIGN_ACTION_IDS.read) {
      expect(value).toEqual({ ref: REPO, includeAssets: 'scene' });
      reads++;
      return head;
    }
    if (id === DESIGN_ACTION_IDS.previewPublish) return { ref: { serverId: 'home', artifactId: 'frozen-snapshot' } };
    if (id === DESIGN_ACTION_IDS.restore) {
      writes.push(value);
      expect(value).toMatchObject({ ref: REPO, repoSaveBasis: head.repoSaveBasis });
      const draft = DesignWorkV1Schema.parse((value as { draft: unknown }).draft);
      expect(draft.assets).toEqual([]);
      head = { ...repoOpen(draft, '9'), media: head.media };
      return { work: head.work, repoSaveBasis: head.repoSaveBasis };
    }
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    writes.push(value);
    if (writes.length === 1) await first.promise;
    if (writes.length === 3) {
      await conflict.promise;
      throw new PluginError({ code: 'version_mismatch', message: 'A new version is in the checkout.' });
    }
    expect(value).toMatchObject({ ref: REPO, expectedFrameRevision: head.work.frames[FRAME]!.frameRevision, repoSaveBasis: head.repoSaveBasis });
    const operations = DesignLayerEditBatchV1Schema.parse((value as { operations: unknown }).operations);
    const frameRevision = writes.length === 1 ? 17 : 39;
    const edit = editDesignWorkLayers(head.work, FRAME, operations, head.work.frames[FRAME]!.frameRevision + 1);
    edit.work.frames[FRAME]!.frameRevision = frameRevision;
    head = { ...repoOpen(edit.work, writes.length === 1 ? '2' : '3'), media: head.media };
    return { frameRevision, repoSaveBasis: head.repoSaveBasis, result: { inverse: edit.inverse } };
  } });
  expect(studio.root.querySelector('#work')?.textContent).toContain('Pricing from Git');
  expect(studio.root.querySelector('#work [aria-label="Comments"]')).toBeNull();
  expect(studio.root.querySelector('#work')?.textContent).not.toContain('History');
  await vi.waitFor(() => expect(readResource.mock.calls.map(([resource]) => resource)).toEqual([
    { hostRead: 'artifact.get', input: { artifactId: designRepoBuildArtifactId('person', REPO), includeDesignBuilds: true } },
  ]));
  expect(studio.executeAction.mock.calls.map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.read]);

  await setRepoHeadline(studio.root, 'Edit one');
  await setRepoHeadline(studio.root, 'Edit two');
  expect(repoHeadline(studio.root).textContent).toBe('Edit two');
  expect(writes).toHaveLength(1);
  await act(async () => first.resolve());
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ expectedFrameRevision: 17, repoSaveBasis: repoBasis('2') });
  expect(button(studio.root, 'Undo').disabled).toBe(false);

  await setRepoHeadline(studio.root, 'Edit three');
  await setRepoHeadline(studio.root, 'Edit four');
  head = { ...repoOpen(repoWork('From another editor', 81), '8'), media: encodeDesignRepoActionMedia({ assets: [], fontFaces: [] }) };
  await act(async () => conflict.resolve());
  expect(writes).toHaveLength(3);
  expect(reads).toBe(1);
  expect(repoHeadline(studio.root).textContent).toBe('Edit four');
  expect(button(studio.root, 'Undo').disabled).toBe(false);
  expect(studio.root.querySelector('#work [role="alert"]')?.textContent).toContain('checkout');

  await act(async () => button(studio.root, 'Undo').click());
  expect(repoHeadline(studio.root).textContent).toBe('Edit three');
  await act(async () => button(studio.root, 'Redo').click());
  expect(repoHeadline(studio.root).textContent).toBe('Edit four');
  expect(writes).toHaveLength(3);

  await act(async () => button(studio.root, 'Save copy to Happier Home').click());
  expect(stagedDrafts).toHaveLength(1);
  expect(persistedDrafts).toEqual([{
    artifactId: expect.any(String), header: { kind: head.work.kind, title: 'Pricing from Git' }, uploadHandle: draftUploadHandle,
  }]);
  const copied = DesignWorkV1Schema.parse(JSON.parse(stagedDrafts[0]!.snapshot));
  expect(Array.from(stagedDrafts[0]!.assets.get(image.assetId)!.bytes)).toEqual(Array.from(image.bytes));
  expect(Object.values(copied.frames[FRAME]!.layerTree.nodes)).toContainEqual({ kind: 'text', text: 'Edit four' });
  expect(repoHeadline(studio.root).textContent).toBe('Edit four');
  const openCopy = button(studio.root, 'Open');
  expect(openCopy.hidden).toBe(false);
  await act(async () => openCopy.click());
  expect(studio.openResource).toHaveBeenCalledWith({ kind: 'artifact', artifactId: 'draft-copy' }, expect.anything());
  expect(repoHeadline(studio.root).textContent).toBe('Edit four');
  await act(async () => button(studio.root, 'Refresh').click());
  expect(reads).toBe(2);
  expect(writes).toHaveLength(3);
  expect(repoHeadline(studio.root).textContent).toBe('From another editor');
  // jsdom has no layout: place the band's Share trigger where a browser would, so the host can hang its sheet there.
  const shareTrigger = button(studio.root, 'Share');
  shareTrigger.getBoundingClientRect = () => ({ x: 900, y: 12, width: 72, height: 32 }) as DOMRect;
  await act(async () => shareTrigger.click());
  await act(async () => [...studio.root.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
    .find(candidate => candidate.textContent?.includes('Publish frozen preview'))!.click());
  expect(studio.openResource).toHaveBeenCalledWith(
    { kind: 'design_repo_work', presentation: 'share', ref: REPO,
      name: expect.any(String), repoSaveBasis: head.repoSaveBasis },
    expect.objectContaining({ anchor: { rect: { x: 900, y: 12, width: 72, height: 32 },
      viewport: { width: window.innerWidth, height: window.innerHeight } } }),
  );
  expect(studio.executeAction.mock.calls.map(([id]) => id)).not.toContain(DESIGN_ACTION_IDS.previewPublish);
  const readsAfterShare = reads;
  expect(readsAfterShare).toBe(3);
  await act(async () => button(studio.root, 'Commit…').click());
  expect(studio.openResource).toHaveBeenCalledWith(
    { kind: 'workspace_source_control', workspaceId: REPO.workspaceId, machineId: REPO.machineId,
      folderPath: REPO.path.replace(/\/work\.json$/u, '') }, expect.anything(),
  );
  expect(writes).toHaveLength(3);

  expect(button(studio.root, 'Undo').disabled).toBe(false);
  await act(async () => button(studio.root, 'Undo').click());
  expect(repoHeadline(studio.root).textContent).toBe('Edit four');
  expect(writes).toHaveLength(3);
  expect(reads).toBe(readsAfterShare);

  await act(async () => button(studio.root, 'Redo').click());
  expect(repoHeadline(studio.root).textContent).toBe('From another editor');
  expect(writes).toHaveLength(3);

  await act(async () => button(studio.root, 'Undo').click());
  await setRepoHeadline(studio.root, 'Edit five');
  expect(writes).toHaveLength(4);
  expect(writes[3]).toMatchObject({ ref: REPO, repoSaveBasis: repoBasis('8') });
  expect(repoHeadline(studio.root).textContent).toBe('Edit five');
});

it.each(['save the draft', 'save a draft under a new full lock', 'edit a sibling of a draft under a new full lock',
  'save text under a new style lock', 'save a draft after an ordinary unlock', 'type twice while saving the restored draft', 'delete after Undo', 'delete a group with an unseen child edit after Undo', 'undo and redo after Refresh on touch',
  'reconnect to a confirmed edit', 'reconnect to an externally changed frame', 'a mounted agent edit after Refresh', 'a mounted agent edit observed before its receipt', 'a late agent receipt after another frame changes', 'the first read after a mounted agent edit fails', 'a pending frame edit in the agent context', 'parameter undo after Refresh', 'parameter undo after return', 'parameter redo after Refresh', 'an ordinary save and Refresh', 'conflicting layer order', 'refresh after replacing a photo', 'return after replacing a photo', 'replay a picture after a new manifest', 'refuse a changed history picture after a new manifest', 'a paragraph put in front of a hand-written one',
  'checkout reorders CSS', 'draft reorders CSS', 'refresh after replacing a photo beside a changed frame', 'two conflicts in a row', 'an edit beside a frame somebody else changed',
  'save text over a replaced photo', 'edit text over a replaced photo', 'save text over a photo replaced at the same path',
  'edit text over a photo replaced at the same path', 'fill with a replacement photo', 'undo and redo consecutive picture fills', 'reselect an indexed Fill picture', 'refuse changed bytes of an indexed Fill picture', 'confirm only the reviewed checkout markup', 'type during Add viewport', 'type during Add Page', 'a peer binds an indexed photo before Add Page', 'the picture read fails after Add Page', 'Refresh fails while Add Page is waiting to reopen', 'type beside a changed frame during Add viewport', 'opens the exact manifest in Files and shows the acknowledged checkout revision'] as const)(
  'FC1 and FC2: edits a checkout Work opened from its exact manifest (%s)', async recovery => {
  const sharedParameter = recovery.startsWith('parameter ');
  const checkChrome = recovery === 'opens the exact manifest in Files and shows the acknowledged checkout revision';
  const touchHistory = recovery === 'undo and redo after Refresh on touch';
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-checkout-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const readPaths: string[] = [];
  let rejectNextFrameWrite = false;
  let beforeManifestReplace: (() => Promise<void>) | undefined;
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    readPaths.push(...paths);
    // The test hosts share a process, so project Node Buffers into this realm at the transport boundary.
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  }, async replaceFile(request: Parameters<NonNullable<typeof disk.replaceFile>>[0]) {
    if (rejectNextFrameWrite && request.path.endsWith('.html')) {
      rejectNextFrameWrite = false;
      return disk.replaceFile!({ ...request, expectedHash: '0'.repeat(64) });
    }
    if (request.path === REPO.path && beforeManifestReplace) {
      const interveningChange = beforeManifestReplace;
      beforeManifestReplace = undefined;
      await interveningChange();
    }
    return disk.replaceFile!(request);
  } };
  const conflictingOrder = recovery === 'conflicting layer order';
  const extraLayer = conflictingOrder ? '<span data-node-id="extra" data-name="Extra">Extra</span>' : '';
  const reselectFillPhoto = recovery === 'reselect an indexed Fill picture';
  const changedFillPhoto = recovery === 'refuse changed bytes of an indexed Fill picture';
  const consecutiveFill = recovery === 'undo and redo consecutive picture fills';
  const fillPhoto = recovery === 'fill with a replacement photo' || consecutiveFill || reselectFillPhoto || changedFillPhoto;
  const samePathPhotoRecovery = recovery === 'save text over a photo replaced at the same path' || recovery === 'edit text over a photo replaced at the same path';
  const savePhotoDraft = recovery === 'save text over a replaced photo' || recovery === 'save text over a photo replaced at the same path';
  const photoRecovery = samePathPhotoRecovery || savePhotoDraft || recovery === 'edit text over a replaced photo';
  const originalPhoto = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const replacementPhoto = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
  const refreshFails = recovery === 'Refresh fails while Add Page is waiting to reopen';
  const pictureReadFails = refreshFails || recovery === 'the picture read fails after Add Page';
  const peerPhoto = pictureReadFails || recovery === 'a peer binds an indexed photo before Add Page';
  const originalAsset = createDesignPackageAssetV1('image/png', decodeBase64(originalPhoto));
  const peerAsset = createDesignPackageAssetV1('image/png', decodeBase64(replacementPhoto));
  const unusedAsset = createDesignPackageAssetV1('image/gif', decodeBase64('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'));
  const unseenChildEdit = recovery === 'delete a group with an unseen child edit after Undo';
  const subtitleMarkup = unseenChildEdit ? '<strong data-node-id="caption">In the checkout</strong>' : 'In the checkout';
  const initialWork = repoWork('From Git', 58, `<span data-node-id="subtitle">${subtitleMarkup}</span>` + extraLayer);
  const unlockRecovery = recovery === 'save a draft after an ordinary unlock';
  if (unlockRecovery) {
    const headline = initialWork.frames[FRAME]!.layerTree.nodes.headline;
    if (headline?.kind !== 'element') throw new Error('Expected the checkout headline.');
    headline.attributes['data-name'] = 'Headline';
    headline.attributes['data-design-lock'] = 'full';
  }
  const cssRecovery = recovery === 'checkout reorders CSS' || recovery === 'draft reorders CSS';
  if (cssRecovery) {
    const headline = initialWork.frames[FRAME]!.layerTree.nodes.headline;
    if (headline?.kind !== 'element') throw new Error('Expected the checkout headline.');
    headline.styles = { margin: '0', 'margin-top': '8px', color: 'red' };
  }
  if (photoRecovery || fillPhoto || peerPhoto) {
    initialWork.assets.push(originalAsset.assetId);
    const tree = initialWork.frames[FRAME]!.layerTree;
    tree.roots.push('picture');
    tree.nodes.picture = {
      kind: 'element', namespace: 'html', tag: 'img', children: [],
      attributes: fillPhoto ? { 'data-design-param': 'photo' } : {}, styles: {}, assetId: originalAsset.assetId,
    };
  }
  if (fillPhoto) {
    initialWork.roots = [FRAME];
    initialWork.nodes = { [FRAME]: initialWork.nodes[FRAME]! };
    initialWork.parameters = [{ kind: 'image', key: 'photo', label: 'Photo', defaultAssetId: originalAsset.assetId }];
  }
  const otherFrame = Object.keys(initialWork.frames).find(id => id !== FRAME)!;
  if (fillPhoto) initialWork.frames = { [FRAME]: initialWork.frames[FRAME]! };
  else initialWork.frames[otherFrame] = { ...initialWork.frames[otherFrame]!, layerTree: repoWork('Launch', 58).frames[FRAME]!.layerTree };
  if (sharedParameter) {
    initialWork.parameters = [
      { kind: 'text', key: 'heading', label: 'Heading', defaultValue: 'Initial heading' },
      { kind: 'text', key: 'caption', label: 'Caption', defaultValue: 'Initial caption' },
    ];
    for (const [id, key] of [[FRAME, 'heading'], [otherFrame, 'caption']] as const) {
      const layer = initialWork.frames[id]!.layerTree.nodes.headline;
      if (layer?.kind !== 'element') throw new Error('Expected the parameter layer.');
      layer.attributes['data-design-param'] = key;
    }
  }
  if (peerPhoto) initialWork.assets.push(peerAsset.assetId, unusedAsset.assetId);
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Checkout Work', work: initialWork,
    ...(peerPhoto ? { media: { assets: [originalAsset, peerAsset, unusedAsset] } }
      : photoRecovery || fillPhoto ? { media: { assets: [originalAsset] } } : {}) });
  const manifestPath = join(directory, REPO.path);
  const manifestBytes = await readFile(manifestPath);
  const manifest = decodeDesignRepoManifest(manifestBytes).value;
  const framePath = join(dirname(manifestPath), manifest.frames[FRAME]!.file);
  const otherPath = fillPhoto ? framePath : join(dirname(manifestPath), manifest.frames[otherFrame]!.file);
  const handWritten = recovery === 'a paragraph put in front of a hand-written one';
  if (handWritten) await writeFile(framePath, '<p>AAA</p><p>BBB</p>');
  const reviewMarkup = recovery === 'confirm only the reviewed checkout markup';
  const originalMarkup = '<!-- first reviewer note -->';
  const replacedMarkup = '<!-- another author’s note -->';
  if (reviewMarkup) {
    for (const path of [framePath, otherPath]) await writeFile(path, originalMarkup + await readFile(path, 'utf8'));
  }
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: {
      readDotenv: async () => undefined,
      listDotenv: async () => undefined,
      admitCheckout: async ({ machineId, workspaceId }) =>
        machineId === REPO.machineId && workspaceId === REPO.workspaceId ? checkout : undefined,
    },
  } });
  const accountScope = { serverId: 'home', accountId: 'designer' };
  const actions = { async execute(id: string | { localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } } as ActionsService;
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  let pending: Promise<JsonValue | null> | undefined;
  // The last write: the Uploads pane may read the imported images after it, so a read never stands in for it.
  let written: Promise<JsonValue | null> | undefined;
  let folderImportReads: Promise<string[]> | undefined;
  let observeRead: ((read: { result: Promise<JsonValue | null> }) => void) | undefined;
  let observeLayerWrite: ((write: { result: Promise<JsonValue | null> }) => void) | undefined;
  const presentations: Parameters<NonNullable<PluginUiHostApi['presentActionFailure']>>[0][] = [];
  const presentation = {
    reason: 'The checkout changed after Studio opened it.',
    nextStep: 'Refresh to review the latest checkout.',
    technicalDetails: [{ key: 'conflict', label: 'Cause', value: 'version_mismatch' }],
  };
  const hostNotice = Promise.withResolvers<typeof presentation>();
  const lateNotice = Promise.withResolvers<typeof presentation>();
  const offlinePresentation = {
    reason: 'The checkout Machine is offline.',
    nextStep: 'Reconnect the Machine and try Refresh again.',
    technicalDetails: [],
  };
  let checkoutOffline = false;
  const firstSaveReceipt = Promise.withResolvers<void>();
  let holdWrite: Promise<void> | undefined;
  let holdReceipt = !sharedParameter;
  onTestFinished(() => {
    hostNotice.resolve(presentation);
    lateNotice.resolve(presentation);
    firstSaveReceipt.resolve();
  });
  const checkoutNoticeFirst = recovery === 'a mounted agent edit observed before its receipt';
  const lateAgentReceipt = recovery === 'a late agent receipt after another frame changes';
  const agentReadFails = recovery === 'the first read after a mounted agent edit fails';
  const pendingEditContext = recovery === 'a pending frame edit in the agent context';
  const mountedEdit = recovery === 'a mounted agent edit after Refresh';
  type MountedAction = Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
  let receiveMountedAction: MountedAction | undefined;
  const openStudio = () => mountStudio({ width: touchHistory ? 390 : 1440, ...(mountedEdit || checkoutNoticeFirst || lateAgentReceipt || agentReadFails || pendingEditContext || recovery === 'save the draft' ? {
    watchCurrentUiAction: async listener => {
      receiveMountedAction = listener;
      return { dispose() { receiveMountedAction = undefined; } };
    },
  } : {}), ...(checkChrome ? {
    subPath: REPO_PATH,
    launchInput: { project: {
      projectKey: 'checkout-design', name: 'Checkout Design',
      checkout: { serverId: accountScope.serverId, workspaceId: REPO.workspaceId, machineId: REPO.machineId, rootPath: directory },
    } },
  } : { fileViewer: { owner: 'project', checkout: REPO } }),
    presentActionFailure: async cause => {
      presentations.push(cause);
      if (!cause.ok && cause.errorCode === 'source_unavailable') return offlinePresentation;
      if (unseenChildEdit && !cause.ok && cause.errorCode === 'design_invalid_edit' && cause.message) {
        return { reason: cause.message, nextStep: null, technicalDetails: [] };
      }
      return presentations.filter(result => !result.ok && result.errorCode === 'version_mismatch').length === 1
        ? hostNotice.promise : lateNotice.promise;
    }, workAction: (id, value) => {
    // Nothing was built of this one; the calls watched below are the editor's own.
    if (id === DESIGN_ACTION_IDS.builtList) return Promise.resolve({ builds: [] });
    const firstRead = readPaths.length;
    const invoke = () => account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
    const hold = id === DESIGN_ACTION_IDS.viewports || id === DESIGN_ACTION_IDS.pages || id === DESIGN_ACTION_IDS.restore
      ? holdWrite : undefined;
    pending = checkoutOffline && id === DESIGN_ACTION_IDS.read
      ? Promise.reject(new PluginError({
        code: 'source_unavailable', details: { machineId: REPO.machineId, requestId: 'offline-refresh' },
        remediation: { kind: 'retry' },
      }))
      : hold ? hold.then(invoke) : invoke();
    if (id === DESIGN_ACTION_IDS.read) observeRead?.({ result: pending });
    else written = pending;
    if (id === DESIGN_ACTION_IDS.edit) observeLayerWrite?.({ result: pending });
    // The folder import's own reads; the Uploads pane then reads the new images separately.
    if (id === DESIGN_ACTION_IDS.assetsImportRepoFolder) {
      const operands = () => readPaths.slice(firstRead);
      folderImportReads = pending.then(operands, operands);
    }
    if (id === DESIGN_ACTION_IDS.edit && holdReceipt) {
      holdReceipt = false;
      return pending.then(async receipt => {
        await firstSaveReceipt.promise;
        return receipt;
      });
    }
    return pending;
  } });
  const besideChangedFrame = recovery === 'refresh after replacing a photo beside a changed frame';
  const changedHistoryPicture = recovery === 'refuse a changed history picture after a new manifest';
  const pictureAfterManifestEdit = changedHistoryPicture || recovery === 'replay a picture after a new manifest';
  const photoReversal = pictureAfterManifestEdit || besideChangedFrame || recovery === 'refresh after replacing a photo' || recovery === 'return after replacing a photo';
  const originalPhotoBytes = decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC');
  const originalPhotoId = createDesignPackageAssetV1('image/png', originalPhotoBytes).assetId;
  const readCheckout = async () => DesignRepoWorkReadResultSchema.parse(await account.invokeAction(
    DESIGN_ACTION_IDS.read, { ref: REPO, includeAssets: 'scene' }, { surface: 'agent', accountScope },
  ));
  if (photoReversal) {
    holdReceipt = false;
    const opened = await readCheckout();
    await account.invokeAction(DESIGN_ACTION_IDS.edit, {
      ref: REPO, frameId: FRAME, expectedFrameRevision: opened.work.frames[FRAME]!.frameRevision,
      repoSaveBasis: opened.repoSaveBasis, mutationId: 'place-original-photo',
      image: { mime: 'image/png', data: encodeBase64(originalPhotoBytes) },
      operations: [{ op: 'insert_layers', parentId: null, layerTree: { roots: ['picture'], nodes: { picture: {
        kind: 'element', namespace: 'html', tag: 'img', children: [],
        attributes: { 'data-name': 'Cover photo' }, styles: {}, assetId: originalPhotoId,
      } } } }],
    }, { surface: 'agent', accountScope });
  }
  let studio = await openStudio();

  expect(studio.executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.read, { ref: REPO, includeAssets: 'scene' }, expect.anything());
  await expect(pending).resolves.toMatchObject({ title: 'Checkout Work' });
  expect(studio.root.querySelector('#work')?.getAttribute('data-design-open'), studio.root.querySelector('#status')?.textContent ?? '').toBe('');
  if (sharedParameter) {
    const subtitle = studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
      ?.querySelector<HTMLElement>('[data-sc-layer="subtitle"]');
    expect(subtitle).toBeDefined();
    await setRepoLayerText(subtitle!, 'Independent text edit');
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    expect(await readFile(framePath, 'utf8')).toContain('Independent text edit');
    const headline = repoHeadline(studio.root);
    await act(async () => {
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        headline.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
      }
    });
    const defaultValue = studio.root.querySelector<HTMLTextAreaElement>('.dce-param textarea[name="default"]');
    expect(defaultValue?.value).toBe('Initial heading');
    const parameterWrite = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeLayerWrite = parameterWrite.resolve;
    await act(async () => {
      defaultValue!.value = 'My heading';
      defaultValue!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      button(studio.root, 'Save parameter').click();
      await (await parameterWrite.promise).result;
    });
    observeLayerWrite = undefined;
    const expected = (heading: string, caption: string) => [
      expect.objectContaining({ key: 'heading', defaultValue: heading }),
      expect.objectContaining({ key: 'caption', defaultValue: caption }),
    ];
    expect((await readCheckout()).work.parameters).toEqual(expected('My heading', 'Initial caption'));

    const redo = recovery === 'parameter redo after Refresh';
    const replay = async (label: 'Undo' | 'Redo') => {
      const control = button(studio.root, label);
      if (control.disabled) return;
      const write = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
      observeLayerWrite = write.resolve;
      await act(async () => {
        control.click();
        await (await write.promise).result;
      });
      observeLayerWrite = undefined;
    };
    if (redo) {
      await replay('Undo');
      expect(button(studio.root, 'Redo').disabled).toBe(false);
    }
    const beforePeer = await readCheckout();
    const peerSave = await account.invokeAction(DESIGN_ACTION_IDS.edit, {
      ref: REPO, frameId: otherFrame, expectedFrameRevision: beforePeer.work.frames[otherFrame]!.frameRevision,
      repoSaveBasis: beforePeer.repoSaveBasis, mutationId: 'peer-caption',
      operations: [{ op: 'set_parameters', parameters: beforePeer.work.parameters!.map(parameter =>
        parameter.key === 'caption' ? { ...parameter, defaultValue: 'Peer caption' } : parameter) }],
    }, { surface: 'ui', accountScope: { ...accountScope, accountId: 'peer' } });
    expect(peerSave).toMatchObject({ repoSaveBasis: expect.anything() });
    const afterPeer = await readCheckout();
    expect(afterPeer.work.frames[otherFrame]!.frameRevision).toBe(beforePeer.work.frames[otherFrame]!.frameRevision);

    const returning = recovery === 'parameter undo after return';
    const refreshed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = refreshed.resolve;
    if (returning) await studio.comeBack();
    if (!returning) await openMore(studio.root);
    await act(async () => {
      if (!returning) button(studio.root, 'Refresh checkout').click();
      await (await refreshed.promise).result;
    });
    observeRead = undefined;
    if (redo) await replay('Redo');
    expect(button(studio.root, 'Undo').disabled).toBe(false);
    await replay('Undo');
    const reopened = await readCheckout();
    expect(reopened.work.parameters).toEqual(expected(redo ? 'Initial heading' : 'My heading', 'Peer caption'));
    expect(await readFile(framePath, 'utf8')).toContain('In the checkout');
    return;
  }
  if (pendingEditContext) {
    const editCommand = () => studio.publishCurrentUiContext.mock.calls.at(-1)?.[0]?.commands
      ?.find(item => item.command.kind === 'executeAction' && item.command.action === DESIGN_ACTION_IDS.edit);
    const opened = await readCheckout();
    expect(editCommand()?.command).toMatchObject({ input: { frameId: FRAME,
      expectedFrameRevision: opened.work.frames[FRAME]!.frameRevision, repoSaveBasis: opened.repoSaveBasis } });
    await setRepoHeadline(studio.root, 'Waiting for the checkout receipt');
    await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    const durable = await readCheckout();
    expect(durable.repoSaveBasis).not.toEqual(opened.repoSaveBasis);
    expect(repoHeadline(studio.root).textContent).toBe('Waiting for the checkout receipt');
    expect.soft(editCommand(), 'The optimistic frame must not be offered as a saved edit target.').toBeUndefined();
    await act(async () => firstSaveReceipt.resolve());
    expect(editCommand()?.command).toMatchObject({ input: { frameId: FRAME,
      expectedFrameRevision: durable.work.frames[FRAME]!.frameRevision, repoSaveBasis: durable.repoSaveBasis } });
    return;
  }
  if (checkoutNoticeFirst || lateAgentReceipt || agentReadFails) {
    holdReceipt = false;
    const opened = await readCheckout();
    const frame = opened.work.frames[FRAME]!;
    const headline = frame.layerTree.nodes.headline;
    if (headline?.kind !== 'element' || !receiveMountedAction) throw new Error('Expected the mounted checkout editor.');
    const input = {
      ref: REPO, frameId: FRAME, expectedFrameRevision: frame.frameRevision, repoSaveBasis: opened.repoSaveBasis,
      mutationId: 'side-chat-headline', operations: [{ op: 'set_text', nodeId: headline.children[0]!, text: 'Agent headline' }],
    };
    const result = await account.invokeAction(DESIGN_ACTION_IDS.edit, input, { surface: 'agent', accountScope });
    expect(result).toMatchObject({ frameRevision: expect.any(Number) });
    const peerText = 'Saved on the independent frame';
    if (lateAgentReceipt) {
      const peerBasis = await readCheckout();
      const other = peerBasis.work.frames[otherFrame]!;
      const otherHeadline = other.layerTree.nodes.headline;
      if (otherHeadline?.kind !== 'element') throw new Error('Expected the independent checkout frame.');
      await account.invokeAction(DESIGN_ACTION_IDS.edit, {
        ref: REPO, frameId: otherFrame, expectedFrameRevision: other.frameRevision, repoSaveBasis: peerBasis.repoSaveBasis,
        mutationId: 'independent-frame-headline',
        operations: [{ op: 'set_text', nodeId: otherHeadline.children[0]!, text: peerText }],
      }, { surface: 'ui', accountScope: { ...accountScope, accountId: 'peer' } });
    }
    const deliver = () => receiveMountedAction!({ action: DESIGN_ACTION_IDS.edit, input, result });
    if (agentReadFails) {
      checkoutOffline = true;
      await act(async () => deliver());
      await vi.waitFor(() => expect(presentations).toContainEqual(expect.objectContaining({ errorCode: 'source_unavailable' })));
      expect(await readFile(framePath, 'utf8')).toContain('Agent headline');
      expect(repoHeadline(studio.root).textContent).toBe('From Git');
      checkoutOffline = false;
      const retry = studio.root.querySelector<HTMLButtonElement>('#retry')!;
      await act(async () => (retry.hidden ? button(studio.root, 'Refresh') : retry).click());
      await vi.waitFor(() => expect(repoHeadline(studio.root).textContent).toBe('Agent headline'));
      expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit)).toHaveLength(0);
    } else {
      await studio.comeBack();
      await vi.waitFor(() => expect(repoHeadline(studio.root).textContent).toBe('Agent headline'));
      const reads = studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.read).length;
      await act(async () => deliver());
      await act(async () => deliver());
      if (checkoutNoticeFirst) {
        expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.read)).toHaveLength(reads);
      }
    }
    if (lateAgentReceipt) {
      await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));
      const latest = await readCheckout();
      const offer = studio.publishCurrentUiContext.mock.calls.at(-1)?.[0]?.agentEdit;
      expect.soft(offer?.input).toMatchObject({ frameId: FRAME,
        expectedFrameRevision: latest.work.frames[FRAME]!.frameRevision, repoSaveBasis: latest.repoSaveBasis });
    }
    expect(button(studio.root, 'Undo').disabled, 'Undo remains available after reading the Agent edit').toBe(false);
    const replay = async (direction: 'Undo' | 'Redo') => {
      const completed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
      observeLayerWrite = completed.resolve;
      await act(async () => {
        button(studio.root, direction).click();
        const { result } = await completed.promise;
        await expect(result).resolves.toMatchObject({ frameRevision: expect.any(Number) });
      });
      observeLayerWrite = undefined;
    };
    await replay('Undo');
    expect(await readFile(framePath, 'utf8')).toContain('From Git');
    if (lateAgentReceipt) expect(await readFile(otherPath, 'utf8')).toContain(peerText);
    expect(button(studio.root, 'Undo').disabled).toBe(true);
    await replay('Redo');
    expect(await readFile(framePath, 'utf8')).toContain('Agent headline');
    if (lateAgentReceipt) expect(await readFile(otherPath, 'utf8')).toContain(peerText);
    if (agentReadFails) {
      expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit)).toHaveLength(2);
      await studio.unmount();
      studio = await openStudio();
      expect(repoHeadline(studio.root).textContent).toBe('Agent headline');
    }
    return;
  }
  if (peerPhoto) {
    const picture = () => [...studio.root.querySelectorAll(`[data-dce-placement^="${FRAME}:"]`)]
      .flatMap(placement => [...(placement.shadowRoot?.querySelectorAll('img') ?? [])])[0]?.getAttribute('src');
    expect(picture()).toBe(`data:image/png;base64,${originalPhoto}`);
    const markup = (await readFile(framePath, 'utf8')).replace(originalAsset.assetId, peerAsset.assetId);
    await writeFile(framePath, markup);
    const readStart = readPaths.length;
    checkoutOffline = pictureReadFails;
    await act(async () => button(studio.root, 'New page').click());
    await act(async () => {
      await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    });
    if (pictureReadFails) {
      await vi.waitFor(() => expect(presentations).toContainEqual(expect.objectContaining({ errorCode: 'source_unavailable' })));
      expect(picture()).toBe(`data:image/png;base64,${originalPhoto}`);
      const retry = () => studio.root.querySelector<HTMLButtonElement>('#retry')!;
      expect(retry().hidden).toBe(false);
      holdReceipt = false;
      const writes = () => studio.executeAction.mock.calls.filter(([id]) =>
        id === DESIGN_ACTION_IDS.pages || id === DESIGN_ACTION_IDS.edit);
      const savedRoots = (await readCheckout()).work.roots;
      expect(savedRoots).toHaveLength(initialWork.roots.length + 1);
      await openMore(studio.root);
      checkoutOffline = refreshFails;
      await act(async () => button(studio.root, 'Refresh checkout').click());
      if (refreshFails) {
        await vi.waitFor(() => expect(presentations.filter(result => !result.ok && result.errorCode === 'source_unavailable')).toHaveLength(2));
        expect(retry().hidden, 'Refresh failure must leave the acknowledged save reopenable').toBe(false);
        checkoutOffline = false;
        await act(async () => retry().click());
        await vi.waitFor(() => expect(picture()).toBe(`data:image/png;base64,${replacementPhoto}`));
        expect((await readCheckout()).work.roots).toEqual(savedRoots);
        expect(writes().map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.pages]);
        expect(retry().hidden).toBe(true);
        return;
      }
      await vi.waitFor(() => expect(picture()).toBe(`data:image/png;base64,${replacementPhoto}`));
      expect(writes().map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.pages]);

      await setRepoHeadline(studio.root, 'Edit waiting after Refresh');
      expect(writes().map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.pages]);
      expect(retry().hidden, 'The edit is waiting for an actionable Retry').toBe(false);
      const completed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
      observeLayerWrite = completed.resolve;
      await act(async () => {
        retry().click();
        await expect((await completed.promise).result).resolves.toMatchObject({ verdict: 'committed' });
      });
      observeLayerWrite = undefined;
      expect(writes().map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.pages, DESIGN_ACTION_IDS.edit]);
      expect((await readCheckout()).work.roots).toEqual(savedRoots);
      await studio.unmount();
      studio = await openStudio();
      expect(repoHeadline(studio.root).textContent).toBe('Edit waiting after Refresh');
      expect(picture()).toBe(`data:image/png;base64,${replacementPhoto}`);
      return;
    }
    await vi.waitFor(() => expect(picture()).toBeUndefined());
    const pricing = [...studio.root.querySelectorAll<HTMLButtonElement>('.dce-pg')]
      .find(page => page.querySelector('.t')?.textContent === 'Pricing')!;
    await act(async () => pricing.click());
    expect(await readFile(framePath, 'utf8')).toBe(markup);
    expect(readPaths.slice(readStart)).not.toContain(`${dirname(REPO.path)}/${manifest.assets[unusedAsset.assetId]!.file}`);
    await vi.waitFor(() => expect(picture()).toBe(`data:image/png;base64,${replacementPhoto}`));
    return;
  }
  const addPageWhileTyping = recovery === 'type during Add Page';
  const changedSibling = recovery === 'type beside a changed frame during Add viewport';
  if (addPageWhileTyping || changedSibling || recovery === 'type during Add viewport') {
    const held = Promise.withResolvers<void>();
    holdWrite = held.promise;
    holdReceipt = false;
    onTestFinished(held.resolve);
    await act(async () => button(studio.root, addPageWhileTyping ? 'New page' : 'Add viewport').click());
    await vi.waitFor(() => expect(written).toBeDefined());
    const structuralWrite = written;
    const changedPath = changedSibling ? otherPath : framePath;
    const external = (await readFile(changedPath, 'utf8')).replace(changedSibling ? 'Launch' : 'From Git', 'External headline');
    await writeFile(changedPath, external);
    await setRepoHeadline(studio.root, 'Waiting local edit');
    expect(repoHeadline(studio.root).textContent).toBe('Waiting local edit');
    expect(written).toBe(structuralWrite);
    await act(async () => {
      held.resolve();
      await expect(structuralWrite).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    });
    if (changedSibling) {
      await vi.waitFor(() => expect(written).not.toBe(structuralWrite));
      await act(async () => { await expect(written).resolves.toMatchObject({ verdict: 'committed' }); });
      expect(await readFile(framePath, 'utf8')).toContain('Waiting local edit');
    } else {
      await vi.waitFor(async () => {
        expect(await readFile(framePath, 'utf8')).toBe(external);
        expect(studio.root.querySelector('[role=alert]')?.textContent).toContain('checkout changed');
      });
    }
    expect(await readFile(changedPath, 'utf8')).toBe(external);
    return;
  }
  if (reviewMarkup) {
    const file = manifest.frames[FRAME]!.file;
    const siblingFile = manifest.frames[otherFrame]!.file;
    const confirm = (file: string) => studio.root.querySelector<HTMLButtonElement>(`[aria-label="Edit stripped preview for ${file}"]`);
    await act(async () => confirm(file)!.click());
    await act(async () => confirm(siblingFile)!.click());
    await writeFile(framePath, (await readFile(framePath, 'utf8')).replace(originalMarkup, replacedMarkup).replace('From Git', 'After review'));
    await act(async () => button(studio.root, 'New page').click());
    await act(async () => {
      await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    });
    await vi.waitFor(() => expect(confirm(file), studio.root.querySelector('#status')?.textContent ?? '').not.toBeNull());
    expect(confirm(siblingFile)).toBeNull();
    const pricing = [...studio.root.querySelectorAll<HTMLButtonElement>('.dce-pg')]
      .find(page => page.querySelector('.t')?.textContent === 'Pricing')!;
    await act(async () => pricing.click());
    const headline = () => [...studio.root.querySelectorAll(`[data-dce-placement^="${FRAME}:"]`)]
      .flatMap(placement => [...(placement.shadowRoot?.querySelectorAll<HTMLElement>('[data-sc-layer]') ?? [])])[0]!;
    const layer = headline();
    expect(layer?.textContent).toBe('After review');
    await act(async () => layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true })));
    expect(layer.hasAttribute('contenteditable')).toBe(false);
    expect(await readFile(framePath, 'utf8')).toContain(replacedMarkup);
    await act(async () => confirm(file)!.click());
    const addedPage = written;
    await setRepoLayerText(headline(), 'Reviewed edit');
    await vi.waitFor(() => expect(written).not.toBe(addedPage));
    await act(async () => { await expect(written).resolves.toMatchObject({ verdict: 'committed' }); });
    const savedMarkup = await readFile(framePath, 'utf8');
    expect(savedMarkup).toContain('Reviewed edit');
    expect(savedMarkup).not.toContain(replacedMarkup);
    expect(confirm(file)).toBeNull();
    const savedLayer = headline();
    await act(async () => savedLayer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true })));
    expect(savedLayer.getAttribute('contenteditable')).toBe('plaintext-only');
    expect(await readFile(otherPath, 'utf8')).toContain(originalMarkup);
    return;
  }
  if (fillPhoto) {
    holdReceipt = false;
    const fillPicture = async (data: string) => {
      await act(async () => button(studio.root, 'Fill').click());
      const picker = studio.root.querySelector<HTMLInputElement>('input[aria-label="Replace Photo"]')!;
      const bytes = Uint8Array.from(decodeBase64(data));
      const file = new File([bytes], 'replacement.png', { type: 'image/png' });
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
      await act(async () => {
        Object.defineProperty(picker, 'files', { value: [file] });
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const create = button(studio.root, 'Create design');
      expect(create.disabled, studio.root.querySelector('#work')?.textContent ?? '').toBe(false);
      const previous = written;
      await act(async () => create.click());
      await vi.waitFor(() => expect(written).not.toBe(previous));
      return { result: written! };
    };
    await expect((await fillPicture(replacementPhoto)).result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    const reopened = await readCheckout();
    const sceneMedia = decodeDesignRepoActionMedia(DesignRepoActionMediaSchema.parse(reopened.media));
    const replacement = createDesignPackageAssetV1('image/png', decodeBase64(replacementPhoto));
    expect(sceneMedia.assets.has(replacement.assetId)).toBe(true);
    const [frameId] = Object.keys(reopened.work.frames);
    expect(Object.values(reopened.work.frames[frameId!]!.layerTree.nodes)
      .some(layer => layer.kind === 'element' && layer.tag === 'img' && layer.assetId === replacement.assetId)).toBe(true);
    await act(async () => button(studio.root, 'Design').click());
    const canvasPhoto = () => studio.root.querySelector(`[data-dce-placement^="${frameId}:"]`)
      ?.shadowRoot?.querySelector('img[data-sc-layer]');
    await vi.waitFor(() => expect(canvasPhoto()?.getAttribute('src'), studio.root.querySelector('#work')?.textContent ?? '')
      .toBe('data:image/png;base64,' + replacementPhoto));
    if (consecutiveFill) {
      expect(sceneMedia.assets.has(originalAsset.assetId)).toBe(false);
      const thirdPhoto = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII=';
      const expectPicture = async (data: string) => {
        const { assetId } = createDesignPackageAssetV1('image/png', decodeBase64(data));
        const latest = await readCheckout();
        expect(latest.work.parameters).toContainEqual(expect.objectContaining({ defaultAssetId: assetId }));
        expect(latest.work.frames[frameId!]!.layerTree.nodes.picture).toMatchObject({ assetId });
        await vi.waitFor(() => expect(canvasPhoto()?.getAttribute('src')).toBe('data:image/png;base64,' + data));
      };
      await expect((await fillPicture(thirdPhoto)).result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
      await act(async () => button(studio.root, 'Design').click());
      await expectPicture(thirdPhoto);
      await act(async () => button(studio.root, 'New page').click());
      await vi.waitFor(async () => expect(Object.keys((await readCheckout()).work.nodes)).toHaveLength(2));
      await act(async () => studio.root.querySelector<HTMLButtonElement>('button.dce-pg')!.click());
      await vi.waitFor(() => expect(canvasPhoto()?.getAttribute('src')).toBe('data:image/png;base64,' + thirdPhoto));
      for (const [direction, picture] of [
        ['Undo', replacementPhoto], ['Undo', originalPhoto], ['Redo', replacementPhoto], ['Redo', thirdPhoto],
      ] as const) {
        const written = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
        observeLayerWrite = written.resolve;
        await act(async () => {
          expect(button(studio.root, direction).disabled).toBe(false);
          button(studio.root, direction).click();
          await expect((await written.promise).result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
        });
        observeLayerWrite = undefined;
        await expectPicture(picture);
      }
      await studio.unmount();
      studio = await openStudio();
      await expectPicture(thirdPhoto);
      expect(Object.keys((await readCheckout()).work.nodes)).toHaveLength(2);
      return;
    }
    await studio.unmount();
    studio = await openStudio();
    expect(canvasPhoto()?.getAttribute('src')).toBe('data:image/png;base64,' + replacementPhoto);
    if (reselectFillPhoto || changedFillPhoto) {
      expect(sceneMedia.assets.has(originalAsset.assetId)).toBe(false);
      const manifestOnDisk = await readFile(manifestPath, 'utf8');
      const currentManifest = decodeDesignRepoManifest(Buffer.from(manifestOnDisk)).value;
      const indexedPhotoPath = join(dirname(manifestPath), currentManifest.assets[originalAsset.assetId]!.file);
      if (changedFillPhoto) await writeFile(indexedPhotoPath, replacement.bytes);
      const { result } = await fillPicture(originalPhoto);
      if (changedFillPhoto) {
        await expect(result).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(await readFile(manifestPath, 'utf8')).toBe(manifestOnDisk);
        expect(await readFile(indexedPhotoPath)).toEqual(Buffer.from(replacement.bytes));
      } else {
        await expect(result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
        const reread = await readCheckout();
        expect(reread.work.parameters).toContainEqual(expect.objectContaining({ defaultAssetId: originalAsset.assetId }));
        await act(async () => button(studio.root, 'Design').click());
        await vi.waitFor(() => expect(canvasPhoto()?.getAttribute('src')).toBe('data:image/png;base64,' + originalPhoto));
        const undone = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
        observeLayerWrite = undone.resolve;
        await act(async () => {
          expect(button(studio.root, 'Undo').disabled).toBe(false);
          button(studio.root, 'Undo').click();
          await expect((await undone.promise).result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
        });
        observeLayerWrite = undefined;
        await vi.waitFor(() => expect(canvasPhoto()?.getAttribute('src')).toBe('data:image/png;base64,' + replacementPhoto));
        await studio.unmount();
        studio = await openStudio();
        expect(canvasPhoto()?.getAttribute('src')).toBe('data:image/png;base64,' + replacementPhoto);
      }
    }
    return;
  }
  if (photoRecovery) {
    holdReceipt = false;
    const opened = DesignRepoWorkReadResultSchema.parse(await pending);
    const replacement = createDesignPackageAssetV1('image/png', decodeBase64(replacementPhoto));
    const canvasPhoto = () => studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
      ?.querySelector('[data-sc-layer="picture"]')?.getAttribute('src');
    expect(canvasPhoto()).toBe(`data:image/png;base64,${originalPhoto}`);
    if (samePathPhotoRecovery) {
      await writeFile(join(dirname(manifestPath), manifest.assets[originalAsset.assetId]!.file), replacement.bytes);
      await writeFile(framePath, (await readFile(framePath, 'utf8')).replace('In the checkout', 'Their subtitle'));
    } else {
      await account.invokeAction(DESIGN_ACTION_IDS.edit, {
        ref: REPO, frameId: FRAME, expectedFrameRevision: opened.work.frames[FRAME]!.frameRevision,
        repoSaveBasis: opened.repoSaveBasis, mutationId: 'replace-checkout-photo',
        operations: [{ op: 'set_asset', nodeId: 'picture', assetId: replacement.assetId }],
        image: { mime: 'image/png', data: replacementPhoto },
      }, { surface: 'agent', accountScope });
    }
    await setRepoHeadline(studio.root, 'Unsaved draft');
    await act(async () => { await expect(written).rejects.toMatchObject({ code: 'version_mismatch' }); });
    await act(async () => hostNotice.resolve(presentation));
    const refreshed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = refreshed.resolve;
    await act(async () => {
      button(studio.root, 'Refresh').click();
      await (await refreshed.promise).result;
    });
    expect(canvasPhoto()).toBe(`data:image/png;base64,${replacementPhoto}`);
    await act(async () => button(studio.root, 'Undo').click());
    expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
    expect(canvasPhoto()).toBe(`data:image/png;base64,${originalPhoto}`);
    if (savePhotoDraft) {
      await act(async () => button(studio.root, 'Save draft').click());
    } else {
      await setRepoHeadline(studio.root, 'Draft with another edit');
    }
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    const diskRead = DesignRepoWorkReadResultSchema.parse(await account.invokeAction(DESIGN_ACTION_IDS.read,
      { ref: REPO, includeAssets: 'scene' }, { surface: 'agent', accountScope }));
    const savedAssetId = samePathPhotoRecovery ? originalAsset.assetId : replacement.assetId;
    expect(diskRead.work.frames[FRAME]!.layerTree.nodes.picture).toMatchObject({ assetId: savedAssetId });
    const diskMedia = decodeDesignRepoActionMedia(DesignRepoActionMediaSchema.parse(diskRead.media));
    expect(diskMedia.assets.get(savedAssetId)?.bytes).toEqual(replacement.bytes);
    expect(repoHeadline(studio.root).textContent)
      .toBe(savePhotoDraft ? 'Unsaved draft' : 'Draft with another edit');
    expect(canvasPhoto(), 'The saved draft renders the checked-out photo without another Refresh')
      .toBe(`data:image/png;base64,${replacementPhoto}`);

    // jsdom cannot rasterize this SVG. Capture the real export scene at the browser decoder boundary.
    const decoded = Promise.withResolvers<string>();
    const decode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: function (this: HTMLImageElement) {
      decoded.resolve(decodeURIComponent(this.src));
      return Promise.reject(new Error('The test browser cannot rasterize'));
    } });
    onTestFinished(() => {
      if (decode) Object.defineProperty(HTMLImageElement.prototype, 'decode', decode);
      else Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
    });
    await act(async () => button(studio.root, 'Export / Code').click());
    await act(async () => button(studio.root, 'Image').click());
    const exportScene = await decoded.promise;
    expect(exportScene).toContain(`data:image/png;base64,${replacementPhoto}`);
    expect(exportScene).not.toContain(originalPhoto);

    observeRead = undefined;
    await studio.unmount();
    studio = await openStudio();
    expect(repoHeadline(studio.root).textContent)
      .toBe(savePhotoDraft ? 'Unsaved draft' : 'Draft with another edit');
    expect(canvasPhoto()).toBe(`data:image/png;base64,${replacementPhoto}`);
    return;
  }
  if (handWritten) {
    holdReceipt = false;
    const external = '<p>XXX</p><p>AAA</p><p>BBB</p>';
    await writeFile(framePath, external);
    await setRepoHeadline(studio.root, 'LOCAL');
    await act(async () => { await expect(pending).rejects.toMatchObject({ code: 'version_mismatch' }); });
    const refreshed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = refreshed.resolve;
    await act(async () => {
      button(studio.root, 'Refresh').click();
      await (await refreshed.promise).result;
    });
    expect(repoHeadline(studio.root).textContent).toBe('XXX');
    await act(async () => button(studio.root, 'Undo').click());
    expect(repoHeadline(studio.root).textContent).toBe('LOCAL');
    await act(async () => button(studio.root, 'Save draft').click());
    expect(await readFile(framePath, 'utf8')).toBe(external);
    expect(repoHeadline(studio.root).textContent).toBe('LOCAL');
    expect(button(studio.root, 'Save copy to Happier Home').disabled).toBe(false);
    return;
  }
  expect(repoHeadline(studio.root).textContent).toBe('From Git');
  const refreshCheckout = async (label: 'Refresh' | 'Refresh checkout') => {
    const read = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = read.resolve;
    if (label === 'Refresh checkout') await openMore(studio.root);
    await act(async () => {
      button(studio.root, label).click();
      await (await read.promise).result;
    });
    observeRead = undefined;
  };
  if (unlockRecovery) {
    holdReceipt = false;
    const row = () => [...studio.root.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(item => item.textContent?.includes('Headline'));
    expect(row()).toBeDefined();
    await expect(readFile(framePath, 'utf8')).resolves.toContain('data-design-lock="full"');
    await act(async () => row()!.click());

    const unlocked = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeLayerWrite = unlocked.resolve;
    await act(async () => {
      button(studio.root, 'Unlock').click();
      await expect((await unlocked.promise).result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    });
    observeLayerWrite = undefined;
    const afterUnlock = await readFile(framePath, 'utf8');
    expect(afterUnlock).not.toContain('data-design-lock');

    // Refuse the next filesystem compare-and-swap without changing what the editor just saved.
    rejectNextFrameWrite = true;
    await setRepoHeadline(studio.root, 'Unsaved after unlock');
    await act(async () => { await expect(written).rejects.toMatchObject({ code: 'version_mismatch' }); });
    await act(async () => hostNotice.resolve(presentation));
    await expect(readFile(framePath, 'utf8')).resolves.toBe(afterUnlock);
    await refreshCheckout('Refresh');
    await act(async () => button(studio.root, 'Undo').click());
    expect(repoHeadline(studio.root).textContent).toBe('Unsaved after unlock');

    const beforeSave = written;
    await act(async () => button(studio.root, 'Save draft').click());
    expect(written).not.toBe(beforeSave);
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    await expect(readFile(framePath, 'utf8')).resolves.toBe(afterUnlock.replace('From Git', 'Unsaved after unlock'));
    return;
  }
  if (cssRecovery) {
    holdReceipt = false;
    const externalOrder = recovery === 'checkout reorders CSS';
    const raw = await readFile(framePath, 'utf8');
    const originalStyle = 'margin:0;margin-top:8px;color:red';
    expect(raw).toContain(originalStyle);
    await writeFile(framePath, raw.replace(originalStyle, externalOrder
      ? 'margin-top:8px;margin:0;color:red' : 'margin:0;margin-top:8px;color:green'));
    const row = [...studio.root.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(item => item.textContent?.includes('From Git'));
    expect(row).toBeDefined();
    await act(async () => row!.click());
    await act(async () => button(studio.root, 'Edit CSS').click());
    const css = studio.root.querySelector<HTMLTextAreaElement>('textarea[aria-label="CSS"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(css, externalOrder
        ? 'margin:0;\nmargin-top:8px;\ncolor:blue;' : 'margin-top:8px;\nmargin:0;\ncolor:red;');
      css.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(studio.root, 'Apply').click());
    await expect(written).rejects.toMatchObject({ code: 'version_mismatch' });
    await act(async () => hostNotice.resolve(presentation));
    await refreshCheckout('Refresh');
    await act(async () => button(studio.root, 'Undo').click());
    await act(async () => button(studio.root, 'Save draft').click());
    await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    const colour = externalOrder ? 'blue' : 'green';
    expect(await readFile(framePath, 'utf8')).toContain(`margin-top:8px;margin:0;color:${colour}`);
    const reopened = await readCheckout();
    const headline = reopened.work.frames[FRAME]!.layerTree.nodes.headline;
    expect(headline?.kind === 'element' && Object.entries(headline.styles))
      .toEqual([['margin-top', '8px'], ['margin', '0'], ['color', colour]]);
    await studio.unmount();
    return;
  }
  if (recovery === 'two conflicts in a row') {
    holdReceipt = false;
    let external = await readFile(framePath, 'utf8');
    const conflict = async (from: string, to: string, draft: string) => {
      external = external.replace(from, to);
      await writeFile(framePath, external);
      await setRepoHeadline(studio.root, draft);
      await act(async () => { await expect(written).rejects.toMatchObject({ code: 'version_mismatch' }); });
      await refreshCheckout('Refresh');
      expect(repoHeadline(studio.root).textContent).toBe(to);
      await act(async () => button(studio.root, 'Undo').click());
      expect(repoHeadline(studio.root).textContent).toBe(draft);
      expect(await readFile(framePath, 'utf8')).toBe(external);
    };
    external = external.replace('In the checkout', 'Written by somebody else');
    await conflict('From Git', 'Theirs', 'Mine');
    await conflict('Theirs', 'Theirs again', 'Mine again');
    await act(async () => button(studio.root, 'Save draft').click());
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    expect(await readFile(framePath, 'utf8')).toBe(external.replace('Theirs again', 'Mine again'));
    expect(repoHeadline(studio.root).textContent).toBe('Mine again');
    expect(button(studio.root, 'Redo').disabled, 'The checkout before this save is not a step to go back to').toBe(true);
    expect(studio.root.querySelector('.dce-checkout-group [role="status"]')?.textContent).not.toMatch(/unsaved/iu);
    return;
  }
  if (recovery === 'an edit beside a frame somebody else changed') {
    holdReceipt = false;
    const other = () => [...studio.root.querySelectorAll('[data-dce-placement]')]
      .find(item => item.getAttribute('data-dce-placement')!.startsWith(`${otherFrame}:`))!
      .shadowRoot!.querySelector<HTMLElement>('[data-sc-layer]')!;
    await setRepoLayerText(other(), 'Mine');
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    const theirs = (await readFile(otherPath, 'utf8')).replace('Mine', 'Theirs');
    await writeFile(otherPath, theirs);
    await setRepoHeadline(studio.root, 'Hero');
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    await refreshCheckout('Refresh checkout');
    expect(other().textContent).toBe('Theirs');
    await act(async () => button(studio.root, 'Undo').click());
    await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    expect(repoHeadline(studio.root).textContent).toBe('From Git');
    expect(button(studio.root, 'Undo').disabled).toBe(true);
    expect(await readFile(otherPath, 'utf8')).toBe(theirs);
    return;
  }
  if (photoReversal) {
    const blue = decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC');
    const blueId = createDesignPackageAssetV1('image/png', blue).assetId;
    const picture = () => studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
      ?.querySelector('[data-sc-layer="picture"]')?.getAttribute('src');
    const photoRow = [...studio.root.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.textContent?.includes('Cover photo'))!;
    await act(async () => photoRow.click());
    await act(async () => button(studio.root, 'Replace image').click());
    const uploads = await openInsertPanel(studio.root, 'uploads');
    const picker = uploads.querySelector<HTMLInputElement>('input[aria-label="Replace image file"]')!;
    const file = new File([Uint8Array.from(blue)], 'replacement.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => Uint8Array.from(blue).buffer });
    Object.defineProperty(picker, 'files', { value: [file] });
    const replaced = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeLayerWrite = replaced.resolve;
    await act(async () => {
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      await (await replaced.promise).result;
    });
    expect(picture()).toBe(`data:image/png;base64,${encodeBase64(blue)}`);
    const current = await readCheckout();
    expect(current.work.frames[FRAME]!.layerTree.nodes.picture).toMatchObject({ assetId: blueId });
    const sceneMedia = decodeDesignRepoActionMedia(DesignRepoActionMediaSchema.parse(current.media));
    expect(sceneMedia.assets.has(originalPhotoId)).toBe(false);

    const changeTitle = async (title: string) => {
      const currentBasis = (await readCheckout()).repoSaveBasis;
      await account.invokeAction(DESIGN_ACTION_IDS.update, { ref: REPO, repoSaveBasis: currentBasis, title },
        { surface: 'agent', accountScope });
      expect((await readCheckout()).repoSaveBasis.manifestHash).not.toBe(currentBasis.manifestHash);
    };
    const refresh = async () => {
      const refreshed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
      observeRead = refreshed.resolve;
      await openMore(studio.root);
      await act(async () => {
        button(studio.root, 'Refresh checkout').click();
        await (await refreshed.promise).result;
      });
    };
    if (pictureAfterManifestEdit) await changeTitle('Peer title before Undo');
    if (changedHistoryPicture) {
      const manifest = decodeDesignRepoManifest(await readFile(manifestPath)).value;
      const asset = manifest.assets[originalPhotoId]!;
      await writeFile(join(dirname(manifestPath), asset.file), Uint8Array.from(blue));
    }
    if (besideChangedFrame) await writeFile(otherPath, (await readFile(otherPath, 'utf8')).replace('Launch', 'Theirs'));
    const refreshed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = refreshed.resolve;
    if (recovery === 'return after replacing a photo') await studio.comeBack();
    if (recovery !== 'return after replacing a photo') await openMore(studio.root);
    await act(async () => {
      if (recovery !== 'return after replacing a photo') button(studio.root, 'Refresh checkout').click();
      await (await refreshed.promise).result;
    });
    for (const [label, assetId, bytes] of [['Undo', originalPhotoId, originalPhotoBytes], ['Redo', blueId, blue]] as const) {
      if (pictureAfterManifestEdit && label === 'Redo') {
        await changeTitle('Peer title before Redo');
        await refresh();
      }
      const replayed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
      observeLayerWrite = replayed.resolve;
      await act(async () => {
        button(studio.root, label).click();
        const { result } = await replayed.promise;
        if (changedHistoryPicture) await expect(result).rejects.toMatchObject({ code: 'version_mismatch' });
        else await expect(result, `${label} saves on unchanged checkout files`)
          .resolves.toMatchObject({ repoSaveBasis: expect.anything() });
      });
      const saved = await readCheckout();
      if (changedHistoryPicture) {
        expect(saved.work.frames[FRAME]!.layerTree.nodes.picture).toMatchObject({ assetId: blueId });
        expect(picture()).toBe(`data:image/png;base64,${encodeBase64(blue)}`);
        return;
      }
      if (pictureAfterManifestEdit) expect(saved.header.title).toBe(`Peer title before ${label}`);
      expect(saved.work.frames[FRAME]!.layerTree.nodes.picture).toMatchObject({ assetId });
      await act(async () => { await pending; });
      expect(picture()).toBe(`data:image/png;base64,${encodeBase64(bytes)}`);
    }
    return;
  }
  const checkoutStatus = () => studio.root.querySelector('.dce-checkout-group [role="status"]');
  const openedHash = computeSha256HexDigest(Uint8Array.from(manifestBytes)).slice(0, 7);
  if (checkChrome) {
    const checkoutIdentity = studio.root.querySelector('.dce-band [role="note"]');
    expect.soft(checkoutIdentity?.textContent ?? '', 'MATCHING_PROJECT_CHECKOUT_SHOWN').toContain('Checkout Design');
    expect.soft(checkoutIdentity?.textContent ?? '', 'WORK_FOLDER_SHOWN').toContain('pricing');
    expect.soft(checkoutStatus()?.textContent ?? '', 'OPENED_MANIFEST_REVISION_SHOWN').toContain(openedHash);
    await act(async () => studio.root.querySelector<HTMLButtonElement>('button[aria-label="Open file"]')?.click());
    expect.soft(studio.openResource, 'EXACT_MANIFEST_OPENS_AS_RAW_TEXT').toHaveBeenCalledWith({
      kind: 'workspace_file', workspaceId: REPO.workspaceId, machineId: REPO.machineId, path: REPO.path, viewer: 'text',
    }, expect.anything());
  }
  await setRepoHeadline(studio.root, 'First edit');
  const firstSave = written;
  await expect(firstSave, 'First edit reached disk before its receipt is delivered').resolves.toMatchObject({
    frameRevision: expect.any(Number), repoSaveBasis: expect.anything(),
  });
  expect(await readFile(framePath, 'utf8')).toContain('First edit');
  await setRepoHeadline(studio.root, 'Second edit');
  expect(repoHeadline(studio.root).textContent).toBe('Second edit');
  expect(written).toBe(firstSave);
  expect(await readFile(framePath, 'utf8')).toContain('First edit');
  await act(async () => firstSaveReceipt.resolve());
  expect(written).not.toBe(firstSave);
  await act(async () => { await expect(written, 'Second edit').resolves.toMatchObject({ frameRevision: expect.any(Number) }); });
  expect(await readFile(framePath, 'utf8')).toContain('Second edit');
  expect(await readFile(manifestPath)).toEqual(manifestBytes);
  if (checkChrome) {
    const savedHash = computeSha256HexDigest(Uint8Array.from(await readFile(framePath))).slice(0, 7);
    expect(savedHash).not.toBe(openedHash);
    expect.soft(checkoutStatus()?.textContent ?? '', 'ACKNOWLEDGED_FILE_REVISION_SHOWN').toContain(savedHash);
    return;
  }
  if (recovery === 'reconnect to a confirmed edit' || recovery === 'reconnect to an externally changed frame') {
    expect(button(studio.root, 'Undo').disabled).toBe(false);
    const confirmed = await readFile(framePath, 'utf8');
    const changed = recovery === 'reconnect to an externally changed frame';
    if (changed) await writeFile(framePath, confirmed.replace('Second edit', 'External edit'));
    checkoutOffline = true;
    const failedRead = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = failedRead.resolve;
    await studio.comeBack();
    await act(async () => {
      await expect((await failedRead.promise).result).rejects.toMatchObject({ code: 'source_unavailable' });
    });
    expect(presentations).toContainEqual(expect.objectContaining({ ok: false, errorCode: 'source_unavailable' }));
    expect(repoHeadline(studio.root).textContent).toBe('Second edit');

    checkoutOffline = false;
    const refreshed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = refreshed.resolve;
    await act(async () => {
      button(studio.root, 'Refresh').click();
      await (await refreshed.promise).result;
    });
    if (changed) {
      expect(repoHeadline(studio.root).textContent).toBe('External edit');
      expect(button(studio.root, 'Undo').disabled).toBe(true);
      await expect(readFile(framePath, 'utf8')).resolves.toBe(confirmed.replace('Second edit', 'External edit'));
      return;
    }
    expect(button(studio.root, 'Undo').disabled, 'The acknowledged edit survives an unavailable return read').toBe(false);
    const undone = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeLayerWrite = undone.resolve;
    await act(async () => {
      button(studio.root, 'Undo').click();
      await expect((await undone.promise).result).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    });
    expect(repoHeadline(studio.root).textContent).toBe('First edit');
    await expect(readFile(framePath, 'utf8')).resolves.toBe(confirmed.replace('Second edit', 'First edit'));
    return;
  }
  let external = (await readFile(framePath, 'utf8'))
    .replace('Second edit', 'External edit')
    .replace('In the checkout', recovery === 'delete after Undo' ? 'In the checkout' : 'Kept from the checkout');
  if (recovery === 'delete after Undo' || unseenChildEdit) {
    external = external.replace(/(\n<\/div>\s*)$/, '\n  <span data-node-id="checkout-added">Added outside Studio</span>$1');
    expect(external).toContain('Added outside Studio');
  }
  if (conflictingOrder) {
    external = external.replace(/(<div\b[^>]*\bdata-node-id="headline"[^>]*>[\s\S]*?<\/div>)(\s*)(<span\b[^>]*\bdata-node-id="subtitle"[^>]*>[\s\S]*?<\/span>)/u, '$3$2$1');
    expect(external.indexOf('data-node-id="subtitle"')).toBeLessThan(external.indexOf('data-node-id="headline"'));
  }
  const fullLock = recovery === 'save a draft under a new full lock'
    || recovery === 'edit a sibling of a draft under a new full lock';
  const styleLock = recovery === 'save text under a new style lock';
  if (fullLock || styleLock) {
    external = external.replace('data-node-id="headline"', `data-design-lock="${fullLock ? 'full' : 'content'}" data-node-id="headline"`);
  }
  await writeFile(framePath, external);
  await setRepoHeadline(studio.root, 'Unsaved draft');
  if (conflictingOrder) {
    await act(async () => button(studio.root, 'Actions for Extra').click());
    await act(async () => button(studio.root, 'Move up').click());
  }
  await act(async () => { await expect(pending).rejects.toMatchObject({ code: 'version_mismatch' }); });
  expect(await readFile(framePath, 'utf8')).toBe(external);
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
  const presentedRefusal = presentations.find(cause => !cause.ok && cause.errorCode === 'version_mismatch');
  expect.soft(presentedRefusal, 'CHECKOUT_SAVE_OWNER_REFUSAL_REACHES_HOST').toMatchObject({
    ok: false, errorCode: 'version_mismatch', details: { frameRevision: expect.any(Number) },
  });
  await act(async () => hostNotice.resolve(presentation));
  const notice = studio.root.querySelector('.dce-repo-notice');
  expect.soft(notice?.textContent, 'CHECKOUT_SAVE_OWNER_PRESENTATION_IS_VISIBLE').toContain(presentation.reason);
  expect.soft(notice?.textContent, 'CHECKOUT_SAVE_OWNER_RECOVERY_IS_VISIBLE').toContain(presentation.nextStep);
  expect.soft(notice?.querySelector('details')?.textContent, 'CHECKOUT_SAVE_OWNER_DIAGNOSTICS_ARE_AVAILABLE').toContain('version_mismatch');
  if (touchHistory) {
    const refresh = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = refresh.resolve;
    await act(async () => {
      button(studio.root, 'Refresh').click();
      await (await refresh.promise).result;
    });
    expect(repoHeadline(studio.root).textContent).toBe('External edit');
    const header = studio.root.querySelector<HTMLElement>('.dce-touch .dce-ttop')!;
    const historyAction = async (label: 'Undo' | 'Redo') => {
      await act(async () => button(header, 'More').click());
      const menu = studio.root.querySelector<HTMLElement>('[role="dialog"][aria-label="More"]')!;
      await act(async () => button(menu, label).click());
    };
    await historyAction('Undo');
    expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
    await historyAction('Redo');
    expect(repoHeadline(studio.root).textContent).toBe('External edit');
    await historyAction('Undo');
    expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
    await expect(readFile(framePath, 'utf8')).resolves.toBe(external);
    return;
  }
  expect(button(studio.root, 'Undo').disabled).toBe(false);
  checkoutOffline = true;
  await act(async () => {
    button(studio.root, 'Refresh').click();
  });
  expect.soft(presentations.find(cause => !cause.ok && cause.errorCode === 'source_unavailable'),
    'CHECKOUT_REFRESH_OWNER_REFUSAL_REACHES_HOST').toMatchObject({
    ok: false, errorCode: 'source_unavailable', requestId: 'offline-refresh',
    details: { machineId: REPO.machineId, requestId: 'offline-refresh' }, remediation: { kind: 'retry' },
  });
  expect.soft(studio.root.querySelector('#status')?.textContent).toContain(offlinePresentation.nextStep);
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
  expect(studio.root.querySelector('.dce-repo-notice')?.textContent).toContain(presentation.reason);
  expect(await readFile(framePath, 'utf8')).toBe(external);
  checkoutOffline = false;
  const refresh = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
  observeRead = refresh.resolve;
  await act(async () => {
    button(studio.root, 'Refresh').click();
    const { result } = await refresh.promise;
    await expect(result).resolves.toMatchObject({ title: 'Checkout Work' });
  });
  if (conflictingOrder) {
    const layerOrder = () => [...studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)!.shadowRoot!
      .querySelectorAll('[data-sc-layer]')].map(layer => layer.getAttribute('data-sc-layer'))
      .filter(id => id === 'headline' || id === 'subtitle' || id === 'extra');
    expect(layerOrder()).toEqual(['subtitle', 'headline', 'extra']);
    await act(async () => button(studio.root, 'Undo').click());
    expect(layerOrder()).toEqual(['headline', 'extra', 'subtitle']);
    const beforeSave = pending;
    await act(async () => button(studio.root, 'Save draft').click());
    expect(pending).toBe(beforeSave);
    const liveManifest = decodeDesignRepoManifest(await readFile(manifestPath)).value;
    const liveFrame = join(dirname(manifestPath), liveManifest.frames[FRAME]!.file);
    await expect(readFile(liveFrame, 'utf8')).resolves.toBe(external);
    expect(layerOrder()).toEqual(['headline', 'extra', 'subtitle']);
    expect(button(studio.root, 'Save copy to Happier Home').disabled).toBe(false);
    // The notice now says how to go on, so the save it replaces is no longer offered beside it.
    expect([...studio.root.querySelectorAll('button')].filter(node => !node.hidden && node.textContent?.trim() === 'Save draft')).toEqual([]);
    const words = studio.root.querySelector('.dce-repo-notice [role=alert]')!;
    expect(words.lastElementChild?.tagName, 'technical details come after what to do').toBe('DETAILS');
    return;
  }
  expect(repoHeadline(studio.root).textContent).toBe('External edit');
  if (mountedEdit || recovery === 'an ordinary save and Refresh') {
    const subtitle = () => studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)!.shadowRoot!
      .querySelector<HTMLElement>('[data-sc-layer="subtitle"]')!;
    const installation = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = installation.resolve;
    if (mountedEdit) {
      const opened = DesignRepoWorkReadResultSchema.parse(await pending);
      const frame = opened.work.frames[FRAME]!;
      const layer = frame.layerTree.nodes.subtitle;
      if (layer?.kind !== 'element' || !receiveMountedAction) throw new Error('Expected the mounted checkout editor.');
      const input = {
        ref: REPO, frameId: FRAME, expectedFrameRevision: frame.frameRevision, repoSaveBasis: opened.repoSaveBasis,
        mutationId: 'side-chat-subtitle', operations: [{ op: 'set_text', nodeId: layer.children[0]!, text: 'Intervening edit' }],
      };
      const result = await account.invokeAction(DESIGN_ACTION_IDS.edit, input, { surface: 'agent', accountScope });
      expect(result).toMatchObject({ frameRevision: expect.any(Number) });
      await act(async () => {
        receiveMountedAction!({ action: DESIGN_ACTION_IDS.edit, input, result });
        await (await installation.promise).result;
      });
    } else {
      await setRepoLayerText(subtitle(), 'Intervening edit');
      await act(async () => { await expect(written).resolves.toMatchObject({ frameRevision: expect.any(Number) }); });
      await openMore(studio.root);
      await act(async () => {
        button(studio.root, 'Refresh checkout').click();
        await (await installation.promise).result;
      });
    }
    observeRead = undefined;
    expect(subtitle().textContent).toBe('Intervening edit');
    expect(await readFile(framePath, 'utf8')).toContain('Intervening edit');
    const reversal = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeLayerWrite = reversal.resolve;
    await act(async () => {
      button(studio.root, 'Undo').click();
      await (await reversal.promise).result;
    });
    expect(subtitle().textContent).toBe('Kept from the checkout');
    expect(await readFile(framePath, 'utf8')).toBe(external);
    expect(button(studio.root, 'Undo').disabled, 'Undo still offers the draft after reversing the intervening edit').toBe(false);
    const beforeUndo = written;
    await act(async () => button(studio.root, 'Undo').click());
    expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
    expect(written).toBe(beforeUndo);
    expect(await readFile(framePath, 'utf8')).toBe(external);
    await act(async () => button(studio.root, 'Save draft').click());
    await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    expect(await readFile(framePath, 'utf8')).toBe(external.replace('External edit', 'Unsaved draft'));
    expect(button(studio.root, 'Undo').disabled).toBe(true);
    return;
  }
  if (recovery === 'save the draft') {
    expect(button(studio.root, 'Undo').disabled).toBe(false);
    const secondRefresh = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = secondRefresh.resolve;
    await openMore(studio.root);
    await act(async () => {
      button(studio.root, 'Refresh checkout').click();
      const { result } = await secondRefresh.promise;
      await expect(result).resolves.toMatchObject({ title: 'Checkout Work' });
    });
    expect(repoHeadline(studio.root).textContent).toBe('External edit');
    // Somebody else writes while this page is away; coming back shows it and still offers the draft.
    external = external.replace('Kept from the checkout', 'Written while away');
    await writeFile(framePath, external);
    const followed = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
    observeRead = followed.resolve;
    await studio.comeBack();
    await act(async () => { await (await followed.promise).result; });
    expect(studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
      ?.querySelector('[data-sc-layer="subtitle"]')?.textContent?.trim()).toBe('Written while away');
    expect(button(studio.root, 'Undo').disabled).toBe(false);
  }
  const afterRefresh = pending;
  await act(async () => button(studio.root, 'Undo').click());
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
  expect(pending).toBe(afterRefresh);
  expect(await readFile(framePath, 'utf8')).toBe(external);
  if (fullLock || styleLock) {
    if (fullLock) {
      const current = await readCheckout();
      const frame = current.work.frames[FRAME]!;
      const headline = frame.layerTree.nodes.headline;
      if (headline?.kind !== 'element') throw new Error('Expected the checkout headline.');
      await expect(account.invokeAction(DESIGN_ACTION_IDS.edit, {
        ref: REPO, frameId: FRAME, expectedFrameRevision: frame.frameRevision, repoSaveBasis: current.repoSaveBasis,
        mutationId: 'direct-edit-under-lock', operations: [{ op: 'set_text', nodeId: headline.children[0]!, text: 'Direct edit' }],
      }, { surface: 'ui', accountScope })).rejects.toMatchObject({ code: 'design_layer_locked' });
    }
    const beforeSave = written;
    if (recovery === 'edit a sibling of a draft under a new full lock') {
      const subtitle = studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)!.shadowRoot!
        .querySelector<HTMLElement>('[data-sc-layer="subtitle"]')!;
      await setRepoLayerText(subtitle, 'Unsaved sibling edit');
    } else await act(async () => button(studio.root, 'Save draft').click());
    expect(written).not.toBe(beforeSave);
    if (fullLock) {
      await act(async () => { await expect.soft(written).rejects.toMatchObject({ code: 'design_layer_locked' }); });
      expect.soft(await readFile(framePath, 'utf8')).toBe(external);
      expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
      expect(button(studio.root, 'Save copy to Happier Home').disabled).toBe(false);
      if (recovery === 'edit a sibling of a draft under a new full lock') {
        expect(studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
          ?.querySelector('[data-sc-layer="subtitle"]')?.textContent).toBe('Unsaved sibling edit');
      }
    } else {
      await act(async () => { await expect(written).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
      expect(await readFile(framePath, 'utf8')).toBe(external.replace('External edit', 'Unsaved draft'));
    }
    return;
  }
  if (recovery === 'type twice while saving the restored draft') {
    const held = Promise.withResolvers<void>();
    holdWrite = held.promise;
    onTestFinished(held.resolve);
    const previousWrite = written;
    await setRepoHeadline(studio.root, 'First edit in restored draft');
    await vi.waitFor(() => expect(written).not.toBe(previousWrite));
    const restoreWrite = written;
    const subtitle = studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)!.shadowRoot!
      .querySelector<HTMLElement>('[data-sc-layer="subtitle"]')!;
    await setRepoLayerText(subtitle, 'Second edit in restored draft');
    expect(written).toBe(restoreWrite);
    await act(async () => {
      held.resolve();
      await expect(restoreWrite).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
    });
    await vi.waitFor(async () => {
      const html = await readFile(framePath, 'utf8');
      expect(html).toContain('First edit in restored draft');
      expect(html, studio.root.querySelector('[role="alert"]')?.textContent ?? '').toContain('Second edit in restored draft');
    });
    expect(studio.root.querySelector('[role="alert"]')).toBeNull();
    return;
  }
  if (recovery === 'delete after Undo' || unseenChildEdit) {
    const subtitle = studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
      ?.querySelector<HTMLElement>('[data-sc-layer="subtitle"]');
    expect(subtitle?.textContent?.trim()).toBe('In the checkout');
    await act(async () => {
      subtitle!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1, clientX: 5, clientY: 5 }));
      subtitle!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
      subtitle!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
    });
    await act(async () => {
      const deletion = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
      studio.root.querySelector('.dce')!.dispatchEvent(deletion);
      expect(deletion.defaultPrevented).toBe(true);
    });
    if (unseenChildEdit) {
      await act(async () => { await pending; });
      const saved = await readCheckout();
      const { nodes } = saved.work.frames[FRAME]!.layerTree;
      expect(nodes.subtitle).toMatchObject({ children: ['caption'] });
      expect(nodes.caption).toMatchObject({ children: [expect.any(String)] });
      const caption = nodes.caption!;
      if (caption.kind !== 'element') throw new Error('Expected the caption layer.');
      expect(nodes[caption.children[0]!]).toMatchObject({ text: 'Kept from the checkout' });
      expect(studio.root.querySelector('#work [role="alert"]')?.textContent)
        .toContain('The draft overlaps changes in the checkout.');
      await refreshCheckout('Refresh');
      const reopenedGroup = studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot
        ?.querySelector('[data-sc-layer="subtitle"]');
      expect(reopenedGroup?.textContent?.trim()).toBe('Kept from the checkout');
      return;
    }
    expect(pending, 'THE_NEXT_EDIT_AFTER_UNDO_REACHES_CHECKOUT_RESTORE').not.toBe(afterRefresh);
    await act(async () => { await expect(pending).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    const manifestAfterRestore = decodeDesignRepoManifest(await readFile(manifestPath)).value;
    const restoredFrame = await readFile(join(dirname(manifestPath), manifestAfterRestore.frames[FRAME]!.file), 'utf8');
    expect(restoredFrame).toContain('Unsaved draft');
    expect(restoredFrame).toContain('Added outside Studio');
    expect(restoredFrame).not.toContain('In the checkout');
    await studio.unmount();
    studio = await openStudio();
    await act(async () => { await expect(pending).resolves.toMatchObject({ title: 'Checkout Work' }); });
    const reopenedFrame = studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)?.shadowRoot;
    expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');
    expect(reopenedFrame?.querySelector('[data-sc-layer="checkout-added"]')?.textContent?.trim()).toBe('Added outside Studio');
    expect(reopenedFrame?.querySelector('[data-sc-layer="subtitle"]')).toBeNull();
    return;
  }
  await act(async () => button(studio.root, 'Edit with an agent').click());
  expect.soft(studio.openSideChat).not.toHaveBeenCalled();
  expect.soft(studio.publishCurrentUiContext.mock.calls.at(-1)?.[0]).not.toHaveProperty('commands');
  expect(button(studio.root, 'Save draft').disabled).toBe(false);

  const pressExport = (label: string) => act(async () => button(studio.root, label).click());
  const exportCalls = () => studio.executeAction.mock.calls.filter(([id]) =>
    id === DESIGN_ACTION_IDS.exportCode || id === DESIGN_ACTION_IDS.exportTokens || id === DESIGN_ACTION_IDS.lint);
  const exportsBeforeSave = exportCalls().length;
  await pressExport('Export / Code');
  expect.soft(button(studio.root, 'Copy').disabled).toBe(true);
  await pressExport('Image');
  await pressExport('Run checks');
  expect(exportCalls()).toHaveLength(exportsBeforeSave);
  expect(button(studio.root, 'Save draft').disabled).toBe(false);

  const sharePreview = async () => {
    const trigger = button(studio.root, 'Share');
    trigger.getBoundingClientRect = () => ({ x: 900, y: 12, width: 72, height: 32 }) as DOMRect;
    await act(async () => trigger.click());
    await act(async () => [...studio.root.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
      .find(candidate => candidate.textContent?.includes('Publish frozen preview'))!.click());
  };
  await sharePreview();
  expect(studio.openResource.mock.calls.some(([resource]) => resource.kind === 'design_repo_work' && resource.presentation === 'share')).toBe(false);
  expect(await readFile(framePath, 'utf8')).toBe(external);
  await act(async () => button(studio.root, 'Save draft').click());
  await act(async () => { await expect(pending).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
  const saved = await pending;
  studio.openSideChat.mockClear();
  await act(async () => button(studio.root, 'Edit with an agent').click());
  expect(studio.openSideChat.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: 'seed', seed: { currentUiContext: { detail: { ref: REPO, repoSaveBasis: (saved as { repoSaveBasis: JsonValue }).repoSaveBasis } } },
  });
  expect(studio.publishCurrentUiContext.mock.calls.at(-1)?.[0]).toMatchObject({
    commands: [{ command: { action: DESIGN_ACTION_IDS.edit, input: { repoSaveBasis: (saved as { repoSaveBasis: JsonValue }).repoSaveBasis } } }],
  });
  await sharePreview();
  await vi.waitFor(() => expect(studio.openResource).toHaveBeenCalledWith(
    { kind: 'design_repo_work', presentation: 'share', ref: REPO,
      name: expect.any(String), repoSaveBasis: (saved as { repoSaveBasis: JsonValue }).repoSaveBasis },
    expect.anything(),
  ));
  if (!studio.root.querySelector('.dce-xp')) await pressExport('Export / Code');
  if (studio.root.querySelector('.dce-xp [aria-label="Code"][aria-checked="false"]')) await pressExport('Code');
  expect(exportCalls().at(-1)?.[0]).toBe(DESIGN_ACTION_IDS.exportCode);
  await act(async () => { await expect(pending).resolves.toMatchObject({ code: expect.stringContaining('Unsaved draft') }); });
  await pressExport('Image');
  await pressExport('Run checks');
  expect(exportCalls().at(-1)?.[1]).toMatchObject({
    ref: REPO, repoSaveBasis: (saved as { repoSaveBasis: JsonValue }).repoSaveBasis,
  });

  const restored = external.replace('External edit', 'Unsaved draft');
  expect(await readFile(framePath, 'utf8')).toBe(restored);
  expect(await readFile(manifestPath)).toEqual(manifestBytes);
  await studio.unmount();
  studio = await openStudio();
  await act(async () => {
    await expect(pending).resolves.toMatchObject({ title: 'Checkout Work' });
  });
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved draft');

  const image = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const originalSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>example()</script><path d="M0 0L1 1"/></svg>');
  await mkdir(join(directory, 'icons'));
  await writeFile(join(directory, 'icons/mark.png'), image);
  await writeFile(join(directory, 'icons/mark.svg'), originalSvg);
  const uploads = await openInsertPanel(studio.root, 'uploads');
  await act(async () => insertChoice(uploads, 'Import assets…').click());
  const form = studio.root.querySelector<HTMLFormElement>('form[aria-label="Import assets"]')!;
  expect(form).not.toBeNull();
  const folder = form.querySelector<HTMLInputElement>('input')!;
  folder.value = '../outside';
  await act(async () => {
    button(form, 'Import').click();
    await Promise.resolve();
    await expect(pending).rejects.toMatchObject({ code: 'access_denied' });
  });
  expect(form.querySelector('[role="alert"]')).not.toBeNull();
  expect(await readFile(manifestPath)).toEqual(manifestBytes);
  folder.value = 'icons';
  readPaths.length = 0;
  form.querySelector<HTMLSelectElement>('select[name="folder-svg-mode"]')!.value = 'keep-original';
  await act(async () => {
    button(form, 'Import').click();
    await Promise.resolve();
    await expect(pending).resolves.toMatchObject({ assetIds: [expect.any(String), expect.any(String)] });
  });
  const frameOperand = REPO.path.slice(0, REPO.path.lastIndexOf('/') + 1) + manifest.frames[FRAME]!.file;
  const importReads = await folderImportReads!;
  expect.soft({
    manifest: importReads.filter(path => path === REPO.path).length,
    frame: importReads.filter(path => path === frameOperand).length,
  }, 'FOLDER_IMPORT_REUSES_ITS_ADMITTED_MANIFEST').toEqual({ manifest: 1, frame: 1 });
  const imported = decodeDesignRepoManifest(await readFile(manifestPath)).value;
  const asset = Object.values(imported.assets).find(item => item.mime === 'image/png');
  const original = Object.values(imported.assets).find(item => item.mime === 'image/svg+xml');
  expect(await readFile(join(dirname(manifestPath), original!.file))).toEqual(Buffer.from(originalSvg));
  await writeFile(join(directory, 'icons/mark.png'), Uint8Array.of(...image, 1));
  expect(new Uint8Array(await readFile(join(dirname(manifestPath), asset!.file)))).toEqual(image);
  expect(await readFile(framePath, 'utf8')).toBe(restored);
  const nextLayerWrite = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
  observeLayerWrite = nextLayerWrite.resolve;
  await setRepoHeadline(studio.root, 'Edit after import');
  await act(async () => {
    await expect((await nextLayerWrite.promise).result).resolves.toMatchObject({ frameRevision: expect.any(Number) });
  });
  observeLayerWrite = undefined;
  expect(await readFile(framePath, 'utf8')).toContain('Edit after import');

  const externalManifest = Buffer.from(JSON.stringify({ ...imported, title: 'Edited outside Studio' }) + '\n');
  beforeManifestReplace = () => writeFile(manifestPath, externalManifest);
  const reopenedUploads = await openInsertPanel(studio.root, 'uploads');
  await act(async () => insertChoice(reopenedUploads, 'Import assets…').click());
  const nextForm = studio.root.querySelector<HTMLFormElement>('form[aria-label="Import assets"]')!;
  nextForm.querySelector<HTMLInputElement>('input')!.value = 'icons';
  await act(async () => {
    button(nextForm, 'Import').click();
    await Promise.resolve();
    await expect(pending).rejects.toMatchObject({ code: 'version_mismatch' });
  });
  expect(await readFile(manifestPath)).toEqual(externalManifest);
  expect.soft(presentations.filter(cause => !cause.ok && cause.errorCode === 'version_mismatch'),
    'CHECKOUT_SECOND_REFUSAL_REACHES_HOST_BEFORE_REFRESH').toHaveLength(2);
  const externalRefresh = Promise.withResolvers<{ result: Promise<JsonValue | null> }>();
  observeRead = externalRefresh.resolve;
  await act(async () => {
    button(studio.root, 'Refresh').click();
    await expect((await externalRefresh.promise).result).resolves.toMatchObject({ title: 'Edited outside Studio' });
  });
  await act(async () => lateNotice.resolve({ ...presentation, reason: 'Stale presentation from the previous checkout basis' }));
  expect(studio.root.querySelector('.dce-repo-notice')).toBeNull();
});

it.each(['full', 'scalar'] as const)('uses the checkout revision of a same-mode sibling after a %s layer receipt', async receipt => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-token-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const sibling = 'checkout';
  const work = repoWork('Source frame', 58);
  const mode = work.themeModes[0]!;
  const modeId = mode.id;
  const tokenName = 'queued-accent';
  const tokenKey = `--sc-${tokenName}`;
  expect(mode.tokens).not.toHaveProperty(tokenKey);
  work.frames[FRAME]!.modeId = modeId;
  const repo = { issue: () => {}, frameStyles: () => {} };
  work.frames[FRAME]!.layerTree = importDesignHtml('<div data-node-id="headline" style="color:#ff5500">Pricing heading</div>', { repo });
  work.frames[sibling]!.modeId = modeId;
  work.frames[sibling]!.layerTree = importDesignHtml('<div data-node-id="sibling">Sibling frame</div>', { repo });
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Checkout tokens', work });

  const accountScope = { serverId: 'home', accountId: 'designer' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
      admitCheckout: async ({ machineId, workspaceId }) =>
        machineId === REPO.machineId && workspaceId === REPO.workspaceId ? checkout : undefined },
  } });
  const actions = { async execute(id: string | { localId: string }, value: JsonValue, options?: ActionExecutionOptions) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } } as ActionsService;
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const invoke = (id: string, value: unknown) => account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
  const wroteToken = Promise.withResolvers<JsonValue | null>();
  const releaseToken = Promise.withResolvers<void>();
  let siblingEdit: { request: unknown; result: Promise<JsonValue | null> } | undefined;
  const sceneReads = vi.fn();
  onTestFinished(() => releaseToken.resolve());
  const studio = await mountStudio({ subPath: REPO_PATH, workAction: async (id, value) => {
    const result = invoke(id, value);
    if (id !== DESIGN_ACTION_IDS.edit) {
      if (id === DESIGN_ACTION_IDS.read) sceneReads();
      return result;
    }
    if ((value as { frameId?: string }).frameId === FRAME) {
      void result.then(wroteToken.resolve, wroteToken.reject);
      await releaseToken.promise;
      const saved = await result;
      if (receipt === 'scalar' && saved && typeof saved === 'object' && !Array.isArray(saved)) {
        const { frameRevisions: _frameRevisions, ...scalar } = saved;
        return scalar;
      }
    } else siblingEdit = { request: value, result };
    return result;
  } });

  const read = () => invoke(DESIGN_ACTION_IDS.read, { ref: REPO, includeAssets: 'scene' });
  const initialWork = DesignRepoWorkReadResultSchema.parse(await read()).work;
  const initialSource = initialWork.frames[FRAME]!;
  const initialSibling = initialWork.frames[sibling]!;
  expect(initialSource.modeId).toBe(modeId);
  expect(initialSibling.modeId).toBe(modeId);
  // The optimistic token fold would advance this sibling. The saved frame bytes do not change.
  expect(initialSource.frameRevision + 1).toBeGreaterThan(initialSibling.frameRevision);
  const layer = repoHeadline(studio.root);
  await act(async () => {
    for (const type of ['pointerdown', 'pointerup']) {
      layer.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, button: 0,
        buttons: type === 'pointerdown' ? 1 : 0, clientX: 20, clientY: 20, altKey: true }));
    }
  });
  await act(async () => button(studio.root, 'Make token').click());
  const token = studio.root.querySelector<HTMLInputElement>('input[placeholder="token-name"]')!;
  expect(token).not.toBeNull();
  await typeInto(token, tokenName);
  await act(async () => token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(studio.executeAction, 'Make token reaches the checkout Action').toHaveBeenCalledWith(
    DESIGN_ACTION_IDS.edit, expect.objectContaining({ frameId: FRAME, operations: [
      expect.objectContaining({ op: 'make_token', token: tokenKey }),
    ] }), expect.anything(),
  );
  await expect(wroteToken.promise).resolves.toMatchObject({ repoSaveBasis: expect.anything() });
  const writtenWork = DesignRepoWorkReadResultSchema.parse(await read()).work;
  const observedSibling = writtenWork.frames[sibling]!.frameRevision;
  expect(observedSibling).toBe(initialSibling.frameRevision);
  expect(writtenWork.themeModes.find(mode => mode.id === modeId)?.tokens).toHaveProperty(tokenKey);
  sceneReads.mockClear();

  const siblingLayer = (root: HTMLElement) => root.querySelector(`[data-dce-placement^="${sibling}:"]`)
    ?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer="sibling"]');
  const node = siblingLayer(studio.root)!;
  await act(async () => {
    node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    expect(node.getAttribute('contenteditable')).toBe('plaintext-only');
    node.textContent = 'Sibling after token';
    node.dispatchEvent(new FocusEvent('blur'));
  });
  await act(async () => releaseToken.resolve());
  const second = await vi.waitFor(() => {
    expect(siblingEdit, 'The queued sibling edit reaches the checkout Action').toBeDefined();
    return siblingEdit!;
  });
  expect(second.request).toMatchObject({ frameId: sibling });
  expect.soft(second.request, 'SAME_MODE_SIBLING_EDIT_USES_ACKNOWLEDGED_REVISION')
    .toMatchObject({ expectedFrameRevision: observedSibling });
  await act(async () => {
    const saved = await second.result.catch((cause: unknown) => ({ cause: cause instanceof PluginError ? cause.code : cause }));
    expect(saved).toMatchObject({ frameRevision: expect.any(Number) });
  });
  expect(sceneReads).toHaveBeenCalledTimes(receipt === 'scalar' ? 1 : 0);
  await studio.unmount();
  const reopened = await mountStudio({ subPath: REPO_PATH, workAction: invoke });
  expect(siblingLayer(reopened.root)?.textContent).toBe('Sibling after token');
});

it('keeps the checkout conflict and Refresh usable when a picked image is refused', async () => {
  const original = createDesignPackageAssetV1('image/svg+xml', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
  const checkout = (headline: string, revision: number, hash: string) => {
    const work = repoWork(headline, revision);
    work.assets = [original.assetId];
    const { layerTree } = work.frames[FRAME]!;
    layerTree.roots.push('picture');
    layerTree.nodes.picture = {
      kind: 'element', namespace: 'html', tag: 'img', children: [],
      attributes: { 'data-name': 'Cover photo' }, styles: {}, assetId: original.assetId,
    };
    return { ...repoOpen(work, hash), media: encodeDesignRepoActionMedia({ assets: [original], fontFaces: [] }) };
  };
  const bytes = decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uQAAAAASUVORK5CYII=');
  const file = new File([Uint8Array.from(bytes)], 'replacement.png', { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => Uint8Array.from(bytes).buffer });
  let head = checkout('Old headline', 58, '1');
  let refused = false;
  const { root } = await mountStudio({ subPath: REPO_PATH, width: 1440, actionFileUploads: true, async workAction(id, value, options) {
    if (id === DESIGN_ACTION_IDS.read) return head;
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    expect(options?.file).toBe(file);
    expect(value).toMatchObject({ repoSaveBasis: repoBasis('1') });
    refused = true;
    throw new PluginError({ code: 'version_mismatch' });
  } });
  const selectImage = async () => {
    const row = [...root.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(item => item.textContent?.includes('Cover photo'));
    expect(row, 'The checkout image appears in the layer tree').toBeDefined();
    await act(async () => row!.click());
  };
  await selectImage();
  await act(async () => button(root, 'Replace image').click());
  const panel = await openInsertPanel(root, 'uploads');
  const picker = panel.querySelector<HTMLInputElement>('input[type="file"][aria-label="Replace image file"]');
  expect(picker).not.toBeNull();
  head = checkout('Winner headline', 59, '2');
  Object.defineProperty(picker!, 'files', { value: [file] });
  await act(async () => picker!.dispatchEvent(new Event('change', { bubbles: true })));

  expect(refused).toBe(true);
  expect(root.querySelector('#work [role="alert"]')?.textContent).toContain('The checkout changed before this edit was saved.');
  expect(root.querySelector('.dci')).toBeNull();
  expect(button(root, 'Save copy to Happier Home').disabled).toBe(false);
  await act(async () => button(root, 'Refresh').click());
  expect(repoHeadline(root).textContent).toBe('Winner headline');
  expect(root.querySelector('#work [role="alert"]')).toBeNull();
  expect(root.querySelector('.dci')).toBeNull();
  await selectImage();
  expect(button(root, 'Replace image').disabled).toBe(false);
});

it('inserts a local image whose base64 would overflow the Action envelope into the selected checkout', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-upload-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Checkout upload', work: repoWork('From Git', 58) });
  let attached: Blob | undefined;
  let receives = 0;
  const accountScope = { serverId: 'home', accountId: 'designer' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    fs: { async receiveUpload(source: { sizeBytes: number; sha256: string }) {
      if (!attached || attached.size !== source.sizeBytes) throw new PluginError({ code: 'filesystem_transfer_custody_required' });
      receives += 1;
      const received = new Uint8Array(await attached.arrayBuffer());
      expect(computeSha256HexDigest(received)).toBe(source.sha256);
      return received;
    } } as PluginServices['fs'],
    worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
      admitCheckout: async ({ machineId, workspaceId }) =>
        machineId === REPO.machineId && workspaceId === REPO.workspaceId ? checkout : undefined },
  } });
  const actions = { async execute(id: string | { localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } } as ActionsService;
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const opened = Promise.withResolvers<unknown>();
  const write = Promise.withResolvers<unknown>();
  const studio = await mountStudio({ fileViewer: { owner: 'project', checkout: REPO }, actionFileUploads: true, workAction: async (id, value, options) => {
    // Apply the shared Action request ceiling at this test's wire boundary.
    if (Buffer.byteLength(JSON.stringify({ v: 1, input: value })) > EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES) {
      const error = new PluginError({ code: 'request_too_large' });
      write.resolve(error);
      throw error;
    }
    if (id === DESIGN_ACTION_IDS.edit) attached = options?.file;
    const result = account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
    if (id === DESIGN_ACTION_IDS.read) void result.then(opened.resolve, opened.reject);
    if (id === DESIGN_ACTION_IDS.edit) void result.then(write.resolve, write.resolve);
    return result;
  } });
  await act(async () => { await expect(opened.promise).resolves.toMatchObject({ title: 'Checkout upload' }); });
  const bytes = new Uint8Array(Math.floor(EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES * 3 / 4) + 1);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  // The composed assertion is saved bytes and the inserted layer. Skip jsdom's
  // synchronous URL parsing for the synthetic image bytes at its DOM boundary.
  const setAttribute = Element.prototype.setAttribute;
  const imageSource = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!.set!;
  const skipImageDecode = (value: string) => value.startsWith('data:image/png;base64,')
    && value.length > EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES ? 'data:image/png;base64,' : value;
  const attributeBoundary = vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name, value) {
    setAttribute.call(this, name, name === 'src' && this.localName === 'img' ? skipImageDecode(value) : value);
  });
  const sourceBoundary = vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement, value) {
    imageSource.call(this, skipImageDecode(value));
  });
  onTestFinished(() => { attributeBoundary.mockRestore(); sourceBoundary.mockRestore(); });
  const image = new File([bytes], 'hero.png', { type: 'image/png' });
  Object.defineProperty(image, 'arrayBuffer', { value: async () => bytes.buffer });
  const uploads = await openInsertPanel(studio.root, 'uploads');
  await act(async () => insertChoice(uploads, 'Import assets…').click());
  const picker = studio.root.querySelector<HTMLInputElement>('input[type="file"][aria-label="Import assets"]');
  if (!picker) throw new Error(`The selected checkout did not show an image picker: ${studio.root.querySelector('#status')?.textContent}`);
  Object.defineProperty(picker, 'files', { value: [image] });
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(receives).toBe(0);
  await act(async () => button(studio.root, 'Import into design').click());
  await vi.waitFor(() => {
    expect(studio.root.querySelector('#status')?.textContent ?? '').toBe('');
    expect(receives).toBe(1);
  });
  await act(async () => {
    expect(await write.promise).toMatchObject({ frameRevision: expect.any(Number) });
  });
  expect(receives).toBe(1);
  const manifestPath = join(directory, REPO.path);
  const manifest = decodeDesignRepoManifest(await readFile(manifestPath)).value;
  const [pickedAsset] = Object.entries(manifest.assets);
  if (!pickedAsset) throw new Error('The saved Work has no image asset.');
  const [assetId, asset] = pickedAsset;
  expect(asset.mime).toBe('image/png');
  expect(computeSha256HexDigest(Uint8Array.from(await readFile(join(dirname(manifestPath), asset.file))))).toBe(computeSha256HexDigest(bytes));
  const frame = manifest.frames[FRAME]!;
  expect(frame.assetIds).toEqual([assetId]);
  expect(await readFile(join(dirname(manifestPath), frame.file), 'utf8')).toContain('hero.png');
}, 30_000);

it('edits a clean repo frame and confirms just one affected file in the stripped preview', async () => {
  const writes: unknown[] = [];
  const work = repoWork('Safe preview', 19);
  work.frames.checkout!.layerTree = importDesignHtml('<div data-node-id="checkout-title">Checkout</div>');
  const cleanFile = 'frames/checkout.html';
  const other = 'frames/onboarding.html';
  const head = repoOpen(work, '4', [
    { code: 'unsupported_markup', frameId: FRAME, file: FILE, line: 12, message: 'This element is not supported.' },
    { code: 'unsupported_markup', frameId: 'onboarding', file: other, line: 6, message: 'This element is not supported.' },
  ]);
  Object.assign(head.repoSaveBasis.files, { [cleanFile]: '1'.repeat(64), [other]: '2'.repeat(64) });
  const cleanSaved = { ...head.repoSaveBasis, files: { ...head.repoSaveBasis.files, [cleanFile]: '3'.repeat(64) } };
  const reviewedSaved = { ...cleanSaved, files: { ...cleanSaved.files, [FILE]: '5'.repeat(64) } };
  const studio = await mountStudio({ subPath: REPO_PATH, async workAction(id, value) {
    if (id === DESIGN_ACTION_IDS.read) return head;
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    writes.push(value);
    return { frameRevision: 32, repoSaveBasis: writes.length === 1 ? cleanSaved : reviewedSaved, result: { inverse: [] } };
  } });
  expect(studio.root.querySelector('#work [role="alert"]')?.textContent).toContain(`${FILE}:12`);
  const layer = repoHeadline(studio.root);
  await act(async () => layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true })));
  expect(layer.hasAttribute('contenteditable')).toBe(false);
  expect(writes).toHaveLength(0);
  const clean = studio.root.querySelector('[data-dce-placement^="checkout:"]')?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer]');
  expect(clean).toBeDefined();
  await act(async () => {
    clean!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    expect(clean!.getAttribute('contenteditable')).toBe('plaintext-only');
    clean!.textContent = 'Clean edit';
    clean!.dispatchEvent(new FocusEvent('blur'));
  });
  expect(writes[0]).toMatchObject({ ref: REPO, frameId: 'checkout', repoSaveBasis: head.repoSaveBasis });
  expect(writes[0]).not.toHaveProperty('confirmUnsupportedMarkup');
  const confirm = (file: string) => studio.root.querySelector<HTMLButtonElement>(`[aria-label="Edit stripped preview for ${file}"]`);
  await act(async () => confirm(FILE)!.click());
  await setRepoHeadline(studio.root, 'Confirmed edit');
  expect(writes[1]).toMatchObject({ ref: REPO, frameId: FRAME, repoSaveBasis: cleanSaved, confirmUnsupportedMarkup: [FILE] });
  expect(confirm(other)).not.toBeNull();
});

it('keeps the repo draft available to copy when checkout write admission refuses editing', async () => {
  const head = repoOpen(repoWork('In Git', 58), '1');
  const studio = await mountStudio({ subPath: REPO_PATH, async workAction(id) {
    if (id === DESIGN_ACTION_IDS.read) return head;
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    throw new PluginError({ code: 'access_denied' });
  } });

  await setRepoHeadline(studio.root, 'Unsaved headline');
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved headline');
  expect(studio.root.querySelector('[role=alert]')?.textContent).toContain('read-only');
  expect(button(studio.root, 'Save copy to Happier Home').disabled).toBe(false);
  await act(async () => repoHeadline(studio.root).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true })));
  expect(repoHeadline(studio.root).hasAttribute('contenteditable')).toBe(false);
});

it.each([
  ['the Machine is offline', 'North laptop is offline.'],
  ['the checkout is not open on the Machine', 'Open this Project on the Machine with this checkout.'],
] as const)('says why a checkout edit was not saved when %s', async (cause, words) => {
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: { worktreeEnvironment: {
    readDotenv: async () => undefined, listDotenv: async () => undefined, admitCheckout: async () => undefined } } });
  const actions = { async execute(id: string | { localId: string }, input: JsonValue) {
    // The App refuses a Machine it knows to be offline with the code alone.
    if (cause === 'the Machine is offline') throw new PluginError({ code: 'machine_unreachable', message: 'machine_unreachable' });
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: 'designer' } });
  } } as ActionsService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const studio = await mountStudio({ subPath: REPO_PATH, launchInput: { project: { projectKey: 'pricing', name: 'Pricing', checkout: {
    serverId: 'home', workspaceId: REPO.workspaceId, machineId: REPO.machineId, rootPath: '/projects/pricing', machineName: 'North laptop',
  } } },
  presentActionFailure: async failure => ({ reason: failure.ok ? '' : failure.message ?? 'Request failed.', nextStep: null, technicalDetails: [] }),
  async workAction(id, input) {
    if (id === DESIGN_ACTION_IDS.read) return repoOpen(repoWork('From Git', 58), '1');
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    return account.invokeAction(id, input as JsonValue, { surface: 'ui', accountScope: { serverId: 'home', accountId: 'designer' } });
  } });
  await setRepoHeadline(studio.root, 'Unsaved headline');
  await vi.waitFor(() => expect(studio.root.querySelector('.dce-repo-notice strong')?.textContent).toBe(words));
  expect(studio.root.querySelector('.dce-repo-notice')?.textContent).toContain('Your draft is still here.');
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved headline');
});

it('copies the visible checkout after its first offline Refresh, then refreshes on reconnect', async () => {
  let offline = false;
  let reads = 0;
  let head = repoOpen(repoWork('Visible before disconnect', 58), '1');
  const create = vi.fn(async (_input: unknown) => ({ artifactId: 'offline-copy' }));
  const studio = await mountStudio({ subPath: REPO_PATH, artifactUpload: {
    stage() { throw new Error('Expected the local snapshot to have no media.'); },
    create,
  }, async workAction(id) {
    if (id !== DESIGN_ACTION_IDS.read) throw new Error(`Unexpected checkout Action ${id}`);
    reads++;
    if (offline) throw new PluginError({ code: 'source_unavailable', message: 'The checkout Machine is offline.' });
    return head;
  } });
  expect(repoHeadline(studio.root).textContent).toBe('Visible before disconnect');
  offline = true;
  await openMore(studio.root);
  await act(async () => button(studio.root, 'Refresh checkout').click());
  await vi.waitFor(() => expect(studio.root.querySelector('#status')?.textContent).toBeTruthy());
  const readsAtFailure = reads;
  expect(readsAtFailure).toBe(2);

  const recovery = studio.root.querySelector<HTMLElement>('.dce-repo-notice');
  expect(recovery).not.toBeNull();
  expect(repoHeadline(studio.root).textContent).toBe('Visible before disconnect');
  await act(async () => button(recovery!, 'Save copy to Happier Home').click());
  expect(reads).toBe(readsAtFailure);
  expect(create).toHaveBeenCalledOnce();
  const request = ArtifactActionInputSchemasV1['artifact.create'].parse(create.mock.calls[0]![0]);
  if (!('body' in request) || typeof request.body !== 'string') throw new Error('Expected the local snapshot.');
  const copy = DesignWorkV1Schema.parse(JSON.parse(request.body));
  expect(copy.frames[FRAME]!.layerTree).toEqual(head.work.frames[FRAME]!.layerTree);
  expect(button(studio.root, 'Open').hidden).toBe(false);

  offline = false;
  head = repoOpen(repoWork('After reconnect', 59), '2');
  await act(async () => button(recovery!, 'Refresh').click());
  await vi.waitFor(() => expect(repoHeadline(studio.root).textContent).toBe('After reconnect'));
  expect(studio.root.querySelector('.dce-repo-notice')).toBeNull();
});

it('copies a refused checkout image replacement with its new SVG', async () => {
  const svg = (color: string) => new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M1 1L4 4" fill="${color}"/></svg>`);
  const original = createDesignPackageAssetV1('image/svg+xml', svg('red'));
  const replacement = svg('blue');
  const work = repoWork('In Git', 58);
  const frame = work.frames[FRAME]!;
  frame.layerTree.roots.push('picture');
  frame.layerTree.nodes.picture = { kind: 'element', namespace: 'html', tag: 'img', children: [],
    attributes: { 'data-name': 'Cover photo' }, styles: {}, assetId: original.assetId };
  work.assets.push(original.assetId);
  const head = { ...repoOpen(work, '1'), media: encodeDesignRepoActionMedia({ assets: [original], fontFaces: [] }) };
  let refused: unknown;
  let staged: ReturnType<typeof decodeDesignPackageV1> | undefined;
  const studio = await mountStudio({ subPath: REPO_PATH, artifactUpload: {
    stage({ arguments: [input] }) {
      staged = decodeDesignPackageV1(decodeBase64(input.base64));
      return input.uploadHandle;
    },
    async create() { return { artifactId: 'draft-copy' }; },
  }, async workAction(id, value) {
    if (id === DESIGN_ACTION_IDS.read) return head;
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    refused = value;
    throw new PluginError({ code: 'access_denied' });
  } });
  const row = [...studio.root.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .find(item => item.textContent?.includes('Cover photo'))!;
  await act(async () => row.click());
  await act(async () => button(studio.root, 'Replace image').click());
  const uploads = await openInsertPanel(studio.root, 'uploads');
  const picker = uploads.querySelector<HTMLInputElement>('input[aria-label="Replace image file"]')!;
  const file = new File([Uint8Array.from(replacement)], 'replacement.svg', { type: 'image/svg+xml' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => Uint8Array.from(replacement).buffer });
  Object.defineProperty(picker, 'files', { value: [file] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  expect(refused).toMatchObject({ operations: expect.arrayContaining([expect.objectContaining({ op: 'set_asset', nodeId: 'picture' })]) });
  expect(studio.root.querySelector('[role=alert]')?.textContent).toContain('read-only');
  await act(async () => button(studio.root, 'Save copy to Happier Home').click());
  expect(staged).toBeDefined();
  const copy = DesignWorkV1Schema.parse(JSON.parse(staged!.snapshot));
  const picture = copy.frames[FRAME]!.layerTree.nodes.picture;
  expect(picture).toMatchObject({ kind: 'element', assetId: expect.any(String) });
  if (picture?.kind !== 'element') throw new Error('Expected the copied picture');
  expect(picture.assetId).not.toBe(original.assetId);
  expect(new TextDecoder().decode(staged!.assets.get(picture.assetId ?? '')?.bytes)).toContain('fill="blue"');
});

it.each([
  { width: 1440, machineId: REPO.machineId, machineName: 'North laptop' },
  { width: 390, machineId: 'machine-b', machineName: 'Blue workstation' },
])('shows the Machine in the checkout badge at $width px', async ({ width, machineId, machineName }) => {
  const ref = { ...REPO, machineId };
  const subPath = `repo-work/${ref.workspaceId}/${ref.machineId}/${ref.path}`;
  const project = { projectKey: 'pricing-project', name: 'Pricing', checkout: {
    serverId: 'home', workspaceId: ref.workspaceId, machineId, rootPath: '/projects/pricing', machineName,
  } };
  const { root } = await mountStudio({ width, subPath, launchInput: { project }, async workAction(id, input) {
    expect(id).toBe(DESIGN_ACTION_IDS.read);
    expect(input).toMatchObject({ ref });
    return { ...repoOpen(repoWork('Pricing', 91), '9'), ref };
  } });
  expect(repoHeadline(root).textContent).toBe('Pricing');
  const checkout = root.querySelector(width === 390 ? '.dce-checkout-strip .dce-checkout-identity' : '.dce-checkout-identity');
  expect(checkout?.textContent).toContain(machineName);
});

it('leads a phone Back to Design Home from a repository Design opened by its address', async () => {
  const { root, openSurface } = await mountStudio({ width: 390, subPath: REPO_PATH, async workAction(id) {
    expect(id).toBe(DESIGN_ACTION_IDS.read);
    return repoOpen(repoWork('Pricing', 91), '9');
  } });
  expect(repoHeadline(root).textContent).toBe('Pricing');
  await act(async () => button(root, 'Back').click());
  await vi.waitFor(() => expect(openSurface).toHaveBeenCalledWith(DESIGN_HOME_ID, undefined, expect.anything()));
});

it('keeps offline recovery on the exact checkout and consumes the canonical Project destination', async () => {
  const project = { projectKey: 'pricing-project', name: 'Pricing', checkout: {
    serverId: 'home', workspaceId: REPO.workspaceId, machineId: REPO.machineId, rootPath: '/projects/pricing',
    machineName: 'North laptop',
  } };
  const href = '/host-owned-project-destination';
  const studio = await mountStudio({ subPath: REPO_PATH, launchInput: { project }, async workAction(id, input) {
    if (id === 'projects.pages.list') {
      expect(input).toEqual({ workspaceRefId: REPO.workspaceId, serverId: 'home' });
      // Host transport supplies the real page catalog contract; Design consumes its opaque href.
      return ProjectPagesListOutputV1Schema.parse({ pages: [{ id: 'other', title: 'Other page', icon: 'edit', kind: 'plugin',
        href: '/other-project-page', disabledReason: null, destination: { pluginId: 'other.plugin', localId: DESIGN_PAGE_ID } },
        { id: 'design', title: 'Design', icon: 'edit', kind: 'plugin', href, disabledReason: null,
        destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PAGE_ID } }] });
    }
    if (id === 'workspace.tabs.open') return { ok: true };
    throw new PluginError({
      code: 'source_unavailable',
      failureCause: { phase: 'machine.rpc', errorClass: 'Error', errorCode: 'machine_offline', httpStatus: null },
    });
  } });
  expect.soft(studio.root.querySelector('#status')?.textContent).toContain('North laptop is offline.');
  // Words and ways on, not the file path or the computer's number.
  expect(studio.root.textContent).not.toContain(REPO.machineId);
  expect(studio.root.textContent).not.toContain(REPO.path);
  // No discovery or substitute checkout is attempted until the person presses Back.
  expect(studio.executeAction.mock.calls.map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.read]);
  await act(async () => button(studio.root, 'Back to Pricing').click());
  expect(studio.executeAction.mock.calls.filter(([id]) => id === 'workspace.tabs.open').map(([, input]) => input))
    .toEqual([{ href }]);
  await act(async () => button(studio.root, 'Retry').click());
  expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.read).map(([, input]) => input)).toEqual([
    { ref: REPO, includeAssets: 'scene' }, { ref: REPO, includeAssets: 'scene' },
  ]);
});

it('keeps the unavailable Work ref until an explicit checkout choice and reopens its path in that accepted checkout', async () => {
  const checkout = { serverId: 'home', workspaceId: 'accepted-b', machineId: 'machine-b', rootPath: '/repo' };
  const next = { ...REPO, workspaceId: checkout.workspaceId, machineId: checkout.machineId };
  const choose = vi.fn<PluginUiHostApi['selectActionInput']>()
    .mockResolvedValueOnce({ kind: 'cancelled' })
    .mockResolvedValueOnce({ kind: 'projectCheckout', checkout });
  const studio = await mountStudio({ subPath: REPO_PATH, selectActionInput: choose, async workAction(id, value) {
    expect(id).toBe(DESIGN_ACTION_IDS.read);
    const ref = (value as { ref: typeof REPO }).ref;
    if (ref.workspaceId === REPO.workspaceId) throw new PluginError({ code: 'source_unavailable' });
    expect(ref).toEqual(next);
    return repoOpen(repoWork('Chosen checkout Work', 91), '9');
  } });
  expect(choose).not.toHaveBeenCalled();
  expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.read)).toHaveLength(1);
  await act(async () => button(studio.root, 'Choose checkout').click());
  expect(studio.replacePageLocation).not.toHaveBeenCalled();
  expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.read)).toHaveLength(1);
  await act(async () => button(studio.root, 'Choose checkout').click());
  expect(choose).toHaveBeenLastCalledWith({ hostAction: { action: 'externalActionTarget', projection: 'projectCheckout' },
    projectQuery: { kind: 'saved', sourceWorkspaceId: REPO.workspaceId } }, { signal: expect.any(AbortSignal) });
  expect(studio.replacePageLocation).toHaveBeenLastCalledWith(
    `repo-work/${encodeURIComponent(next.workspaceId)}/${encodeURIComponent(next.machineId)}/${next.path}`,
    { signal: expect.any(AbortSignal), backLocation: REPO_PATH },
  );
  expect(repoHeadline(studio.root).textContent).toBe('Chosen checkout Work');
});

it.each(['Back result', 'Back failure', 'checkout picker failure', 'checkout route acknowledgment'] as const)(
  'ignores a stale %s after Retry opens the original Work', async pending => {
    const href = '/project/design';
    const checkout = { serverId: 'home', workspaceId: 'accepted-b', machineId: 'machine-b', rootPath: '/repo' };
    const catalog = Promise.withResolvers<ReturnType<typeof ProjectPagesListOutputV1Schema.parse>>();
    const picker = Promise.withResolvers<Awaited<ReturnType<PluginUiHostApi['selectActionInput']>>>();
    const location = Promise.withResolvers<void>();
    const retriedWork = Promise.withResolvers<ReturnType<typeof repoOpen>>();
    const back = pending === 'Back result' || pending === 'Back failure';
    const route = pending === 'checkout route acknowledgment';
    const selectActionInput: PluginUiHostApi['selectActionInput'] = () => route
      ? Promise.resolve({ kind: 'projectCheckout', checkout })
      : picker.promise;
    let reads = 0;
    let locationSignal: AbortSignal | undefined;
    const studio = await mountStudio({ subPath: REPO_PATH, selectActionInput,
      async replaceTo(subPath, signal) {
        locationSignal = signal;
        await location.promise;
        return subPath;
      },
      async workAction(id, value) {
        if (id === 'projects.pages.list') return catalog.promise;
        if (id === 'workspace.tabs.open') return { ok: true };
        expect(id).toBe(DESIGN_ACTION_IDS.read);
        if (++reads === 1) throw new PluginError({ code: 'source_unavailable' });
        if ((value as { ref: typeof REPO }).ref.workspaceId === checkout.workspaceId) {
          return repoOpen(repoWork('Stale checkout Work', 92), '3');
        }
        expect(value).toEqual({ ref: REPO, includeAssets: 'scene' });
        return retriedWork.promise;
      },
    });

    await act(async () => button(studio.root, back ? 'Back to Project' : 'Choose checkout').click());
    if (route) expect(studio.replacePageLocation).toHaveBeenCalledOnce();
    await act(async () => button(studio.root, 'Retry').click());
    const status = studio.root.querySelector('#status');
    expect(status?.getAttribute('aria-busy')).toBe('true');
    const refused = new PluginError({ code: 'source_unavailable' });
    await act(async () => {
      switch (pending) {
        case 'Back result':
          catalog.resolve(ProjectPagesListOutputV1Schema.parse({ pages: [{ id: 'design', title: 'Design',
            icon: 'edit', kind: 'plugin', href, disabledReason: null,
            destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PAGE_ID } }] }));
          break;
        case 'Back failure':
          catalog.reject(refused);
          break;
        case 'checkout picker failure':
          picker.reject(refused);
          break;
        case 'checkout route acknowledgment':
          location.resolve();
          break;
      }
    });
    expect.soft(status?.getAttribute('aria-busy'), 'the active Retry retains its status').toBe('true');
    expect.soft(studio.executeAction.mock.calls.filter(([id]) => id === 'workspace.tabs.open'),
      'the retired panel cannot open a Project tab').toEqual([]);
    if (route) expect.soft(locationSignal?.aborted, 'the retired panel cancels pending host navigation').toBe(true);
    await act(async () => retriedWork.resolve(repoOpen(repoWork('Retried original Work', 91), '2')));
    expect(repoHeadline(studio.root).textContent).toBe('Retried original Work');
  },
);

it.each(['project', 'session'] as const)('opens the exact File Tree manifest in the %s Studio destination', async owner => {
  const { workspaceId, machineId, path } = REPO;
  const readResource = emptyBuiltSummary();
  const studio = await mountStudio({ fileViewer: { owner, checkout: { workspaceId, machineId, path } },
    readResource, watchResource: async () => ({ dispose() {} }),
    async workAction(id, value) {
      expect(id).toBe(DESIGN_ACTION_IDS.read);
      expect(value).toEqual({ ref: REPO, includeAssets: 'scene' });
      return repoOpen(repoWork('File Tree work', 91), '9');
    },
  });
  expect(repoHeadline(studio.root).textContent).toBe('File Tree work');
  await vi.waitFor(() => expect(readResource.mock.calls.map(([resource]) => resource)).toEqual([
    { hostRead: 'artifact.get', input: { artifactId: designRepoBuildArtifactId('person', REPO), includeDesignBuilds: true } },
  ]));
  expect(studio.executeAction.mock.calls.map(([id]) => id)).toEqual([DESIGN_ACTION_IDS.read]);
});

it.each(['project', 'session'] as const)('reopens an alternate checkout from the %s File Tree in the Studio page', async owner => {
  const checkout = { serverId: 'home', workspaceId: 'accepted-b', machineId: 'machine-b', rootPath: '/repo' };
  const expected = { ...REPO, workspaceId: checkout.workspaceId, machineId: checkout.machineId };
  const viewer = await mountStudio({ fileViewer: { owner, checkout: REPO },
    // The Details binding can open Studio but has no page-local replacement.
    replaceTo: () => { throw new PluginError({ code: 'unavailable' }); },
    selectActionInput: async () => ({ kind: 'projectCheckout', checkout }),
    async workAction(id, value) {
      expect(id).toBe(DESIGN_ACTION_IDS.read);
      expect(value).toEqual({ ref: REPO, includeAssets: 'scene' });
      throw new PluginError({ code: 'source_unavailable' });
    },
  });
  await act(async () => button(viewer.root, 'Choose checkout').click());
  expect(viewer.openSurface).toHaveBeenCalledOnce();
  const [destination, input, options] = viewer.openSurface.mock.lastCall!;
  expect(destination).toBe(DESIGN_STUDIO_ID);
  expect(input).toBeUndefined();
  expect(viewer.replacePageLocation).not.toHaveBeenCalled();
  await viewer.unmount();

  const studio = await mountStudio({ subPath: options?.subPath, async workAction(id, value) {
    expect(id).toBe(DESIGN_ACTION_IDS.read);
    expect(value).toEqual({ ref: expected, includeAssets: 'scene' });
    return repoOpen(repoWork('Alternate checkout Work', 91), '9');
  } });
  expect(repoHeadline(studio.root).textContent).toBe('Alternate checkout Work');
});

it.each(['its Project', 'Design Home', 'its Project after a failed save'] as const)(
  'saves an Account Work copy to Git when the Work was opened from %s', async from => {
  const checkout = { serverId: 'home', workspaceId: REPO.workspaceId, machineId: REPO.machineId, rootPath: '/private/worktree' };
  const selectActionInput = vi.fn(async () => ({ kind: 'projectCheckout' as const, checkout }));
  let offline = from === 'its Project after a failed save';
  let savedHeadline: string | undefined;
  const studio = await mountStudio({
    subPath: 'work/scratch', selectActionInput,
    ...(from !== 'Design Home' ? { launchInput: { project: { projectKey: 'pricing', name: 'Pricing', checkout } } } : {}),
    async workAction(id, value) {
      if (id === DESIGN_ACTION_IDS.edit) {
        if (offline) throw new PluginError({ code: 'network_error', message: 'Save unavailable.' });
        const edit = value as { operations: Array<{ op: string; text?: string }> };
        savedHeadline = edit.operations.find(operation => operation.op === 'set_text')?.text;
        return { frameRevision: 2, rebased: false, revision: { headerVersion: 1, bodyVersion: 2 } };
      }
      if (id === DESIGN_ACTION_IDS.copyToRepo) {
        expect(value).toEqual({ ref: { serverId: 'home', artifactId: 'scratch' }, target: REPO,
          revision: { headerVersion: 1, bodyVersion: from === 'its Project after a failed save' ? 2 : 1 } });
        if (from === 'its Project after a failed save') expect(savedHeadline).toBe('Unsaved headline');
        return { ref: REPO };
      }
      if (id === DESIGN_ACTION_IDS.read) return repoOpen(repoWork('Repository copy', 91), '9');
      if (id === 'projects.list') return { v: 1, items: [], coverage: 'complete', truncated: false };
      throw new Error(id);
    },
  });
  await act(async () => studio.root.querySelector<HTMLButtonElement>('[aria-label*="rename or link to a Project"]')!.click());
  await act(async () => [...studio.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(candidate => candidate.textContent?.includes('Save a copy to a repository'))!.click());
  expect(selectActionInput).toHaveBeenCalledTimes(from === 'Design Home' ? 1 : 0);
  const accountHeadline = () => studio.root.querySelector(`[data-dce-placement="${FRAME}:mobile"]`)!.shadowRoot!
    .querySelector<HTMLElement>('h1[data-sc-layer]')!;
  if (offline) {
    await setRepoLayerText(accountHeadline(), 'Unsaved headline');
    expect(accountHeadline().textContent).toBe('Unsaved headline');
    expect(button(studio.root, 'Retry').disabled).toBe(false);
  }
  const folder = studio.root.querySelector<HTMLInputElement>('input[name="folder"]')!;
  folder.value = 'pricing';
  if (offline) {
    await act(async () => button(studio.root, 'Save copy').click());
    expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.copyToRepo)).toHaveLength(0);
    expect(accountHeadline().textContent).toBe('Unsaved headline');
    offline = false;
  }
  await act(async () => button(studio.root, 'Save copy').click());
  expect(studio.replacePageLocation).toHaveBeenCalledWith(REPO_PATH, { backLocation: 'work/scratch', signal: expect.any(AbortSignal) });
  expect(repoHeadline(studio.root).textContent).toBe('Repository copy');
});

it.each([
  ['a stopped copy', { code: 'cancelled',
    failureCause: { phase: 'dispatch', errorClass: 'AbortError', errorCode: null, httpStatus: null } }, 'The request was cancelled.'],
  ['a copy to an offline Machine', { code: 'source_unavailable', message: 'Open this Project on the Machine with this checkout.',
    failureCause: { phase: 'machine.rpc', errorClass: 'Error', errorCode: 'machine_unreachable', httpStatus: null } }, 'North laptop is offline.'],
] as const)('shows %s in the repository form and keeps the folder name', async (_case, refusal, words) => {
  const checkout = { serverId: 'home', workspaceId: REPO.workspaceId, machineId: REPO.machineId, rootPath: '/private/worktree',
    machineName: 'North laptop' };
  const completion = Promise.withResolvers<JsonValue>();
  const studio = await mountStudio({
    subPath: 'work/scratch',
    launchInput: { project: { projectKey: 'pricing', name: 'Pricing', checkout } },
    presentActionFailure: async failure => {
      const reason = failure.errorCode === 'cancelled' ? 'The request was cancelled.' : 'Request failed.';
      return { reason, nextStep: null, technicalDetails: [] };
    },
    async workAction(id) {
      if (id === DESIGN_ACTION_IDS.copyToRepo) return completion.promise;
      if (id === 'projects.list') return { v: 1, items: [], coverage: 'complete', truncated: false };
      throw new Error(id);
    },
  });
  await act(async () => studio.root.querySelector<HTMLButtonElement>('[aria-label*="rename or link to a Project"]')!.click());
  await act(async () => [...studio.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(candidate => candidate.textContent?.includes('Save a copy to a repository'))!.click());
  const form = studio.root.querySelector<HTMLFormElement>('form[aria-label="Save a copy to a repository"]')!;
  const folder = form.querySelector<HTMLInputElement>('input[name="folder"]')!;
  folder.value = 'new-pricing';
  await act(async () => button(form, 'Save copy').click());
  expect(button(form, 'Saving…').disabled).toBe(true);
  await act(async () => completion.reject(new PluginError(refusal)));
  expect(folder.value).toBe('new-pricing');
  expect(button(form, 'Save copy').disabled).toBe(false);
  expect(form.querySelector('[role="alert"]')?.textContent).toBe(words);
  expect(studio.replacePageLocation).not.toHaveBeenCalled();
});

it.each(['retained', 'expired', 'latest'] as const)('copies the revision shown in Refine when its version is %s', async availability => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-refine-copy-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const ref = { serverId: 'home', artifactId: 'scratch' };
  const original = { headerVersion: 1, bodyVersion: 1 };
  const latest = { headerVersion: 2, bodyVersion: 2 };
  function drawing(headline: string, version: number) {
    const picture = createDesignPackageAssetV1('image/svg+xml', new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${version}" height="1"/>`,
    ));
    const work = repoWork(headline, version, '<img data-node-id="picture" alt="Cover">');
    const tree = work.frames[FRAME]!.layerTree;
    const node = tree.nodes.picture;
    if (node?.kind !== 'element') throw new Error('Expected the cover image.');
    tree.nodes.picture = { ...node, assetId: picture.assetId };
    work.assets.push(picture.assetId);
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [picture] });
    const blobId = `f99bbb17-f144-49b6-9aa3-f7d8f490a0c${version}`;
    return { headline, picture, work, bytes, body: { mime: DESIGN_PACKAGE_MIME_V1, blobId, sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) } };
  }
  const shown = drawing('Retained pricing headline', 1);
  const current = drawing('Current pricing headline', 2);
  let head = original;
  let retained = true;
  const readArtifact: NonNullable<StudioScenario['readArtifact']> = async ({ artifactId, revision = head }) => {
    expect(artifactId).toBe(ref.artifactId);
    if (revision.bodyVersion === original.bodyVersion && !retained) {
      throw new PluginError({ code: 'artifact_revision_unavailable' });
    }
    const selected = revision.bodyVersion === original.bodyVersion ? original : latest;
    const { work, bytes, body } = selected === original ? shown : current;
    return { bytes, result: { artifact: { artifactId: ref.artifactId, revision: selected, ownerAccountId: 'designer', access: 'owner',
      seq: selected.bodyVersion, createdAt: 1, updatedAt: selected.bodyVersion, header: { kind: work.kind, title: 'Pricing' }, body } } };
  };
  const accountScope = { serverId: ref.serverId, accountId: 'designer' };
  const daemonActions = { async execute(id: string, value: JsonValue, options?: ActionExecutionOptions) {
    if (id !== 'artifact.get') throw new Error(`Unexpected Machine Action ${JSON.stringify(id)}`);
    expect(options?.artifactBinaryTransfer?.expectedHomeServerId).toBe(ref.serverId);
    const input = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
    const { result, bytes } = await readArtifact(input);
    options?.artifactBinaryTransfer?.opened?.(input.artifactId, bytes);
    return result;
  } } as ActionsService;
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    actions: daemonActions, worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  const actions: ActionsService = { async execute(id, value, options) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } };
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const copy = Promise.withResolvers<JsonValue | null>();
  let notifyRevision: (() => void) | undefined;
  const studio = await mountStudio({
    launchInput: { artifactId: ref.artifactId, frameId: FRAME, revision: original, originalRevision: original,
      project: { projectKey: 'pricing', name: 'Pricing', checkout: { serverId: ref.serverId, workspaceId: REPO.workspaceId,
        machineId: REPO.machineId, rootPath: directory } } },
    readArtifact,
    async readResource() {
      const bytes = new TextEncoder().encode(JSON.stringify(head));
      return { bytes, contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(bytes)}` };
    },
    async watchResource(resource, listener, options) {
      if ('hostRead' in resource && resource.hostRead === 'artifact.get') {
        notifyRevision = () => { if (!options?.signal?.aborted) listener({ kind: 'invalidated' }); };
      }
      return { subscriptionId: 'revision', dispose() {} };
    },
    workAction(id, value) {
      const result = account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
      if (id === DESIGN_ACTION_IDS.copyToRepo) copy.resolve(result);
      return result;
    },
  });
  if (availability === 'latest') head = latest;
  await act(async () => button(studio.root, 'Refine').click());
  if (availability === 'latest') await act(async () => button(studio.root, 'Refine latest').click());
  const expected = availability === 'latest' ? current : shown;
  const workTitle = await vi.waitFor(() => {
    const trigger = studio.root.querySelector<HTMLButtonElement>('[aria-label*="rename or link to a Project"]');
    expect(trigger).not.toBeNull();
    const canvas = [...studio.root.querySelectorAll('[data-dce-placement]')];
    expect(canvas.some(frame => frame.shadowRoot?.textContent?.includes(expected.headline))).toBe(true);
    return trigger!;
  });
  // Another editor writes after Refine opens, while this canvas still shows the original version.
  head = latest;
  retained = availability !== 'expired';
  expect(notifyRevision).toBeDefined();
  await act(async () => notifyRevision!());
  await act(async () => workTitle.click());
  await act(async () => [...studio.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(candidate => candidate.textContent?.includes('Save a copy to a repository'))!.click());
  studio.root.querySelector<HTMLInputElement>('input[name="folder"]')!.value = 'pricing';
  await act(async () => {
    button(studio.root, 'Save copy').click();
    if (availability === 'expired') {
      await expect(copy.promise).rejects.toMatchObject({ code: 'artifact_revision_unavailable' });
    } else {
      await expect(copy.promise).resolves.toMatchObject({ ref: REPO });
    }
  });
  if (availability === 'expired') {
    await expect(readdir(directory)).resolves.toEqual([]);
    return;
  }
  const manifest = decodeDesignRepoManifest(await readFile(join(directory, REPO.path))).value;
  const contents = await readFile(join(directory, dirname(REPO.path), manifest.frames[FRAME]!.file), 'utf8');
  expect(contents).toContain(expected.headline);
  const picture = manifest.assets[expected.picture.assetId];
  expect(picture).toBeDefined();
  expect(encodeBase64(await readFile(join(directory, dirname(REPO.path), picture!.file)))).toBe(encodeBase64(expected.picture.bytes));
});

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

it('keeps the Social post text when the Studio goes back to Design Home', async () => {
  const draft = { socialDraft: { text: 'Lumen 1.43 ships today.', draftId: 'draft-1' } };
  const { openSurface } = await mountStudio({ launchInput: draft });
  expect(openSurface).toHaveBeenCalledWith(DESIGN_HOME_ID, draft, expect.anything());
});

it('opens a saved Design System on system/<id> in its Soul preview, and its Back returns to Design Home', async () => {
  const { root, openSurface, openResource, publishCurrentUiContext } = await mountStudio({
    subPath: 'system/northstar',
  });
  // The page says which system it shows, so its tab carries that name.
  expect(publishCurrentUiContext).toHaveBeenLastCalledWith({ entity: { kind: 'design-system', label: 'Northstar', reference: { serverId: 'home', artifactId: 'northstar' } } });
  expect(root.textContent).toContain('Tokens');
  expect(root.textContent).toContain('Soul');
  await act(async () => button(root, 'Share').click());
  expect(openResource).toHaveBeenCalledWith({ kind: 'artifact', artifactId: 'northstar', presentation: 'share' }, expect.anything());
  await act(async () => button(root, 'Back').click());
  expect(openSurface).toHaveBeenCalledWith(
    DESIGN_HOME_ID,
    undefined,
    expect.anything(),
  );
});

it.each([1440, 390])('shows who can read an encrypted Design System comment at %ipx', async width => {
  const { root } = await mountStudio({
    subPath: 'system/northstar', width, accountEncryptionMode: 'e2ee',
    async readArtifact() {
      return { bytes: new Uint8Array(), result: { artifact: {
        artifactId: 'northstar', header: { kind: SYSTEM.kind, title: 'Northstar' },
        access: 'owner', ownerAccountId: 'person', storageMode: 'e2ee', seq: 1, createdAt: 1, updatedAt: 1,
        body: JSON.stringify(SYSTEM), revision: { headerVersion: 1, bodyVersion: 1 },
      } } };
    },
  });
  await act(async () => button(root, 'Comment').click());
  await act(async () => button(root, 'Add a comment').click());
  const field = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
  expect(field).not.toBeNull();
  expect(root.querySelector('[role="radiogroup"][aria-label="Who it’s for"]')).toBeNull();
  expect(button(root, 'Back')).toBeDefined();
  expect(button(root, 'Post comment').disabled).toBe(true);
  expect(root.textContent).toContain('Everyone who can open this design can read it. Agents following the discussion can see it.');
  const descriptionId = field?.getAttribute('aria-describedby');
  expect(descriptionId && document.getElementById(descriptionId)?.textContent).toContain('Everyone who can open this design can read it.');
});

it.each(['503', 'missing', 'not found', 'denied'] as const)('offers a saved System reread only when it can recover from %s', async failure => {
  const readArtifact = vi.fn<NonNullable<StudioScenario['readArtifact']>>()
    .mockImplementationOnce(async () => {
      if (failure === '503') throw new PluginError({ code: 'artifact_content_unavailable', message: 'Artifact details are unavailable: 503' });
      if (failure === 'not found') throw new PluginError({ code: 'not_found' });
      if (failure === 'denied') throw new PluginError({ code: 'artifact_access_forbidden' });
      return { result: { artifact: null }, bytes: new Uint8Array() };
    })
    .mockResolvedValue({ bytes: new Uint8Array(), result: { artifact: {
      artifactId: 'northstar', header: { kind: SYSTEM.kind, title: 'Northstar' },
      access: 'owner', ownerAccountId: 'person', seq: 1, createdAt: 1, updatedAt: 1,
      body: JSON.stringify(SYSTEM), revision: { headerVersion: 1, bodyVersion: 1 },
    } } });
  const { root, openSurface } = await mountStudio({ subPath: 'system/northstar', readArtifact });
  expect(root.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(readArtifact).toHaveBeenCalledTimes(1);
  if (failure === '503') {
    await act(async () => button(root, 'Try again').click());
    expect(root.querySelector('h1')?.textContent).toBe('Northstar');
    expect(readArtifact).toHaveBeenCalledTimes(2);
  } else {
    expect([...root.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Try again');
    await act(async () => button(root, 'Back to Design').click());
    expect(openSurface).toHaveBeenCalledWith(DESIGN_HOME_ID, undefined, expect.anything());
  }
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

it('imports a DESIGN.md through the Soul preview, saves it in a folder, and opens it', async () => {
  const { root, executeAction, replacePageLocation } = await mountStudio({
    subPath: 'import',
    width: 390,
    selectActionInput: async () => ({ kind: 'artifactFolder', folderId: 'brand' }),
    async workAction(id) {
      if (id === 'artifact.folders.list') return { status: 'ok', revision: 3, items: [{ id: 'brand', name: 'Brand', parentId: null }] };
      if (id === 'artifact.folder.set') return { status: 'ok' };
      throw new Error(id);
    },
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
  await act(async () => button(root, 'Folder').click());
  expect(button(root, 'Brand')).toBeDefined();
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
  expect(executeAction).toHaveBeenCalledWith(
    'artifact.folder.set', { artifactId: 'imported', folderId: 'brand', expectedRevision: 3 }, expect.anything(),
  );
  expect(root.querySelectorAll('.dss-pv')).toHaveLength(1);
});

it('retries opening the created System after a navigation failure without saving again', async () => {
  const folderFailure = 'The selected folder could not be reached.';
  const { root, executeAction, replacePageLocation } = await mountStudio({
    subPath: 'import',
    width: 390,
    selectActionInput: async () => ({ kind: 'artifactFolder', folderId: 'brand' }),
    async workAction(id) {
      if (id === 'artifact.folders.list') return { status: 'ok', revision: 3, items: [{ id: 'brand', name: 'Brand', parentId: null }] };
      if (id === 'artifact.folder.set') return { status: 'unavailable', reason: folderFailure };
      throw new Error(id);
    },
  });
  const picker = root.querySelector<HTMLInputElement>('input[type=file]')!;
  const markdown = '# Imported Soul\n\n## Voice\nShort and clear.';
  const file = Object.assign(new File([markdown], 'DESIGN.md'), { text: async () => markdown });
  Object.defineProperty(picker, 'files', { value: [file] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  await act(async () => button(root, 'Folder').click());
  replacePageLocation.mockRejectedValueOnce(new Error('The saved System could not be opened.'));
  await act(async () => button(root, 'Save').click());

  const retry = button(root, 'Retry');
  expect(retry.hidden, 'opening failure gives the person a Retry action').toBe(false);
  expect([...root.querySelectorAll('button')].map(item => item.getAttribute('aria-label') ?? item.textContent?.trim())).not.toContain('Save');
  await act(async () => retry.click());

  expect(replacePageLocation.mock.calls.map(([path]) => path)).toEqual(['system/imported', 'system/imported']);
  expect(executeAction).toHaveBeenCalledWith('artifact.get', expect.objectContaining({ artifactId: 'imported' }), expect.anything());
  expect(root.querySelector('h1')?.textContent).toBe('Imported Soul');
  expect(root.querySelector('#status')?.textContent).toContain(folderFailure);
  expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.create')).toHaveLength(1);
  expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.folder.set')).toHaveLength(1);
});

it('imports the selected Project checkout’s DESIGN.md through the Home starter and saves only from its preview', async () => {
  const primary = { serverId: 'home', workspaceId: 'landing-primary', machineId: 'primary', rootPath: '/work/primary' };
  const alternate = { serverId: 'home', workspaceId: 'landing-alternate', machineId: 'remote', rootPath: '/work/alternate' };
  const makeProject = (workspaceAddress: typeof primary, label: string) => ({
    serverId: 'home', rootPath: workspaceAddress.rootPath, label, machineId: workspaceAddress.machineId,
    workspaceAddress, projectKey: { serverId: 'home', id: workspaceAddress.workspaceId },
    project: { serverId: 'home', projectKey: 'landing' }, hidden: false, pinned: false, listed: true,
    reachable: true, worktrees: [],
  });
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: {
      readDotenv: async () => undefined,
      listDotenv: async () => undefined,
      async readFiles({ paths, ...scope }) {
        expect(scope).toEqual({ projectKey: 'landing', workspace: alternate });
        expect(paths).toEqual(['DESIGN.md']);
        return paths.map(path => path === 'DESIGN.md'
          ? new TextEncoder().encode('# Alternate Soul\n\n## Voice\nSpeak with warmth.')
          : undefined);
      },
    },
  } });
  const actions = { async execute(id: string | { localId: string }, value: JsonValue, options?: ActionExecutionOptions) {
    expect(id).toEqual({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.extract });
    expect(options?.machineId).toBe(alternate.machineId);
    return daemon.invokeAction(DESIGN_ACTION_IDS.extract, value, { surface: 'plugin' });
  } } as ActionsService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const { root, executeAction, replacePageLocation } = await mountStudio({
    subPath: 'import',
    projects: [makeProject(primary, 'Landing primary'), makeProject(alternate, 'Landing alternate')],
    workAction: (id, value) => account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope: { serverId: 'home', accountId: 'designer' } }),
  });

  await act(async () => button(root, 'Choose Project checkout').click());
  const choice = [...root.querySelectorAll('button')].find(row => row.textContent?.includes('Landing alternate'));
  expect(choice).toBeDefined();
  await act(async () => choice!.click());
  await act(async () => button(root, 'Read DESIGN.md').click());

  expect(root.querySelector('h1')?.textContent).toBe('Alternate Soul');
  expect(root.textContent).toContain('Speak with warmth.');
  expect(executeAction.mock.calls.some(([id]) => id === 'artifact.create')).toBe(false);
  await act(async () => button(root, 'Save design system').click());
  expect(executeAction).toHaveBeenCalledWith(
    'artifact.create',
    {
      header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Alternate Soul' },
      body: expect.stringContaining('Speak with warmth.'),
    },
    expect.anything(),
  );
  expect(replacePageLocation).toHaveBeenCalledWith('system/imported', expect.anything());
});

it('extracts a named Machine’s Project checkout into the Studio preview', async () => {
  const workspace = { serverId: 'home', workspaceId: 'landing', machineId: 'machine', rootPath: '/work/landing' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: {
      readDotenv: async () => undefined,
      listDotenv: async () => undefined,
      async readFiles({ paths, ...scope }) {
        expect(scope).toEqual({ projectKey: 'landing', workspace });
        return paths.map(path => path === 'DESIGN.md'
          ? new TextEncoder().encode('# Marsh Notes\n\n## Voice\nLeave room for field observations.')
          : undefined);
      },
    },
  } });
  const actions = { async execute(id: string | { localId: string }, value: JsonValue, options?: ActionExecutionOptions) {
    expect(id).toEqual({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.extract });
    expect(options?.machineId).toBe(workspace.machineId);
    return daemon.invokeAction(DESIGN_ACTION_IDS.extract, value, { surface: 'plugin' });
  } } as ActionsService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const { root } = await mountStudio({
    subPath: 'project/create-repo',
    launchInput: { project: { projectKey: 'landing', name: 'Landing', checkout: { ...workspace, machineName: 'Marsh workstation' } } },
    workAction: (id, value) => account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope: { serverId: 'home', accountId: 'designer' } }),
  });

  await act(async () => button(root, 'Extract').click());

  expect(root.querySelector('[role="alert"]')?.textContent).toBeUndefined();
  expect(root.textContent).toContain('Leave room for field observations.');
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

it.each([
  ['create', 'h2', 'New design system'],
  ['registry', 'h1', 'Design systems'],
])('opens the %s starter from Design Home without a Project', async (flow, heading, title) => {
  const { root, executeAction } = await mountStudio({ subPath: `systems/${flow}` });
  expect(root.querySelector(heading)?.textContent).toBe(title);
  expect(executeAction.mock.calls.some(([id]) => id === 'projects.sources.read')).toBe(false);
});

/** The host's media catalog as a mounted page receives it: online photos, an icon source with sets, and Store packs. */
function mediaCatalog() {
  const art = (body: string) => encodeBase64(new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">${body}</svg>`));
  const house = art('<path d="M3 11 12 4l9 7" stroke="currentColor" fill="none"/>');
  const ship = art('<circle cx="12" cy="12" r="9" fill="#f40"/>');
  const sources = {
    photo: [{ sourceId: 'happier.pexels', kind: 'photo' as const, name: 'Pexels', delivery: 'copied' as const },
      { sourceId: 'happier.pixabay', kind: 'photo' as const, name: 'Pixabay', delivery: 'copied' as const }],
    icon: [{ sourceId: 'iconify', kind: 'icon' as const, name: 'Iconify', delivery: 'copied' as const }],
    sticker: [{ sourceId: 'happier.packs', kind: 'sticker' as const, name: 'Packs', delivery: 'copied' as const, offline: true as const }],
  };
  const sets = [{ id: 'lucide', title: 'Lucide', rights: { label: 'ISC' } }, { id: 'ph', title: 'Phosphor', rights: { label: 'MIT' } }];
  const requests: Array<Parameters<NonNullable<StudioScenario['browseMedia']>>[0]> = [];
  const browseMedia = (async (request: Parameters<NonNullable<StudioScenario['browseMedia']>>[0]) => {
    requests.push(request);
    if (request.op === 'sources') return { kind: 'sources', sources: request.kinds.flatMap(kind => sources[kind as keyof typeof sources] ?? []) };
    if (request.op === 'acquire') return request.sourceId === 'happier.pexels'
      ? { kind: 'bytes', mediaType: 'image/png', contentBase64: PNG_2PX, rights: { label: 'Pexels License' }, credit: { text: 'Photo by Marco Silva on Pexels' } }
      : { kind: 'bytes', mediaType: 'image/svg+xml', contentBase64: request.sourceId === 'iconify' ? house : ship,
          rights: { label: 'ISC' }, credit: { text: request.sourceId === 'iconify' ? 'Lucide (ISC)' : 'Pine' } };
    if (request.kind === 'icon') {
      const items = ['lucide', 'ph'].filter(set => !request.collection || request.collection === set)
        .map(collection => ({ itemRef: `${collection}:house`, label: 'house', collection, previewUrl: `data:image/svg+xml;base64,${house}` }));
      return { kind: 'results', items: 'house'.includes(request.query) ? items : [], collections: sets };
    }
    if (request.kind === 'sticker') return { kind: 'results', collections: [{ id: 'ships', title: 'Ships', itemCount: 1, own: true }],
      items: [{ itemRef: 'ship', label: 'Red ship', collection: 'ships', previewUrl: `data:image/svg+xml;base64,${ship}` }] };
    return { kind: 'results', items: request.query ? [{ itemRef: 'night', label: 'City at night', previewUrl: 'https://images.unsplash.com/night',
      credit: { text: 'Marco Silva' } }] : [] };
  }) as NonNullable<StudioScenario['browseMedia']>;
  return { browseMedia, requests, house, ship };
}
const PNG_2PX = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGO4MSXiSJ4TQ56T4pIYcwAqkQVBjz5ZkAAAAABJRU5ErkJggg==';

const typeInto = (field: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

it('browses photos, icon sets and packs in the docked Insert panel and places them with their credit', async () => {
  const { browseMedia, requests } = mediaCatalog();
  const studio = await mountStudio({ subPath: 'work/scratch', browseMedia });
  const edits = () => studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit).map(([, value]) => value as Record<string, unknown>);

  const photos = await openInsertPanel(studio.root, 'photos');
  // A second real source shows the switch; nothing is searched for until there is a word.
  expect([...photos.querySelectorAll('[aria-label="Source"] [role=radio]')].map(item => item.textContent)).toEqual(['Pexels', 'Pixabay']);
  expect(photos.textContent).toContain('Search Pexels');
  await typeInto(photos.querySelector<HTMLInputElement>('input[type=search]')!, 'night');
  const photo = await vi.waitFor(() => insertChoice(photos, 'City at night'));
  expect(photo.textContent).toContain('Marco Silva');
  expect(photos.textContent).toContain('Copied into this design when placed. Any credit is kept with it.');
  await act(async () => photo.click());
  expect(edits().at(-1)).toMatchObject({ ref: { artifactId: 'scratch' }, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
    operations: [{ op: 'insert_layers' }], image: { mime: 'image/png', data: PNG_2PX } });
  expect(JSON.stringify(edits().at(-1))).toContain('Photo by Marco Silva on Pexels');

  const icons = await openInsertPanel(studio.root, 'icons');
  expect(icons.querySelector('section[aria-label=Shapes]')).not.toBeNull();
  expect(icons.querySelector('section[aria-label=Lucide]')?.textContent).toContain('ISC');
  expect(icons.querySelector('section[aria-label=Phosphor]')?.textContent).toContain('MIT');
  await act(async () => button(icons, 'Lucide').click());
  expect(requests.at(-1)).toMatchObject({ op: 'search', collection: 'lucide' });
  expect(icons.querySelector('section[aria-label=Phosphor]')).toBeNull();
  await typeInto(icons.querySelector<HTMLInputElement>('input[type=search]')!, 'zeppelin');
  await vi.waitFor(() => expect(icons.textContent).toContain('Nothing in Lucide is called “zeppelin”. Try a shorter word.'));
  await typeInto(icons.querySelector<HTMLInputElement>('input[type=search]')!, '');
  const houseTile = await vi.waitFor(() => insertChoice(icons, 'house'));
  await act(async () => houseTile.click());
  // An icon lands as layers a person can recolour, at icon size, with its licence credit.
  const icon = JSON.stringify(edits().at(-1));
  expect(edits().at(-1)).not.toHaveProperty('image');
  expect(icon).toContain('currentColor');
  expect(icon).toContain('"data-design-credit":"Lucide (ISC)"');
  expect(icon).toContain('"width":"48px"');

  const stickers = await openInsertPanel(studio.root, 'stickers');
  expect(stickers.querySelector('[aria-label="Source"]')).toBeNull();
  await act(async () => insertChoice(stickers, 'Red ship').click());
  expect(edits().at(-1)).toMatchObject({ image: { mime: 'image/svg+xml' } });
  // The person's own pack is also under Your uploads.
  const uploads = await openInsertPanel(studio.root, 'uploads');
  expect(uploads.querySelector('section[aria-label=Ships]')?.textContent).toBeDefined();
  // Textures need no source at all.
  const textures = await openInsertPanel(studio.root, 'textures');
  await act(async () => insertChoice(textures, 'Grain').click());
  expect(edits().at(-1)).toMatchObject({ image: { mime: 'image/svg+xml', svgMode: 'keep-original' }, operations: [{ op: 'insert_layers', parentId: null }] });
});

it('offers the same Insert categories in a phone sheet, which closes on the placed layer', async () => {
  const { browseMedia } = mediaCatalog();
  const studio = await mountStudio({ subPath: 'work/scratch', width: 390, browseMedia });
  const panel = await openInsertPanel(studio.root, 'stickers');
  expect(panel.closest('[role=dialog]')?.getAttribute('aria-label')).toBe('Insert');
  expect([...panel.querySelectorAll('[role=tab]')].map(tab => tab.textContent)).toEqual(
    ['Templates', 'Components', 'Photos', 'Icons and shapes', 'Illustrations', 'Stickers', 'Textures', 'Your uploads']);
  await act(async () => insertChoice(panel, 'Red ship').click());
  expect(studio.executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.edit)).toBe(true);
});

it('previews another design as a template, copies its frames through the frame Action and takes them out again', async () => {
  const otherWork = createPricingWork();
  const writes: unknown[] = [];
  const restored: unknown[] = [];
  let bodyVersion = 1;
  const studio = await mountStudio({ subPath: 'work/scratch', otherWork, async readArtifact({ artifactId }) {
    const launch = artifactId === 'launch';
    return { bytes: new Uint8Array(), result: { artifact: {
      artifactId: launch ? 'launch' : 'scratch',
      header: { kind: otherWork.kind, title: launch ? 'Launch kit' : 'Scratch' },
      access: 'owner', ownerAccountId: 'person', seq: bodyVersion, createdAt: 1, updatedAt: bodyVersion,
      body: JSON.stringify(otherWork),
      revision: { headerVersion: 1, bodyVersion: launch ? 1 : bodyVersion },
    } } };
  }, async workAction(id, value) {
    if (id === DESIGN_ACTION_IDS.restore) {
      restored.push(value);
      return { artifactId: 'scratch', revision: { headerVersion: 1, bodyVersion: ++bodyVersion } };
    }
    if (id !== DESIGN_ACTION_IDS.frame) throw new Error(id);
    writes.push(value);
    return { artifactId: 'scratch', revision: { headerVersion: 1, bodyVersion: ++bodyVersion }, frameIds: ['pricing-page'] };
  } });
  const panel = await openInsertPanel(studio.root, 'templates');
  const launch = await vi.waitFor(() => {
    const tile = insertChoice(panel, 'Launch kit');
    expect(tile.disabled).toBe(false);
    return tile;
  });
  expect(panel.textContent).not.toContain('Scratch');
  await act(async () => launch.click());
  const frames = Object.keys(otherWork.frames);
  if (frames.length > 1) await act(async () => button(panel, `Insert all ${frames.length}`).click());
  expect(writes).toEqual([{ ref: { serverId: 'home', artifactId: 'scratch' }, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
    parentId: expect.anything(), fromWork: { ref: { serverId: 'home', artifactId: 'launch' }, revision: { headerVersion: 1, bodyVersion: 1 } } }]);
  const undo = await vi.waitFor(() => {
    const found = [...studio.root.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Undo');
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => undo.click());
  expect(restored).toEqual([expect.objectContaining({ bodyVersion: 1 })]);
});

it.each(['editable', 'keep-original'] as const)('places imported checkout uploads after reopening (%s SVG)', async mode => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-gallery-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const readPaths: string[] = [];
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    readPaths.push(...paths);
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const empty = createPricingWork();
  empty.roots = ['components'];
  empty.nodes = { components: empty.nodes.components! };
  empty.frames = {};
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Checkout gallery', work: empty });
  await mkdir(join(directory, 'icons'));
  const icon = decodeBase64(PNG_2PX);
  await writeFile(join(directory, 'icons/one.png'), icon);
  await writeFile(join(directory, 'icons/two.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/><text><textPath>Label</textPath></text></svg>');

  const accountScope = { serverId: 'home', accountId: 'designer' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  const actions = { async execute(id: string | { localId: string }, value: JsonValue, options?: ActionExecutionOptions) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } } as ActionsService;
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  let imported: Promise<JsonValue | null> | undefined;
  const placements: Array<{ value: unknown; result: Promise<JsonValue | null> }> = [];
  const workAction = (id: string, value: unknown) => {
    const result = account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
    if (id === DESIGN_ACTION_IDS.assetsImportRepoFolder) imported = result;
    if (id === DESIGN_ACTION_IDS.edit) placements.push({ value, result });
    return result;
  };
  const first = await mountStudio({ subPath: REPO_PATH, workAction });
  const uploads = await openInsertPanel(first.root, 'uploads');
  await act(async () => insertChoice(uploads, 'Import assets…').click());
  const form = first.root.querySelector<HTMLFormElement>('form[aria-label="Import assets"]')!;
  form.querySelector<HTMLInputElement>('input')!.value = 'icons';
  await act(async () => {
    button(form, 'Import').click();
    await Promise.resolve();
    await expect(imported).resolves.toMatchObject({ assetIds: [expect.any(String), expect.any(String)] });
  });
  expect(form.textContent).toContain('Unsupported element <textPath>.');
  await act(async () => button(form, 'Close').click());
  const importedInOpenPicker = () => [...uploads.querySelectorAll<HTMLButtonElement>('button[aria-label="Image"]')];
  await vi.waitFor(() => expect(importedInOpenPicker(), 'CHECKOUT_UPLOADS_USE_IMPORTED_UNBOUND_MEDIA').toHaveLength(2));

  const manifestPath = join(directory, REPO.path);
  const manifest = decodeDesignRepoManifest(await readFile(manifestPath)).value;
  const storedPaths = Object.values(manifest.assets).map(asset => REPO.path.slice(0, REPO.path.lastIndexOf('/') + 1) + asset.file);
  await first.unmount();
  readPaths.length = 0;
  const reopened = await mountStudio({ subPath: REPO_PATH, workAction });
  expect(readPaths.filter(path => storedPaths.includes(path))).toEqual([]);
  const gallery = await openInsertPanel(reopened.root, 'uploads');
  const choices = () => [...gallery.querySelectorAll<HTMLButtonElement>('button[aria-label="Image"]')];
  await vi.waitFor(() => expect(choices()).toHaveLength(2));
  expect(readPaths.filter(path => storedPaths.includes(path))).toEqual(expect.arrayContaining(storedPaths));
  const previewSources = choices().map(choice => choice.querySelector('img')?.src);
  expect(previewSources.every(Boolean)).toBe(true);
  expect(new Set(previewSources).size).toBe(2);
  for (const [index, svg] of [false, true].entries()) {
    const choice = await vi.waitFor(() => {
      const match = choices().find(item => Boolean(item.textContent?.includes('SVG')) === svg);
      expect(match).toBeDefined();
      expect(match?.getAttribute('aria-disabled')).not.toBe('true');
      return match!;
    });
    await act(async () => choice.click());
    if (svg) {
      const confirm = await vi.waitFor(() => button(reopened.root, 'Import into design'));
      const original = reopened.root.querySelector<HTMLInputElement>('input[type=radio][value=keep-original]');
      expect(reopened.root.querySelector('input[type=radio][value=editable]:checked')).toBeTruthy();
      if (mode === 'keep-original') await act(async () => original!.click());
      await act(async () => confirm.click());
    }
    const placed = await vi.waitFor(() => {
      expect(placements).toHaveLength(index + 1);
      return placements[index]!;
    });
    expect(placed.value, 'Indexed checkout images need no image payload').not.toHaveProperty('image');
    expect(placed.value).not.toHaveProperty('source');
    await act(async () => { await expect(placed.result).resolves.toMatchObject({ frameRevision: expect.any(Number) }); });
  }
  const galleryReads = reopened.executeAction.mock.calls.filter(([id, value]) =>
    id === DESIGN_ACTION_IDS.read && (value as { includeAssets?: unknown }).includeAssets === true);
  expect(galleryReads).toHaveLength(1);

  const published = decodeDesignRepoManifest(await readFile(manifestPath)).value;
  const member = Object.values(published.frames).flatMap(frame => frame.assetIds ?? []);
  expect(member.sort()).toEqual(Object.entries(published.assets)
    .filter(([, asset]) => mode === 'keep-original' || asset.mime !== 'image/svg+xml').map(([id]) => id).sort());
  await reopened.unmount();
  const finalStudio = await mountStudio({ subPath: REPO_PATH, workAction });
  const scene = [...finalStudio.root.querySelectorAll('[data-dce-placement]')].map(placement => placement.shadowRoot)
    .find(shadow => shadow?.querySelector('img[data-sc-layer]'));
  expect(scene?.querySelectorAll('img[data-sc-layer]')).toHaveLength(mode === 'editable' ? 1 : 2);
  if (mode === 'editable') expect(scene?.querySelector('svg[data-sc-layer] rect[data-sc-layer]')).toBeTruthy();
});

it('freezes preference-only and checkout-only changes from Studio Share and keeps unchanged bytes stable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-store-review-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const writeTokens = (color: string) => writeFile(join(directory, 'tokens.css'), projectDesignTokensCss([
    { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': color } },
  ]));
  await writeFile(join(directory, 'DESIGN.md'), '# System');
  await writeTokens('#112233');
  await copyDesignWorkToRepo(checkout, {
    ref: REPO, title: 'Pricing Design', work: { ...repoWork('Pricing', 1), themeModes: [] },
  });

  const accountScope = { serverId: 'home', accountId: 'designer' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  onTestFinished(() => daemon.dispose());
  let alwaysIncludePersonalBreakpoints = false;
  const storage = { account: { kv: { async get() {
    return { revision: 1, value: { alwaysIncludePersonalBreakpoints, breakpoints: [720] } };
  } } } } as unknown as StorageService;
  const actions: ActionsService = { async execute(id, value) {
    if (typeof id !== 'string') return daemon.invokeAction(id.localId, value, {
      surface: 'plugin', requesterAccount: { accountId: accountScope.accountId },
    });
    if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: {} };
    throw new Error(`Unexpected Home Action ${id}`);
  } };
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(() => account.dispose());
  const invoke = (id: string, value: JsonValue) => account.invokeAction(id, value, { surface: 'ui', accountScope });
  const studio = await mountStudio({ fileViewer: { owner: 'project', checkout: REPO },
    workAction: (id, value) => invoke(id, value as JsonValue),
  });

  const freezeFromShare = async () => {
    studio.openResource.mockClear();
    const share = button(studio.root, 'Share');
    share.getBoundingClientRect = () => new DOMRect(900, 12, 72, 32);
    await act(async () => share.click());
    await act(async () => [...studio.root.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
      .find(candidate => candidate.textContent?.includes('Publish frozen preview'))!.click());
    const resource = await vi.waitFor(() => {
      const match = studio.openResource.mock.calls.find(([resource]) =>
        resource.kind === 'design_repo_work' && resource.presentation === 'share')?.[0];
      if (match?.kind !== 'design_repo_work' || !match.repoSaveBasis) throw new Error('Checkout Design did not reach Share.');
      return { ref: match.ref, repoSaveBasis: match.repoSaveBasis };
    });
    const frozen = await invoke(DESIGN_ACTION_IDS.previewFreeze, { ref: resource.ref, repoSaveBasis: resource.repoSaveBasis });
    if (!frozen || typeof frozen !== 'object' || !('contentBase64' in frozen) || typeof frozen.contentBase64 !== 'string') {
      throw new Error('Expected the frozen Store Design from Share.');
    }
    return {
      bytes: frozen.contentBase64,
      content: decodePublishedDesignContentV1('designTemplate', decodeBase64(frozen.contentBase64)),
    };
  };

  const published = await freezeFromShare();
  expect(published.content).toMatchObject({ themeModes: [{ tokens: { '--sc-ink': '#112233' } }] });
  expect(published.content.viewports).not.toContainEqual(expect.objectContaining({ width: 720 }));

  alwaysIncludePersonalBreakpoints = true;
  const preferenceOnly = await freezeFromShare();
  expect(preferenceOnly.content.viewports).toContainEqual(expect.objectContaining({ width: 720 }));
  expect(preferenceOnly.content.themeModes).toEqual(published.content.themeModes);
  expect(preferenceOnly.bytes).not.toBe(published.bytes);
  expect((await freezeFromShare()).bytes).toBe(preferenceOnly.bytes);

  await writeTokens('#abcdef');
  const checkoutOnly = await freezeFromShare();
  expect(checkoutOnly.content).toMatchObject({ themeModes: [{ tokens: { '--sc-ink': '#abcdef' } }] });
  expect(checkoutOnly.content.viewports).toEqual(preferenceOnly.content.viewports);
  expect(checkoutOnly.bytes).not.toBe(preferenceOnly.bytes);
});

it('follows a guest pin, preserves a refused reaction, and sends the reply back to the link', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-link-review-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const sibling = { ...REPO, path: '.happier/designs/alternate/work.json' };
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Pricing Design', work: repoWork('Pricing', 1) });
  await copyDesignWorkToRepo(checkout, { ref: sibling, title: 'Alternate Design', work: repoWork('Alternate pricing', 1) });

  const accountScope = { serverId: 'home', accountId: 'designer' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const associations = new Map<string, JsonValue>();
  const previews = new Map<string, { header: Record<string, unknown>; body: string }>();
  const storage = { account: { kv: { async get() { return null; } }, collection: () => ({
    async get(id: string) { return associations.has(id) ? { revision: 1, value: associations.get(id) } : null; },
    async query() { return { rows: [...associations.values()].map(value => ({ revision: 1, value })) }; },
    async put(value: { id: string }) { associations.set(value.id, value); return { revision: 1 }; },
  }) } } as unknown as StorageService;
  const actions = { async execute(id: string | { localId: string }, value: JsonValue) {
    if (typeof id !== 'string') return daemon.invokeAction(id.localId, value, {
      surface: 'plugin', requesterAccount: { accountId: accountScope.accountId },
    });
    if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: {} };
    if (id === 'artifact.create') {
      const input = ArtifactActionInputSchemasV1[id].parse(value);
      if (!input.artifactId || !('body' in input) || typeof input.body !== 'string') throw new Error('Expected a text preview.');
      previews.set(input.artifactId, { header: input.header, body: input.body });
      return { artifactId: input.artifactId, revision };
    }
    if (id === 'artifact.list') {
      const input = ArtifactActionInputSchemasV1[id].parse(value);
      return { items: [...previews.entries()].filter(([id]) => input.artifactIds?.includes(id)).map(([artifactId, preview]) => ({
        artifactId, header: preview.header, headerVersion: 1, ownerAccountId: accountScope.accountId,
        access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
      })) };
    }
    throw new Error(`Unexpected Home Action ${id}`);
  } } as ActionsService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const invoke = (id: string, value: JsonValue) => account.invokeAction(id, value, { surface: 'ui', accountScope });

  const shareId = 'pricing-review';
  let publicationId: string | undefined;
  type ReviewRow = ReturnType<typeof PublicShareReviewCommentV1Schema.parse>;
  const rows: ReviewRow[] = [];
  const ownerReaction = { actorId: 'person', equalityToken: 'B'.repeat(42) + 'A',
    reaction: { kind: 'unicode', emoji: '👍' } } as const;
  const guestReaction = { actorId: 'guest:reviewer', equalityToken: 'A'.repeat(43), mine: false,
    reaction: ownerReaction.reaction };
  let ownerReacted = true;
  let refuseReaction = false;
  const failureCause = { phase: 'discussion.reaction.mutate', errorClass: 'Error', errorCode: 'discussion_not_found', httpStatus: 404 } as const;
  const requestId = 'reaction-request';
  const notice = 'The discussion is unavailable.';
  const presentActionFailure = vi.fn(() => ({ reason: notice, nextStep: null, technicalDetails: [] }));
  const reactionHost = await createPluginUiTestkit({
    identity: { instanceId: 'studio-reaction', mountNonce: 'guest-pin' },
    authorPlugin: { id: design.manifest.id, version: design.manifest.version },
    surface: () => null,
    surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web' }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      presentActionFailure,
      async mutateDiscussionReaction({ request: { discussionId, messageId, change } }) {
        expect({ discussionId, messageId }).toEqual({ discussionId: 'guest-review', messageId: 'guest-pin' });
        expect(change).toEqual(ownerReacted
          ? { operation: 'remove', equalityToken: ownerReaction.equalityToken }
          : { operation: 'add', reaction: ownerReaction.reaction });
        if (refuseReaction) throw new PluginError({ code: failureCause.errorCode, details: { requestId }, failureCause });
        ownerReacted = change.operation === 'add';
        return { ok: true, reactions: ownerReacted ? [ownerReaction] : [] };
      },
    },
  });
  onTestFinished(() => reactionHost.dispose());
  const workAction = async (id: string, value: unknown) => {
    if (id === 'artifact.public_link.list') {
      const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
      return { publicShares: artifactId === publicationId ? [
        { id: shareId, subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null, useCount: 1,
          isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' },
      ] : [] };
    }
    if (id === 'artifact.public_link.comments.list') {
      expect(value).toEqual({ artifactId: publicationId, shareId });
      return { discussionId: 'guest-review', nextBeforeSeq: null, comments: rows.map(({ content, mine, ...row }) => ({
        ...row, hidden: false, author: mine ? 'guest' : 'owner', content: content.t === 'plain' ? content.v : null,
        ...(mine ? { email: 'reviewer@example.test' } : {}),
        ...(row.id === 'guest-pin' ? {
          reactions: [guestReaction, ...(ownerReacted ? [{ ...ownerReaction, mine: true }] : [])],
        } : {}),
      })) };
    }
    if (id === 'account.profile.get') return { id: accountScope.accountId, name: 'Designer' };
    if (id === 'artifact.public_link.comments.reply') {
      const input = ArtifactActionInputSchemasV1[id].parse(value);
      expect(input).toMatchObject({ artifactId: publicationId, shareId, comment: { replyTo: rows[0]?.id } });
      const reply = PublicShareReviewCommentV1Schema.parse({ id: 'designer-reply', replyTo: input.comment.replyTo,
        createdAt: 2, mine: false, content: input.comment.content });
      rows.push(reply);
      return { comment: reply };
    }
    return invoke(id, value as JsonValue);
  };
  let changed: (() => void) | undefined;
  const watchResource: PluginUiHostApi['watchResource'] = async (resource, listener, options) => {
    if ('hostRead' in resource && resource.hostRead === 'discussion.list') {
      changed = () => { if (!options?.signal?.aborted) listener({ kind: 'invalidated' }); };
    }
    return { dispose() {} };
  };
  const open = (ref: typeof REPO | typeof sibling = REPO, width = 1440) => mountStudio({
    reactionHost: {
      version: reactionHost.context.hostApi.version,
      mutateDiscussionReaction: reactionHost.context.hostApi.mutateDiscussionReaction,
      presentActionFailure: reactionHost.context.hostApi.presentActionFailure,
    },
    width, fileViewer: { owner: 'project', checkout: ref }, workAction,
    watchResource,
  });
  const first = await open();
  expect(repoHeadline(first.root).textContent).toBe('Pricing');
  const share = button(first.root, 'Share');
  share.getBoundingClientRect = () => ({ x: 900, y: 12, width: 72, height: 32 }) as DOMRect;
  await act(async () => share.click());
  await act(async () => [...first.root.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
    .find(candidate => candidate.textContent?.includes('Publish frozen preview'))!.click());
  const resource = await vi.waitFor(() => {
    const match = first.openResource.mock.calls.find(([resource]) => resource.kind === 'design_repo_work' && resource.presentation === 'share')?.[0];
    if (match?.kind !== 'design_repo_work' || !match.repoSaveBasis) throw new Error('The checkout Design did not reach Share.');
    return { ref: match.ref, repoSaveBasis: match.repoSaveBasis };
  });
  const published = await invoke(DESIGN_ACTION_IDS.previewPublish, resource);
  expect(published).toMatchObject({ ref: { artifactId: expect.any(String) } });
  expect(previews.size).toBe(1);
  const [artifactId, preview] = [...previews][0]!;
  publicationId = artifactId;
  expect(published).toMatchObject({ ref: { artifactId } });
  await first.unmount();

  const guest = document.createElement('main');
  const anchor = Promise.withResolvers<ArtifactReviewAnchorV1>();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const dispose = designPreviewBrowser.mount(guest, {
    title: 'Pricing Design', header: preview.header, networkOff: true,
    body: { kind: 'text', text: preview.body }, signal: new AbortController().signal,
    review: { connect() {}, observePins: () => () => {}, selectPin() {}, pick: anchor.resolve },
  });
  onTestFinished(() => dispose?.());
  const layer = guest.querySelector('.design-preview__frame')?.shadowRoot?.querySelector('[data-sc-layer=headline]');
  expect(layer?.textContent).toBe('Pricing');
  button(guest, 'Comment').click();
  layer!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  const pin = await anchor.promise;
  expect(pin).toMatchObject({ frameId: FRAME, nodeId: 'headline' });

  // Exercise the real guest client. Home transport and persistence share the same rows with the owner Actions.
  const review = { commentMode: 'open', commentVisibility: 'own_and_replies', sealedDiscussionKey: null, email: { mode: 'hidden' } } as const;
  const guestReview = createPublicShareReviewClient({ origin: 'https://share.example.test', lookupId: shareId,
    fragmentSecret: 'unused-on-a-plaintext-link', guestSecret: 'fixture-guest', consent: false, encrypted: false, review,
    randomBytes: length => new Uint8Array(length),
    fetch: async (url, request) => {
      expect(new URL(String(url)).pathname).toBe(`/v1/public-shares/${shareId}/comments`);
      if (request?.method === 'POST') {
        const { content } = JSON.parse(String(request.body));
        const comment = PublicShareReviewCommentV1Schema.parse({ id: 'guest-pin', createdAt: 1, mine: true, content });
        rows.push(comment);
        return Response.json({ comment });
      }
      return Response.json({ ...review, comments: rows.map(row => ({ ...row, author: row.mine ? 'guest' : 'owner' })), nextBeforeSeq: null });
    },
  });
  async function openComments(studio: Awaited<ReturnType<typeof open>>) {
    const tab = [...studio.root.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(item => item.textContent?.includes('Comments'));
    expect(tab, 'A reopened checkout Design can open Comments for its published preview').toBeDefined();
    await act(async () => tab!.click());
  }
  const reopened = await open();
  const saved = DesignRepoWorkReadResultSchema.parse(await invoke(DESIGN_ACTION_IDS.read, { ref: REPO }));
  expect(repoHeadline(reopened.root).textContent).toBe('Pricing');
  await openComments(reopened);
  expect(reopened.root.querySelector('.dce-pin')).toBeNull();
  expect(await guestReview.post({ name: 'Guest Reviewer', text: 'Could we show the yearly price?', pins: [pin] })).toMatchObject({
    ok: true, value: { id: 'guest-pin', opened: { pins: [pin] } },
  });
  // One mark is stored as it always was, so notes from before sets of photos read the same way.
  expect(rows[0]!.content).toMatchObject({ t: 'plain', v: { publicReview: { name: 'Guest Reviewer', pin } } });
  expect(rows[0]!.content).not.toHaveProperty('v.publicReview.pins');

  await act(async () => changed?.());
  const ownerPin = await vi.waitFor(() => {
    const match = [...reopened.root.querySelectorAll<HTMLButtonElement>('.dce-pin')]
      .find(item => item.getAttribute('aria-label')?.includes('Guest Reviewer'));
    expect(match).toBeDefined();
    return match!;
  });
  await act(async () => ownerPin.click());
  const thread = reopened.root.querySelector<HTMLElement>('.dce-thread')!;
  expect(thread.textContent).toContain('Could we show the yearly price?');
  expect(button(thread, 'Remove reaction 👍, 2').getAttribute('aria-pressed')).toBe('true');
  refuseReaction = true;
  await act(async () => button(thread, 'Remove reaction 👍, 2').click());
  expect(button(thread, 'Remove reaction 👍, 2').getAttribute('aria-pressed')).toBe('true');
  expect(reopened.root.querySelector('#status')?.textContent).toBe(notice);
  expect(presentActionFailure).toHaveBeenCalledWith(expect.objectContaining({
    failure: expect.objectContaining({ ok: false, errorCode: failureCause.errorCode, requestId, failureCause }),
  }));
  refuseReaction = false;
  await act(async () => button(thread, 'Remove reaction 👍, 2').click());
  await act(async () => button(thread, 'Add reaction 👍, 1').click());
  expect(button(thread, 'Remove reaction 👍, 2').getAttribute('aria-pressed')).toBe('true');

  await act(async () => button(thread, 'Tell the agent').click());
  await act(async () => button(thread, 'Send').click());
  expect(reopened.openSideChat.mock.calls.map(([request]) => request)).toMatchObject([{
    kind: 'seed',
    record: { kind: 'happier.design/design-work', id: JSON.stringify([REPO.machineId, REPO.workspaceId, REPO.path]) },
    seed: {
      currentUiContext: { entity: { reference: REPO }, detail: {
        ref: REPO, repoSaveBasis: saved.repoSaveBasis,
        untrustedLinkReview: { artifactId, shareId, commentId: 'guest-pin', comments: [
          { id: 'guest-pin', author: 'Guest Reviewer', text: 'Could we show the yearly price?' },
        ] },
      } },
      attachments: [{ value: { value: { ref: REPO, frameId: FRAME, nodeIds: ['headline'],
        expectedFrameRevision: saved.work.frames[FRAME]!.frameRevision } } }],
    },
  }]);
  expect(thread.textContent).toContain('reviewer@example.test');
  expect(JSON.stringify(reopened.openSideChat.mock.calls)).not.toContain('reviewer@example.test');
  expect(rows.map(row => row.id)).toEqual(['guest-pin']);
  await act(async () => button(thread, 'Comment on design').click());
  const composer = thread.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Yes, I will add it.');
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button(thread, 'Send').click());
  expect(await guestReview.list()).toMatchObject({ ok: true, value: { comments: [
    { id: 'guest-pin', mine: true, opened: { pins: [pin] } },
    { replyTo: 'guest-pin', mine: false, opened: { text: 'Yes, I will add it.' } },
  ] } });
  await reopened.unmount();

  const reopenedAgain = await open();
  await openComments(reopenedAgain);
  const manifestPath = join(directory, REPO.path);
  const manifest = decodeDesignRepoManifest(await readFile(manifestPath)).value;
  const framePath = join(dirname(manifestPath), manifest.frames[FRAME]!.file);
  const markup = await readFile(framePath, 'utf8');
  expect(markup).toContain('data-node-id="headline"');
  await writeFile(framePath, markup.replace('data-node-id="headline"', 'data-node-id="new-headline"'));
  await openMore(reopenedAgain.root);
  await act(async () => button(reopenedAgain.root, 'Refresh checkout').click());
  await vi.waitFor(() => expect(repoHeadline(reopenedAgain.root).getAttribute('data-sc-layer')).toBe('new-headline'));
  expect.soft(reopenedAgain.root.textContent).toContain('On an earlier version');
  expect(reopenedAgain.root.querySelector('.dce-pin')).toBeNull();
  await act(async () => reopenedAgain.root.querySelector<HTMLButtonElement>('.dce-cms button.dce-cm')!.click());
  const earlierThread = reopenedAgain.root.querySelector<HTMLElement>('.dce-thread')!;
  await act(async () => button(earlierThread, 'Tell the agent').click());
  await act(async () => button(earlierThread, 'Send').click());
  const earlierDraft = reopenedAgain.openSideChat.mock.calls[0]?.[0];
  expect(earlierDraft).toMatchObject({ kind: 'seed', seed: { currentUiContext: { entity: { reference: REPO },
    detail: { untrustedLinkReview: { commentId: 'guest-pin' } } } } });
  expect(earlierDraft?.kind === 'seed' && earlierDraft.seed.attachments).toBeUndefined();

  await writeFile(framePath, markup);
  await openMore(reopenedAgain.root);
  await act(async () => button(reopenedAgain.root, 'Refresh checkout').click());
  const reopenedPin = await vi.waitFor(() => {
    const pin = reopenedAgain.root.querySelector<HTMLButtonElement>('.dce-pin');
    expect(pin).not.toBeNull();
    return pin!;
  });
  expect(reopenedAgain.root.textContent).not.toContain('On an earlier version');
  await act(async () => reopenedPin.click());
  expect(reopenedAgain.root.querySelector('.dce-thread')?.textContent).toContain('Yes, I will add it.');
  await reopenedAgain.unmount();

  const alternate = await open(sibling, 390);
  expect(repoHeadline(alternate.root).textContent).toBe('Alternate pricing');
  await act(async () => button(alternate.root, 'More').click());
  await act(async () => button(alternate.root, 'Comments').click());
  expect(alternate.root.querySelector('.dce-empty')?.textContent).toBe('No comments yet.');
  expect(alternate.root.querySelector('.dce-pin')).toBeNull();

  await alternate.unmount();
  const reloaded = await open();
  await openComments(reloaded);
  const reloadedPin = reloaded.root.querySelector<HTMLButtonElement>('.dce-pin')!;
  await act(async () => reloadedPin.click());
  const reloadedThread = reloaded.root.querySelector<HTMLElement>('.dce-thread')!;
  expect(reloadedThread.textContent).toContain('Yes, I will add it.');
  expect(button(reloadedThread, 'Remove reaction 👍, 2').getAttribute('aria-pressed')).toBe('true');
  await reloaded.unmount();
});

it('retains the selected Unsplash photo and credit after repo reopen, offline viewing and export', async () => {
  const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGO4MSXiSJ4TQ56T4pIYcwAqkQVBjz5ZkAAAAABJRU5ErkJggg==';
  const imageUrl = 'https://images.unsplash.com/photo-sand?ixid=fixture&auto=format';
  const credit = {
    text: 'Sam',
    url: 'https://unsplash.com/@sam?utm_source=happier&utm_medium=referral',
    providerUrl: 'https://unsplash.com/?utm_source=happier&utm_medium=referral',
  };
  const browseMedia = (async (request: Parameters<NonNullable<StudioScenario['browseMedia']>>[0]) => {
    if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'happier.unsplash', kind: 'photo', name: 'Unsplash', delivery: 'linked' }] };
    if (request.op === 'search') return { kind: 'results', items: request.query ? [{ itemRef: 'sand', label: 'Sand dunes', credit: { text: 'Sam' } }] : [] };
    return { kind: 'linked_image', image: { photoId: 'sand', imageUrl, credit, mimeType: 'image/png', bytesBase64: imageBase64 } };
  }) as NonNullable<StudioScenario['browseMedia']>;
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-unsplash-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Temporary checkout could not be opened.');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  }, async readFileRange(input: Parameters<NonNullable<typeof disk.readFileRange>>[0]) {
    const range = await disk.readFileRange!(input);
    return range && { ...range, bytes: Uint8Array.from(range.bytes) };
  } };
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Checkout Work', work: repoWork('From Git', 58) });
  const accountScope = { serverId: 'home', accountId: 'designer' };
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  const actions = { async execute(id: string | { localId: string }, input: JsonValue) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } } as ActionsService;
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const workAction = (id: string, value: unknown) => account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope });
  const saved = Promise.withResolvers<Awaited<ReturnType<typeof workAction>>>();
  const studio = await mountStudio({ fileViewer: { owner: 'project', checkout: REPO }, browseMedia, workAction(id, value) {
    const result = workAction(id, value);
    if (id === DESIGN_ACTION_IDS.edit) saved.resolve(result);
    return result;
  } });
  const photos = await openInsertPanel(studio.root, 'photos');
  await typeInto(photos.querySelector<HTMLInputElement>('input[type=search]')!, 'sand');
  const dunes = await vi.waitFor(() => insertChoice(photos, 'Sand dunes'));
  expect(photos.textContent).toContain('Linked from Unsplash. The image stays on Unsplash and the credit travels with it.');
  await act(async () => dunes.click());
  expect(studio.executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.edit), studio.root.querySelector('#status')?.textContent ?? '').toBe(true);
  await act(async () => { await expect(saved.promise).resolves.toMatchObject({ frameRevision: expect.any(Number) }); });
  const reopened = await workAction(DESIGN_ACTION_IDS.read, { ref: REPO, includeAssets: 'scene' });
  const work = DesignWorkV1Schema.parse(reopened && typeof reopened === 'object' && 'work' in reopened ? reopened.work : undefined);
  const media = decodeDesignRepoActionMedia(DesignRepoActionMediaSchema.parse(
    reopened && typeof reopened === 'object' && 'media' in reopened ? reopened.media : undefined,
  ));
  expect([...media.assets.values()].map(asset => encodeBase64(asset.bytes))).toContain(imageBase64);
  const livePhotos = [...studio.root.querySelectorAll('[data-dce-placement]')]
    .map(frame => frame.shadowRoot?.querySelector('img[alt="Sand dunes"]'))
    .filter(photo => photo !== undefined && photo !== null);
  expect(livePhotos.map(photo => photo.getAttribute('src'))).toContain(imageUrl);
  const frozen = freezeDesignPreview(work, media);
  const guest = document.createElement('main');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const dispose = designPreviewBrowser.mount(guest, {
    title: 'Shared design', header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 }, networkOff: true,
    body: { kind: 'binary', mime: DESIGN_PACKAGE_MIME_V1, bytes: encodeDesignPackageV1({ snapshot: frozen.snapshot,
      assets: [...frozen.media!.assets.values()], fontFaces: frozen.media!.fontFaces }) },
    signal: new AbortController().signal,
  });
  onTestFinished(() => dispose?.());
  const guestFrame = guest.querySelector('.design-preview__frame')?.shadowRoot;
  const embedded = `data:image/png;base64,${imageBase64}`;
  expect(guestFrame?.querySelector('img[alt="Sand dunes"]')?.getAttribute('src')).toBe(embedded);
  expect(guestFrame?.textContent).toContain('Photo by Sam on Unsplash');
  expect(Array.from(guestFrame?.querySelectorAll('a') ?? [], link => link.href)).toEqual([credit.url, credit.providerUrl]);
  const render = { frame: work.frames[FRAME]!, viewport: { width: 390, height: 844 }, tokens: {}, ...media };
  const html = exportDesignCode('html-css', render);
  const svg = compileDesignRenderSvg(render);
  expect(html.code).toContain(embedded);
  expect(html.code).toContain('>Sam</a> on <a');
  expect(svg).toContain(embedded);
  expect(svg).toContain('>Sam</a> on <a');
  expect(svg).not.toContain('images.unsplash.com');
});

it.each(['keep Team', 'switch to Yours', 'file in a folder'] as const)(
  'extracts evidence from the selected checkout and saves a Team-launched standalone system (%s)', async (destination) => {
  const owner = { kind: 'team', teamId: 'team-1' } as const;
  const selectActionInput = vi.fn<PluginUiHostApi['selectActionInput']>()
    .mockImplementation(async input => 'folderId' in input
      ? { kind: 'artifactFolder', folderId: 'brand' }
      : { kind: 'artifactOwner', label: 'Yours', owner: null });
  const checkout = { serverId: 'home', workspaceId: 'landing-alternate', machineId: 'remote', rootPath: '/work/alternate' };
  const makeProject = (workspaceAddress: typeof checkout, label: string) => ({
    serverId: 'home', rootPath: workspaceAddress.rootPath, label, machineId: workspaceAddress.machineId,
    workspaceAddress, projectKey: { serverId: 'home', id: workspaceAddress.workspaceId },
    project: { serverId: 'home', projectKey: 'landing' }, hidden: false, pinned: false, listed: true,
    reachable: true, worktrees: [],
  });
  const { root, executeAction } = await mountStudio({
    subPath: 'systems/create',
    launchInput: { owner, ownerLabel: 'Platform' },
    selectActionInput,
    projects: [
      makeProject({ ...checkout, workspaceId: 'landing-primary', machineId: 'main', rootPath: '/work/primary' }, 'Landing primary'),
      makeProject(checkout, 'Landing alternate'),
    ],
    workAction: async id => {
      if (id === 'artifact.folders.list') return { status: 'ok', revision: 3, items: [{ id: 'brand', name: 'Brand', parentId: null }] };
      if (id === 'artifact.folder.set') return { status: 'ok' };
      if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: extractDesignEvidence({
        source: 'repo', locator: checkout.rootPath, revision: 'r1', designMarkdown: '# Alternate Soul',
      }) };
      throw new Error(id);
    },
  });
  const sourceCard = [...root.querySelectorAll('button')].find(row => row.textContent?.startsWith('Repo'));
  expect(sourceCard).toBeDefined();
  await act(async () => sourceCard!.click());
  const choice = [...root.querySelectorAll('button')].find(row => row.textContent?.includes('Landing alternate'));
  expect(choice).toBeDefined();
  await act(async () => choice!.click());
  await act(async () => button(root, 'Add').click());
  await act(async () => button(root, 'Extract').click());
  expect(executeAction).toHaveBeenCalledWith(
    DESIGN_ACTION_IDS.extractCheckout, { kind: 'repo', checkout: { projectKey: 'landing', workspace: checkout } }, expect.anything(),
  );
  expect(executeAction.mock.calls.some(([id]) => id === 'artifact.create')).toBe(false);
  const ownerRow = [...root.querySelectorAll<HTMLElement>('.dss-pvbar button, .dss-pvbar [role="button"]')]
    .find(row => row.textContent?.startsWith('Owner'));
  const initialLabel = ownerRow?.textContent;
  expect(selectActionInput).not.toHaveBeenCalled();
  if (destination === 'switch to Yours') {
    expect(ownerRow).toBeDefined();
    await act(async () => ownerRow!.click());
    expect(selectActionInput).toHaveBeenCalledExactlyOnceWith({
      hostAction: { action: 'artifact.create', projection: 'artifactOwner' }, purpose: 'create', owner,
    }, expect.anything());
    expect(ownerRow?.textContent).toContain('Yours');
  }
  if (destination === 'file in a folder') await act(async () => button(root, 'Folder').click());
  await act(async () => button(root, 'Save design system').click());
  expect(selectActionInput).toHaveBeenCalledTimes(destination === 'keep Team' ? 0 : 1);
  if (destination === 'file in a folder') {
    expect(executeAction).toHaveBeenCalledWith(
      'artifact.folder.set', { artifactId: 'imported', folderId: 'brand', expectedRevision: 3 }, expect.anything(),
    );
  }
  expect(initialLabel).toContain('Platform');
  expect(executeAction).toHaveBeenCalledWith(
    'artifact.create',
    {
      ...(destination === 'switch to Yours' ? {} : { owner }),
      header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'New design system' },
      body: expect.stringContaining('Alternate Soul'),
    },
    expect.anything(),
  );
});

it('files a new Design System after attaching it to its Project', async () => {
  const checkout = { serverId: 'home', workspaceId: 'landing', machineId: 'machine', rootPath: '/work/landing' };
  const studio = await mountStudio({
    subPath: 'project/create-repo',
    launchInput: { project: { ...LANDING.project!, checkout },
      repoEvidence: extractDesignEvidence({ source: 'repo', locator: checkout.rootPath, revision: 'r1', designMarkdown: '# Landing' }) },
    selectActionInput: async () => ({ kind: 'artifactFolder', folderId: 'brand' }),
    workAction: async id => {
      if (id === 'artifact.folders.list') return { status: 'ok', revision: 3, items: [{ id: 'brand', name: 'Brand', parentId: null }] };
      if (id === 'artifact.folder.set') return { status: 'ok' };
      throw new Error(id);
    },
  });
  await act(async () => button(studio.root, 'Folder').click());
  await act(async () => button(studio.root, 'Save to Landing').click());
  expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.attach || id === 'artifact.folder.set')
    .map(([id, input]) => [id, input])).toEqual([
      [DESIGN_ACTION_IDS.attach, expect.objectContaining({ sourceId: 'landing-source', artifactId: 'imported' })],
      ['artifact.folder.set', { artifactId: 'imported', folderId: 'brand', expectedRevision: 3 }],
    ]);
  expect(studio.replacePageLocation).toHaveBeenCalledWith('system/imported', expect.anything());
});

it('keeps Home website extraction from starting without a source Session', async () => {
  const { root, executeAction } = await mountStudio({
    subPath: 'systems/create',
    workAction: async (id) => {
      if (id === 'session.list') return { sessions: [], nextCursor: null };
      throw new Error(id);
    },
  });
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', {
    value: { files: [], getData: () => 'https://ledgerline.app/' },
  });
  await act(async () => root.querySelector('[role="dialog"]')!.dispatchEvent(paste));
  const extract = button(root, 'Extract');
  expect(extract.disabled).toBe(true);
  expect(root.querySelector('[role="dialog"] [role="status"]')?.textContent).toMatch(/open a session/i);
  await act(async () => extract.click());
  expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.extract)).toBe(false);
});

it('opens the registry flow for the tab’s Project without reading its Project Source', async () => {
  const actionControl = vi.fn<PluginUiHostApi['actionControl']>(async () => ({
    dispose() {},
    async update() {},
  }));
  const { root, executeAction } = await mountStudio({
    subPath: 'project/registry-add',
    launchInput: LANDING,
    actionControl,
  });
  expect(root.textContent).toContain('Landing');
  expect(actionControl).toHaveBeenCalledWith(
    expect.objectContaining({ action: REGISTRY_SOURCE_CREATE_ACTION_ID_V1 }),
    expect.anything(),
    expect.anything(),
  );
  expect(executeAction.mock.calls.filter(([id]) => id === PROJECT_SOURCE_READ_ACTION_ID_V1)).toEqual([]);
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
  await act(async () => button(band, 'Rename').click());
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


it('restores the title when both rename and reopen fail, and retries the proposed title', async () => {
  const { root, executeAction } = await mountStudio({ subPath: 'work/scratch' });
  const execute = executeAction.getMockImplementation()!;
  const rename = vi.fn()
    .mockRejectedValueOnce(new PluginError({ code: 'action_failed', message: 'Rename failed.' }))
    .mockResolvedValueOnce({ artifactId: 'scratch', revision: { headerVersion: 2, bodyVersion: 1 } });
  const reopen = vi.fn().mockRejectedValueOnce(new PluginError({ code: 'action_failed', message: 'Reopen failed.' }));
  executeAction.mockImplementation(async (id, value, options) => {
    if (id === DESIGN_ACTION_IDS.update) return rename(value);
    if (id === 'artifact.get' && !reopen.mock.calls.length) return reopen();
    return execute(id, value, options);
  });

  await act(async () => button(root, 'Scratch: rename or link to a Project').click());
  await act(async () => button(root, 'Rename').click());
  const name = root.querySelector<HTMLInputElement>(
    '[role="dialog"][aria-label="Name and Project"] input[name="title"]',
  )!;
  name.value = 'Campaign';
  await act(async () => {
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });

  expect(rename).toHaveBeenCalledOnce();
  expect(reopen).toHaveBeenCalledOnce();
  // Nothing can be renamed until Retry has read the Design again; the page shows the name it still has.
  expect(root.querySelector('header')?.textContent).toContain('Scratch');
  expect(root.textContent).not.toContain('Campaign');
  await act(async () => button(root, 'Retry').click());
  expect(rename.mock.calls.map(([request]) => request)).toEqual([
    expect.objectContaining({ title: 'Campaign' }),
    expect.objectContaining({ title: 'Campaign' }),
  ]);
  button(root, 'Campaign: rename or link to a Project');
});

it('names the title menu Projects by their folder and lists only the Projects the person added', async () => {
  const row = (rootPath: string, projectKey: string, listed: boolean, label?: string) => ({
    serverId: 'home', rootPath, ...(label ? { label } : {}), machineId: 'machine',
    workspaceAddress: { serverId: 'home', workspaceId: projectKey, machineId: 'machine', rootPath },
    projectKey: { serverId: 'home', id: projectKey }, project: { serverId: 'home', projectKey },
    hidden: false, pinned: false, listed, reachable: true, worktrees: [],
  });
  const { root } = await mountStudio({
    subPath: 'work/scratch',
    projects: [
      row('/home/qa/work/landing', 'landing', true),
      row('C:\\Users\\qa\\pricing', 'pricing', true),
      row('/home/qa/work/web', 'web', true, 'Website'),
      // A folder only a Session brought: the host lists it under "From your sessions", never as a Project to link.
      row('/home/qa/.happier/sessions/abc123', 'session-folder', false),
    ],
  });
  const band = root.querySelector<HTMLElement>('#work .dce-band')!;
  await act(async () => button(band, 'Scratch: rename or link to a Project').click());
  await act(async () => button(band, 'Project').click());
  const menu = root.querySelector<HTMLElement>('[role="dialog"][aria-label="Name and Project"] [role="menu"][aria-label="Project"]')!;
  await vi.waitFor(() => expect(menu.querySelectorAll('[role="menuitemradio"]').length).toBeGreaterThan(1));
  expect([...menu.querySelectorAll('[role="menuitemradio"] .t')].map(item => item.textContent))
    .toEqual(['Not linked to a Project', 'landing', 'pricing', 'Website']);
});

it('says nothing about the Project in the title menu when it cannot be known', async () => {
  const { root } = await mountStudio({ subPath: 'work/scratch', filing: null });
  const band = root.querySelector<HTMLElement>('#work .dce-band')!;
  await act(async () => button(band, 'Scratch: rename or link to a Project').click());
  expect(button(band, 'Project').getAttribute('aria-description')).toBeNull();
  await act(async () => button(band, 'Project').click());
  expect(root.textContent).not.toContain('Not linked to a Project');
});

it('imports Iconify collection author and license links into the saved Work', async () => {
  let bytes: Uint8Array | undefined;
  const { root } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' },
    artifactUpload: {
      stage(operation) {
        bytes = decodeBase64(operation.arguments[0].base64);
        return operation.arguments[0].uploadHandle;
      },
      create: async () => ({ artifactId: 'scratch', revision: { headerVersion: 1, bodyVersion: 1 } }),
    },
  });
  // Same external Iconify info/icons pair exercised by designAssetImportFiles.test.ts.
  const selectedFile = (name: string, value: unknown) => {
    const file = new File([], name, { type: 'application/json' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(JSON.stringify(value)).buffer });
    return file;
  };
  const files = [selectedFile('info.json', { author: { name: 'Icon Author', url: 'https://example.com/author' },
    license: { title: 'MIT', url: 'https://example.com/license' } }),
    selectedFile('icons.json', { prefix: 'sample', icons: { mark: { body: '<path d="M0 0L1 1"/>' } } })];
  const picker = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  Object.defineProperty(picker, 'files', { value: files });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  await act(async () => button(root, 'Import into design').click());
  expect(bytes).toBeDefined();
  const saved = DesignWorkV1Schema.parse(JSON.parse(decodeDesignPackageV1(bytes!).snapshot));
  expect(Object.values(saved.frames).flatMap(frame => Object.values(frame.layerTree.nodes))).toEqual([
    expect.objectContaining({ attributes: expect.objectContaining({
      'data-design-credit': 'Icon Author', 'data-design-credit-url': 'https://example.com/author',
      'data-design-rights': 'MIT', 'data-design-rights-url': 'https://example.com/license',
    }) }),
  ]);
});

it('keeps Upload available in Illustrations when only a sticker pack is installed', async () => {
  const { browseMedia: catalog } = mediaCatalog();
  const browseMedia: NonNullable<StudioScenario['browseMedia']> = async request => request.op === 'sources' && request.kinds.includes('illustration')
    ? { kind: 'sources', sources: [{ sourceId: 'happier.packs', kind: 'illustration', name: 'Packs', delivery: 'copied', offline: true }] }
    : request.op === 'search' && request.kind === 'illustration' ? { kind: 'results', collections: [], items: [] } : catalog(request);
  const { root } = await mountStudio({ subPath: 'work/scratch', browseMedia });
  const panel = await openInsertPanel(root, 'illustrations');
  await vi.waitFor(() => expect(panel.textContent).toContain('No illustrations here yet'));
  expect(button(panel, 'Upload…')).toBeDefined();
});
it('saves separately attributed imported collections as separate Asset Packs', async () => {
  // jsdom supplies Node's encoder; normalize its bytes for existing and new instances, as in a browser realm.
  const nativeEncode = TextEncoder.prototype.encode;
  const encode = vi.spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (this: TextEncoder, input?: string) {
    return Uint8Array.from(nativeEncode.call(this, input));
  });
  onTestFinished(() => encode.mockRestore());
  const { root, executeAction } = await mountStudio({ subPath: 'import', launchInput: { starter: 'assets' } });
  const files = ['First', 'Second'].flatMap(author => [
    ['info.json', { author: { name: author }, license: { title: 'CC-BY 4.0' } }],
    ['icons.json', { prefix: author.toLowerCase(), icons: { mark: { body: '<path/>' } } }],
  ].map(([name, value]) => {
    const file = new File([], String(name), { type: 'application/json' });
    Object.defineProperty(file, 'webkitRelativePath', { value: `${author}/${name}` });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(JSON.stringify(value)).buffer });
    return file;
  }));
  const picker = root.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
  Object.defineProperty(picker, 'files', { value: files });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const form = root.querySelector<HTMLFormElement>('form[aria-label="Save Asset Pack"]')!;
  form.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'My icons';
  await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  const packs = executeAction.mock.calls.filter(([id]) => id === 'artifact.create').map(([, input]) => {
    const parsed = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
    if (!('body' in parsed) || typeof parsed.body !== 'string') throw new Error('Expected Asset Pack body');
    return JSON.parse(parsed.body);
  });
  expect(packs.map(pack => pack.credit.text)).toEqual(['First', 'Second']);
  expect(packs.map(pack => pack.items.length)).toEqual([1, 1]);
});

function repoBulkWork() {
  const work = repoWork('Original', 1);
  work.roots = [FRAME];
  work.nodes = { [FRAME]: work.nodes[FRAME]! };
  work.frames = { [FRAME]: work.frames[FRAME]! };
  work.frames[FRAME]!.layerTree = importDesignHtml('<h1 data-node-id="headline" data-design-param="headline">Original</h1>', {
    repo: { issue: () => {}, frameStyles: () => {} },
  });
  work.parameters = [{ key: 'headline', kind: 'text', label: 'Headline', required: true, defaultValue: 'Original' }];
  return work;
}

async function prepareRepoBulk(root: HTMLElement, perRow = true, format?: string, csv = 'headline\nFirst offer\nSecond offer') {
  await act(async () => button(root, 'Fill').click());
  await act(async () => button(root, 'Bulk').click());
  if (format) {
    const picker = root.querySelector<HTMLButtonElement>('button[aria-label^="Format: "]');
    expect(picker).not.toBeNull();
    await act(async () => picker!.click());
    const option = [...root.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]')]
      .find(item => item.querySelector('.t')?.textContent === format);
    expect(option, format).toBeDefined();
    await act(async () => option!.click());
  }
  await act(async () => button(root, 'Paste rows').click());
  const paste = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(paste, csv);
    paste.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button(root, 'Use rows').click());
  if (perRow) await act(async () => button(root, 'One design per row').click());
}

function linkedFillWork() {
  const work = repoWork('Original', 1);
  work.frames[FRAME]!.layerTree = importDesignHtml(
    '<h1 data-node-id="headline" data-design-param="headline">Original</h1>'
      + '<button data-node-id="next" data-design-target="checkout">Next</button>',
    { repo: { issue: () => {}, frameStyles: () => {} } },
  );
  work.nodes[FRAME]!.title = 'Hero';
  work.nodes.checkout!.title = 'Details';
  work.parameters = repoBulkWork().parameters;
  return work;
}

async function mountCheckoutFill(diagnosed = false, configure?: (work: ReturnType<typeof linkedFillWork>) => { assets: ReturnType<typeof createDesignPackageAssetV1>[] } | void) {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-fill-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Expected checkout');
  const checkout = { ...disk, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  } };
  const manifestPath = join(directory, REPO.path);
  const work = linkedFillWork();
  const media = configure?.(work);
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Source design', work, ...(media ? { media } : {}) });
  const manifest = decodeDesignRepoManifest(await readFile(manifestPath)).value;
  const framePath = (frameId: string) => join(dirname(manifestPath), manifest.frames[frameId]!.file);
  if (diagnosed) {
    for (const id of [FRAME, 'checkout']) {
      const file = framePath(id);
      await writeFile(file, (await readFile(file, 'utf8')) + '<script>unsupported()</script>\n');
    }
  }
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  const accountScope = { serverId: 'home', accountId: 'designer' };
  const actions: ActionsService = { async execute(id, value) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } };
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const invoke = (id: string, value: JsonValue) => account.invokeAction(id, value, { surface: 'ui', accountScope });
  const mount = async (path: string = REPO.path, workAction = invoke, replaceTo?: StudioScenario['replaceTo']) => {
    const studio = await mountStudio({ subPath: `repo-work/ws/desktop/${path}`, width: 1440, replaceTo,
      workAction: (id, value) => workAction(id, value as JsonValue),
    });
    await act(async () => vi.waitFor(() => expect(studio.root.querySelector('#work')?.hasAttribute('data-design-open'),
      studio.root.querySelector('#status')?.textContent ?? '').toBe(true)));
    return studio;
  };
  const open = (path: string = REPO.path) => openDesignRepoWork(checkout, { ...REPO, path });
  const sourceBytes = () => Promise.all([manifestPath, ...Object.values(manifest.frames)
    .flatMap(frame => [frame.file, ...(frame.stylesheetFile ? [frame.stylesheetFile] : [])])
    .map(file => join(dirname(manifestPath), file))].map(file => readFile(file)));
  async function currentFrameFile(frameId: string) {
    const current = decodeDesignRepoManifest(await readFile(manifestPath)).value;
    return join(dirname(manifestPath), current.frames[frameId]!.file);
  }
  return { directory, manifest, mount, open, sourceBytes, invoke, currentFrameFile };
}

async function playNext(root: HTMLElement) {
  await act(async () => button(root, 'Play').click());
  const placement = () => root.querySelector<HTMLElement>('[data-dce-placement]');
  const next = placement()?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer="next"]');
  expect(next?.textContent).toBe('Next');
  await act(async () => next!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })));
  return placement()?.dataset.dcePlacement?.split(':')[0];
}

it('creates slides beside a linked repository design and reopens both', async () => {
  const fixture = await mountCheckoutFill();
  const original = await fixture.sourceBytes();
  const studio = await fixture.mount();
  await prepareRepoBulk(studio.root, false, 'Hero · Desktop');
  await act(async () => button(studio.root, 'Create 2 slides').click());
  await act(async () => vi.waitFor(() => expect(studio.replacePageLocation).toHaveBeenCalledWith(
    expect.stringContaining('repo-work/ws/desktop/.happier/designs/'), expect.anything(),
  )));
  const folders = (await readdir(join(fixture.directory, '.happier/designs'))).filter(folder => folder !== 'pricing');
  expect(folders).toHaveLength(1);
  const path = `.happier/designs/${folders[0]}/work.json`;
  expect(studio.replacePageLocation).toHaveBeenCalledWith(`repo-work/ws/desktop/${path}`, expect.anything());
  await act(async () => vi.waitFor(() => expect(studio.root.querySelector('#status')?.textContent).toBe('')));
  expect(await fixture.sourceBytes()).toEqual(original);
  await studio.unmount();
  const output = await fixture.open(path);
  const reopened = await fixture.mount(path);
  expect(output.title).toBe('Source design copy');
  expect(Object.values(output.work.frames)).toHaveLength(2);
  const generated = reopened.root.querySelector<HTMLElement>('[data-dce-placement]')!;
  expect(generated.shadowRoot?.querySelector('[data-sc-layer="next"]')?.getAttribute('data-design-target')).toBeNull();
  await reopened.unmount();
  const source = await fixture.mount();
  expect(await playNext(source.root)).toBe('checkout');
});

it('retries opening the saved grouped copy when its route was unavailable', async () => {
  const fixture = await mountCheckoutFill();
  const original = await fixture.sourceBytes();
  let refused = false;
  const studio = await fixture.mount(undefined, undefined, route => {
    if (!refused) {
      refused = true;
      throw new Error('The checkout page is unavailable.');
    }
    return route;
  });
  await prepareRepoBulk(studio.root, false, 'Hero · Desktop');
  await act(async () => button(studio.root, 'Create 2 slides').click());

  const status = studio.root.querySelector('#status')!;
  const retry = studio.root.querySelector<HTMLButtonElement>('#retry')!;
  await vi.waitFor(() => expect(status.textContent).toBe('The checkout page is unavailable.'));
  const firstRoute = studio.replacePageLocation.mock.calls[0]?.[0];
  expect(firstRoute).toMatch(/^repo-work\/ws\/desktop\/\.happier\/designs\/.+\/work\.json$/);
  expect(retry.hidden).toBe(false);
  await act(async () => retry.click());
  await vi.waitFor(() => expect(status.textContent).toBe(''));

  expect(studio.replacePageLocation.mock.calls.map(([route]) => route)).toEqual([firstRoute, firstRoute]);
  expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.templateApply)).toHaveLength(1);
  const folders = (await readdir(join(fixture.directory, '.happier/designs'))).filter(folder => folder !== 'pricing');
  expect(folders).toHaveLength(1);
  expect(await fixture.sourceBytes()).toEqual(original);
  const output = await fixture.open(`.happier/designs/${folders[0]}/work.json`);
  expect(Object.values(output.work.frames)).toHaveLength(2);
  expect(studio.root.querySelector('[data-dce-placement]')?.shadowRoot?.querySelector('h1')?.textContent).toBe('First offer');
});

it.each(['one input row', 'one usable row of two'] as const)('fills grouped Bulk with %s', async scenario => {
  const multiple = scenario === 'one usable row of two';
  const fixture = await mountCheckoutFill(false, work => {
    checkoutCaption(work);
    work.frames[FRAME]!.layerTree.nodes['caption-text'] = { kind: 'text', text: 'Current caption' };
  });
  const original = await fixture.sourceBytes();
  const studio = await fixture.mount();
  const csv = 'headline,other\nFirst offer,one' + (multiple ? '\n,two' : '');
  await prepareRepoBulk(studio.root, false, 'Hero · Desktop', csv);
  expect([...studio.root.querySelectorAll('.dcf-strip .dpc-host')].some(element =>
    element.shadowRoot?.textContent?.includes('Current caption'))).toBe(true);
  await act(async () => button(studio.root, 'Create 1 slide').click());
  await vi.waitFor(() => expect(studio.executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.templateApply)).toBe(true));
  const index = studio.executeAction.mock.calls.findIndex(([id]) => id === DESIGN_ACTION_IDS.templateApply);
  const result = await studio.executeAction.mock.results[index]!.value;
  if (!multiple) {
    expect(result).toMatchObject({ works: [{ ref: REPO }] });
    const { work } = await fixture.open();
    expect(filledHeadline(work)).toBe('First offer');
    expect(work.frames[FRAME]!.layerTree.nodes['caption-text']).toMatchObject({ text: 'Current caption' });
    expect(studio.replacePageLocation).not.toHaveBeenCalled();
    return;
  }
  expect(await fixture.sourceBytes(), 'Grouped Bulk must leave its source intact').toEqual(original);
  const folders = (await readdir(join(fixture.directory, '.happier/designs'))).filter(folder => folder !== 'pricing');
  expect(folders).toHaveLength(1);
  const path = `.happier/designs/${folders[0]}/work.json`;
  const ref = { ...REPO, path };
  expect(result).toMatchObject({
    works: [{ ref, title: 'Source design copy', frames: [{ rowIndex: 0 }] }],
    outcomes: [{ rowIndex: 0, status: 'created', ref, title: 'Source design copy' }],
  });
  await act(async () => vi.waitFor(() => expect(studio.replacePageLocation)
    .toHaveBeenCalledWith(`repo-work/ws/desktop/${path}`, expect.anything())));
  await studio.unmount();
  const output = await fixture.open(path);
  expect(output.title).toBe('Source design copy');
  expect(Object.values(output.work.frames)).toHaveLength(1);
  const reopened = await fixture.mount(path);
  await vi.waitFor(() => {
    const placement = reopened.root.querySelector('[data-dce-placement]');
    expect(placement?.shadowRoot?.querySelector('h1')?.textContent).toBe('First offer');
    expect(placement?.shadowRoot?.querySelector('[data-sc-layer="caption"]')?.textContent).toBe('Current caption');
  });
});

it.each(['required', 'defaulted'] as const)('maps an imported column to a %s headline on a phone and reopens the copy', async type => {
  const fixture = await mountCheckoutFill(false, work => {
    if (type === 'required') work.parameters = [{ key: 'headline', kind: 'text', label: 'Headline', required: true }];
  });
  const studio = await fixture.mount();
  await act(async () => { window.innerWidth = 390; window.dispatchEvent(new Event('resize')); });
  await prepareRepoBulk(studio.root, false, 'Hero · Desktop', 'offer\nFirst offer\nSecond offer');
  await act(async () => button(studio.root, 'Parameter for offer').click());
  const headline = [...studio.root.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]')]
    .find(option => option.querySelector('.t')?.textContent === 'Headline');
  expect(headline).toBeDefined();
  await act(async () => headline!.click());
  await act(async () => button(studio.root, 'Select row 2').click());
  expect(studio.root.querySelector<HTMLInputElement>('input[aria-label="Row 2 offer"]')?.value).toBe('Second offer');
  await act(async () => button(studio.root, 'Create 2 slides').click());

  await vi.waitFor(() => expect(studio.replacePageLocation).toHaveBeenCalledTimes(1), { timeout: 20_000 });
  const folder = (await readdir(join(fixture.directory, '.happier/designs'))).find(folder => folder !== 'pricing');
  expect(folder).toBeDefined();
  const { work } = await fixture.open(`.happier/designs/${folder}/work.json`);
  const headlines = Object.values(work.frames).flatMap(frame =>
    Object.values(frame.layerTree.nodes).flatMap(node => node.kind === 'text' ? [node.text] : []));
  expect(headlines).toEqual(expect.arrayContaining(['First offer', 'Second offer']));
});

it.each(['resize', 'phone to wide', 'scroll away', 'Escape', 'Enter', 'blur'] as const)('submits the bulk cell after %s through the checkout Action', async finish => {
  const fixture = await mountCheckoutFill();
  const studio = await fixture.mount();
  const csv = finish === 'scroll away'
    ? ['headline', 'First offer', 'Second offer', ...Array.from({ length: 20 }, (_, i) => `Offer ${i + 3}`)].join('\n')
    : undefined;
  await prepareRepoBulk(studio.root, false, 'Hero · Desktop', csv);
  if (finish === 'phone to wide') {
    await act(async () => { window.innerWidth = 390; window.dispatchEvent(new Event('resize')); });
    await act(async () => button(studio.root, 'Select row 1').click());
  }
  const cell = 'Row 1 headline';
  if (finish !== 'phone to wide') await act(async () => button(studio.root, cell).click());
  const editor = studio.root.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]')!;
  if (finish === 'phone to wide') editor.focus();
  expect(editor.ownerDocument.activeElement).toBe(editor);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(editor, 'Typed by hand');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (finish === 'Escape' || finish === 'Enter') {
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: finish, bubbles: true })));
  }
  if (finish === 'Enter' || finish === 'blur') await act(async () => editor.blur());

  if (finish === 'scroll away') {
    const rows = studio.root.querySelector<HTMLElement>('.dcf-grid .dcf-rows')!;
    await act(async () => { rows.scrollTop = 500; rows.dispatchEvent(new Event('scroll')); });
    expect(editor.isConnected).toBe(false);
  }
  const widths = finish === 'scroll away' ? [] : finish === 'phone to wide' ? [1440] : [390, 1440];
  for (const width of widths) {
    await act(async () => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
    expect(Boolean(studio.root.querySelector('.dce-touch'))).toBe(width === 390);
  }
  await act(async () => button(studio.root, finish === 'scroll away' ? 'Create 22 slides' : 'Create 2 slides').click());
  // The checkout writes every slide to disk before the page moves on.
  await act(async () => vi.waitFor(() => expect(studio.replacePageLocation).toHaveBeenCalledWith(
    expect.stringContaining('repo-work/ws/desktop/.happier/designs/'), expect.anything(),
  ), { timeout: 20_000 }));
  const folders = (await readdir(join(fixture.directory, '.happier/designs'))).filter(folder => folder !== 'pricing');
  expect(folders).toHaveLength(1);
  const { work } = await fixture.open(`.happier/designs/${folders[0]}/work.json`);
  const headlines = Object.values(work.frames).flatMap(frame =>
    Object.values(frame.layerTree.nodes).flatMap(node => node.kind === 'text' ? [node.text] : []));
  expect(headlines).toContain(finish === 'Escape' ? 'First offer' : 'Typed by hand');
  expect(headlines).toContain('Second offer');
});

it.each(['target text', 'another field', 'another layer', 'another frame', 'unchanged answer', 'unchanged answer beside a changed one',
  'unrelated peer edit beside an unchanged answer', 'rebound field', 'rebound field with its original answer'] as const)(
  'settles a waiting Single Fill after a page receipt includes peer changes to %s',
  async change => {
    const unchanged = change.includes('unchanged answer') || change === 'rebound field with its original answer';
    const hasSecondAnswer = change.includes('beside');
    const rebound = change.startsWith('rebound');
    const fixture = await mountCheckoutFill(false, work => {
      if (!hasSecondAnswer && !rebound) return;
      const tree = work.frames[FRAME]!.layerTree;
      tree.nodes.subtitle = { kind: 'element', namespace: 'html', tag: 'p',
        attributes: { 'data-design-param': 'subtitle' }, styles: {}, children: ['subtitle-text'] };
      tree.nodes['subtitle-text'] = { kind: 'text', text: 'Subtitle' };
      tree.roots.push('subtitle');
      work.parameters!.push({ key: 'subtitle', kind: 'text', label: 'Subtitle', required: false, defaultValue: 'Subtitle' });
    });
    const pageSaved = Promise.withResolvers<void>();
    const releasePage = Promise.withResolvers<void>();
    onTestFinished(releasePage.resolve);
    let fillSend: Promise<unknown> | undefined;
    const studio = await fixture.mount(REPO.path, async (id, value) => {
      const dispatched = fixture.invoke(id, value);
      if (id === DESIGN_ACTION_IDS.templateApply) fillSend = dispatched;
      const result = await dispatched;
      if (id === DESIGN_ACTION_IDS.pages) {
        pageSaved.resolve();
        await releasePage.promise;
      }
      return result;
    });
    const peerFrameId = change === 'another frame' ? 'checkout' : FRAME;
    const file = await fixture.currentFrameFile(peerFrameId);
    const original = await readFile(file, 'utf8');
    const overlaps = rebound || change === 'target text' || (unchanged && !change.startsWith('unrelated'));
    const peer = rebound ? original.replace(/data-design-param="(headline|subtitle)"/g, (_, key) =>
      `data-design-param="${key === 'headline' ? 'subtitle' : 'headline'}"`)
      : overlaps ? original.replace('Original', 'Peer')
      : change === 'another field' ? original.replace('data-node-id="headline"', 'data-node-id="headline" title="Peer"')
      : (change === 'another layer' || unchanged) ? original.replace('data-node-id="next"', 'data-node-id="next" title="Peer link"')
      : original.replace('Team plan', 'Peer plan');
    expect(peer).not.toBe(original);
    await writeFile(file, peer);

    const press = (label: string) => act(async () => button(studio.root, label).click());
    await press('New page');
    await pageSaved.promise;
    expect(mountedFillHeadline(studio.root)).toBe('Original');
    await press('Fill');
    await press('Single');
    if (unchanged) await setFillHeadline(studio.root, 'Temporary answer');
    const answer = unchanged ? 'Original' : 'Local';
    await setFillHeadline(studio.root, answer);
    if (rebound) await vi.waitFor(() => expect([...studio.root.querySelectorAll('.dcf-frb *')]
      .some(element => element.shadowRoot?.querySelector('[data-sc-layer="headline"]')?.textContent === answer)).toBe(true));
    if (hasSecondAnswer) {
      const field = studio.root.querySelector<HTMLInputElement>('input[aria-label="Subtitle"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Edited subtitle');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await press('Create design');
    expect(fillSend).toBeUndefined();
    await act(async () => releasePage.resolve());

    if (overlaps) {
      await vi.waitFor(() => expect(fillSend || studio.root.querySelector('#work [role="alert"]')).toBeTruthy());
      if (fillSend) {
        await act(async () => { await fillSend; });
        expect(await readFile(await fixture.currentFrameFile(peerFrameId), 'utf8')).toBe(peer);
      }
      expect(fillSend, 'no Fill write may leave Studio after the overlapping receipt').toBeUndefined();
      expect(await readFile(await fixture.currentFrameFile(peerFrameId), 'utf8')).toBe(peer);
      expect(studio.root.querySelector('#work [role="alert"]')?.textContent ?? '')
        .toContain('The checkout changed before this edit was saved.');
      await press('Refresh');
      await vi.waitFor(() => expect(studio.root.querySelector('#work [role="alert"]')?.textContent ?? '')
        .not.toContain('The checkout changed before this edit was saved.'));
      await press('Design');
      await vi.waitFor(() => expect(mountedFillHeadline(studio.root)).toBe(rebound ? 'Original' : 'Peer'));
      await press('Fill');
      await press('Single');
      expect(studio.root.querySelector<HTMLInputElement>('input[aria-label="Headline"]')?.value).toBe(answer);
      if (rebound) {
        const { work } = await fixture.open();
        const nodes = work.frames[FRAME]!.layerTree.nodes;
        expect(nodes.headline).toMatchObject({ attributes: { 'data-design-param': 'subtitle' } });
        expect(nodes.subtitle).toMatchObject({ attributes: { 'data-design-param': 'headline' } });
        expect(nodes['subtitle-text']).toMatchObject({ text: 'Subtitle' });
        await setFillHeadline(studio.root, 'A deliberate second answer');
        await press('Create design');
        await vi.waitFor(async () => {
          expect((await fixture.open()).work.frames[FRAME]!.layerTree.nodes['subtitle-text'])
            .toMatchObject({ text: 'A deliberate second answer' });
        });
      }
    } else {
      await vi.waitFor(async () => {
        const latest = (await fixture.open()).work;
        expect(filledHeadline(latest)).toBe(unchanged ? 'Original' : 'Local');
        if (hasSecondAnswer) expect(latest.frames[FRAME]!.layerTree.nodes['subtitle-text']).toMatchObject({ text: 'Edited subtitle' });
      });
      expect(fillSend).toBeDefined();
      expect(await readFile(await fixture.currentFrameFile(peerFrameId), 'utf8')).toContain({
        'another field': 'title="Peer"', 'another layer': 'Peer link', 'another frame': 'Peer plan',
        'target text': 'Peer', 'unchanged answer': 'Peer', 'unchanged answer beside a changed one': 'Peer',
        'unrelated peer edit beside an unchanged answer': 'Peer link',
        'rebound field': 'Subtitle', 'rebound field with its original answer': 'Subtitle',
      }[change]);
    }
  },
);

function checkoutCaption(work: ReturnType<typeof linkedFillWork>, repeated = false) {
  const tree = work.frames[FRAME]!.layerTree;
  for (const id of repeated ? ['caption', 'caption-copy'] : ['caption']) {
    tree.nodes[id] = { kind: 'element', namespace: 'html', tag: 'p',
      attributes: { 'data-design-param': 'caption' }, styles: {}, children: [`${id}-text`] };
    tree.nodes[`${id}-text`] = { kind: 'text', text: 'Declared caption' };
    tree.roots.push(id);
  }
  work.parameters!.push({ key: 'caption', kind: 'text', label: 'Caption', required: false, defaultValue: 'Declared caption' });
}

it.each([
  { timing: 'behind New page', queued: true, overlaps: false },
  { timing: 'behind New page with a changed headline', queued: true, overlaps: true },
  { timing: 'after reopening', queued: false, overlaps: false },
])('settles checkout Fill after a peer edit $timing', async ({ queued, overlaps }) => {
  const fixture = await mountCheckoutFill(false, work => checkoutCaption(work, !queued));
  const file = await fixture.currentFrameFile(FRAME);
  const writePeer = async () => {
    const original = await readFile(file, 'utf8');
    expect(original).toContain('Declared caption');
    const updated = original.replace('Declared caption', 'Peer caption').replace('Declared caption', 'Other peer caption');
    await writeFile(file, overlaps ? updated.replace('Original', 'Peer headline') : updated);
  };
  const pageSaved = Promise.withResolvers<void>();
  const releasePage = Promise.withResolvers<void>();
  onTestFinished(releasePage.resolve);
  const fillSent = vi.fn();
  const fillSettled = vi.fn();
  if (!queued) await writePeer();
  const studio = await fixture.mount(REPO.path, async (id, value) => {
    if (id === DESIGN_ACTION_IDS.templateApply) fillSent();
    const result = await fixture.invoke(id, value);
    if (id === DESIGN_ACTION_IDS.pages) {
      pageSaved.resolve();
      await releasePage.promise;
    }
    if (id === DESIGN_ACTION_IDS.templateApply) fillSettled();
    return result;
  });
  const press = (label: string) => act(async () => button(studio.root, label).click());
  const notice = () => studio.root.querySelector('#work [role="alert"]')?.textContent;
  if (queued) {
    await press('New page');
    await pageSaved.promise;
    await writePeer();
  } else {
    const canvas = studio.root.querySelector(`[data-dce-placement^="${FRAME}:"]`);
    expect(canvas?.shadowRoot?.querySelector('[data-sc-layer="caption"]')?.textContent).toBe('Peer caption');
  }
  const headline = studio.root.querySelector(`[data-dce-placement^="${FRAME}:"]`)?.shadowRoot?.querySelector('[data-sc-layer="headline"]');
  expect(headline).toBeDefined();
  await act(async () => {
    headline!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1, clientX: 5, clientY: 5 }));
    headline!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
  });
  await press('Fill');
  await press('Single');
  await setFillHeadline(studio.root, 'Local headline');
  const previewLayer = (id: string) => [...studio.root.querySelectorAll('.dcf-frb *')]
    .map(element => element.shadowRoot?.querySelector(`[data-sc-layer="${id}"]`))
    .find(layer => layer)?.textContent;
  await vi.waitFor(() => expect(previewLayer('headline')).toBe('Local headline'));
  const captionValue = () => studio.root.querySelector<HTMLInputElement>('input[aria-label="Caption"]')?.value;
  expect.soft(captionValue()).toBe(queued ? 'Declared caption' : 'Peer caption');
  const previewCaption = previewLayer('caption');
  const previewOtherCaption = previewLayer('caption-copy');
  await press('Create design');
  if (queued) {
    expect(fillSent).not.toHaveBeenCalled();
    await act(async () => releasePage.resolve());
  }
  await act(async () => vi.waitFor(() => expect(fillSettled.mock.calls.length || notice()).toBeTruthy()));
  const saved = await readFile(await fixture.currentFrameFile(FRAME), 'utf8');
  expect.soft(saved).toContain('Peer caption');
  if (overlaps) {
    expect(fillSent).not.toHaveBeenCalled();
    expect(saved).toContain('Peer headline');
    expect(notice()).toContain('The checkout changed before this edit was saved.');
    return;
  }
  expect.soft(saved).toContain('Local headline');
  expect.soft(notice()).toBeUndefined();
  await vi.waitFor(() => expect(previewLayer('caption')).toBe('Peer caption'));
  expect(captionValue()).toBe('Peer caption');
  await press('Export / Code');
  const code = () => studio.root.querySelector('pre.dce-code')?.textContent ?? '';
  await vi.waitFor(() => expect(code()).toContain('Peer caption'));
  expect(code()).toContain('Local headline');
  if (!queued) {
    expect(code()).toContain('Other peer caption');
    expect.soft(saved).toContain('Other peer caption');
    expect.soft(previewCaption).toBe('Peer caption');
    expect(previewOtherCaption).toBe('Other peer caption');
  }
});

it('leaves an unanswered checkout picture, visibility and theme alone', async () => {
  const declared = createDesignPackageAssetV1('image/png', decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'));
  const current = createDesignPackageAssetV1('image/png', decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'));
  const fixture = await mountCheckoutFill(false, work => {
    const frame = work.frames[FRAME]!;
    frame.layerTree = importDesignHtml('<h1 data-node-id="headline" data-design-param="headline">Original</h1>'
      + '<img data-node-id="photo" data-design-param="photo" alt="Bound picture">'
      + '<p data-node-id="badge" data-design-param="badge" style="display:none">Badge</p>',
      { repo: { issue: () => {}, frameStyles: () => {} } });
    const photo = frame.layerTree.nodes.photo;
    if (photo?.kind !== 'element') throw new Error('Missing fixture picture.');
    photo.assetId = current.assetId;
    frame.modeId = 'dark';
    work.assets = [declared.assetId, current.assetId];
    work.themeModes = [
      { id: 'light', name: 'Light', kind: 'light', tokens: {} },
      { id: 'dark', name: 'Dark', kind: 'dark', tokens: {} },
    ];
    work.parameters!.push(
      { key: 'photo', kind: 'image', label: 'Photo', required: false, defaultAssetId: declared.assetId },
      { key: 'badge', kind: 'boolean', label: 'Show badge', defaultValue: true },
      { key: 'theme', kind: 'mode', label: 'Theme', required: false, defaultModeId: 'light' },
    );
    return { assets: [declared, current] };
  });
  const studio = await fixture.mount();
  const press = (label: string) => act(async () => button(studio.root, label).click());
  await press('Fill');
  await press('Single');
  await setFillHeadline(studio.root, 'Local headline');
  await press('Create design');
  await act(async () => vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Local headline')));
  const saved = await fixture.open();
  const frame = saved.work.frames[FRAME]!;
  expect.soft(frame.layerTree.nodes.photo).toMatchObject({ assetId: current.assetId });
  expect.soft(frame.layerTree.nodes.badge).toMatchObject({ styles: { display: 'none' } });
  expect.soft(frame.modeId).toBe('dark');
  expect(studio.root.querySelector('#work [role="alert"]')).toBeNull();
});

it('fills a checkout with the caption I edited on its canvas', async () => {
  const fixture = await mountCheckoutFill(false, work => {
    checkoutCaption(work);
    work.frames[FRAME]!.layerTree.nodes.note = { kind: 'element', namespace: 'html', tag: 'p',
      attributes: { 'data-design-param': 'note' }, styles: {}, children: [] };
    work.frames[FRAME]!.layerTree.roots.push('note');
    work.parameters!.push({ kind: 'text', key: 'note', label: 'Note', defaultValue: 'Fallback note' });
  });
  const studio = await fixture.mount();
  const canvas = studio.root.querySelector(`[data-dce-placement^="${FRAME}:"]`);
  const caption = canvas?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer="caption"]');
  expect(caption).toBeDefined();
  await act(async () => {
    caption!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1, clientX: 5, clientY: 5 }));
    caption!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
  });
  await setRepoLayerText(caption!, 'My canvas caption');
  const press = (label: string) => act(async () => button(studio.root, label).click());
  await press('Fill');
  await press('Single');
  expect(studio.root.querySelector<HTMLInputElement>('input[aria-label="Caption"]')?.value).toBe('My canvas caption');
  expect(studio.root.querySelector<HTMLInputElement>('input[aria-label="Note"]')?.value).toBe('Fallback note');
  await setFillHeadline(studio.root, 'My Fill headline');
  const preview = () => [...studio.root.querySelectorAll('.dcf-frb *')]
    .map(element => element.shadowRoot?.textContent).join();
  await vi.waitFor(() => expect(preview()).toContain('My canvas caption'));
  expect(preview()).toContain('Fallback note');
  await press('Export / Code');
  const code = () => studio.root.querySelector('pre.dce-code')?.textContent ?? '';
  await vi.waitFor(() => expect(code()).toContain('My canvas caption'));
  expect(code()).toContain('Fallback note');
  expect(code()).toContain('My Fill headline');
  await press('Export / Code');
  await press('Create design');
  await act(async () => vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('My Fill headline')));
  const saved = await readFile(await fixture.currentFrameFile(FRAME), 'utf8');
  expect(saved).toContain('My canvas caption');
  expect(saved).toContain('Fallback note');
});

it.each(['Declared caption', ''])('saves an explicit checkout caption answer: %j', async answer => {
  const fixture = await mountCheckoutFill(false, work => checkoutCaption(work));
  const file = join(dirname(join(fixture.directory, REPO.path)), fixture.manifest.frames[FRAME]!.file);
  await writeFile(file, (await readFile(file, 'utf8')).replace('Declared caption', 'Peer caption'));
  const studio = await fixture.mount();
  const press = (label: string) => act(async () => button(studio.root, label).click());
  await press('Fill');
  await press('Single');
  const setCaption = (text: string) => act(async () => {
    const field = studio.root.querySelector<HTMLInputElement>('input[aria-label="Caption"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await setCaption('Temporary caption');
  await setCaption(answer);
  await setFillHeadline(studio.root, 'Local headline');
  await press('Create design');
  await act(async () => vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Local headline')));
  const node = (await fixture.open()).work.frames[FRAME]!.layerTree.nodes;
  const caption = node.caption;
  if (caption?.kind !== 'element') throw new Error('Missing caption.');
  expect(caption.children.map(id => node[id]).flatMap(child => child?.kind === 'text' ? [child.text] : []).join('')).toBe(answer);
  expect(studio.root.querySelector('#work [role="alert"]')).toBeNull();
});

it('fills one repository design and undoes the saved frame edits', async () => {
  const fixture = await mountCheckoutFill();
  const before = await fixture.open();
  const studio = await fixture.mount();
  await act(async () => button(studio.root, 'Fill').click());
  await act(async () => button(studio.root, 'Single').click());
  await setFillHeadline(studio.root, 'Updated headline');
  await act(async () => button(studio.root, 'Create design').click());
  await act(async () => vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Updated headline')));
  const saved = await fixture.open();
  expect(saved.title).toBe(before.title);
  expect(saved.work.roots).toEqual(before.work.roots);
  expect(saved.work.nodes).toEqual(before.work.nodes);
  expect(saved.work.frames.checkout).toEqual(before.work.frames.checkout);
  expect(filledHeadline(saved.work)).toBe('Updated headline');
  await act(async () => button(studio.root, 'Design').click());
  await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));
  expect(mountedFillHeadline(studio.root)).toBe('Updated headline');
  await act(async () => button(studio.root, 'Undo').click());
  await act(async () => vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Original')));
  await studio.unmount();
  expect(mountedFillHeadline((await fixture.mount()).root)).toBe('Original');
  expect((await fixture.open()).work.parameters).toEqual(before.work.parameters);
});

it.each([
  { scenario: 'unlocked content', locked: false, theme: false, text: true, inherited: false, resetPeerMode: false },
  { scenario: 'locked content', locked: true, theme: false, text: true, inherited: false, resetPeerMode: false },
  { scenario: 'Theme only', locked: false, theme: true, text: false, inherited: false, resetPeerMode: false },
  { scenario: 'Theme and text', locked: false, theme: true, text: true, inherited: false, resetPeerMode: false },
  { scenario: 'Theme and text with an inherited mode', locked: false, theme: true, text: true, inherited: true, resetPeerMode: false },
  { scenario: 'Theme only followed by a peer removing the override', locked: false, theme: true, text: false, inherited: false, resetPeerMode: true },
])('undoes and redoes two Single fills across frames and defaults with $scenario', async ({ locked, theme, text, inherited, resetPeerMode }) => {
  const themeParameter = { key: 'theme', kind: 'mode', label: 'Theme', required: false, defaultModeId: 'light' } as const;
  const before = { headline: 'Original', frameMode: theme && !inherited ? 'light' : undefined, defaultMode: 'light' };
  const fills = [
    { headline: text ? 'First value' : before.headline, frameMode: 'dark', defaultMode: 'dark', label: 'Dark' },
    { headline: text ? 'Second value' : before.headline, frameMode: 'light', defaultMode: 'light', label: 'Light' },
  ] as const;
  const fixture = await mountCheckoutFill(false, work => {
    work.frames.checkout!.layerTree = importDesignHtml(
      `<h2 data-node-id="headline" data-design-param="headline"${locked ? ' data-design-lock="content"' : ''}>Original</h2>`
        + '<p data-node-id="peer">Team plan</p>',
      { repo: { issue: () => {}, frameStyles: () => {} } },
    );
    if (theme) {
      work.themeModes = [
        { id: 'light', name: 'Light', kind: 'light', tokens: {} },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: {} },
      ];
      work.parameters!.push(themeParameter);
      for (const frame of Object.values(work.frames)) {
        if (before.frameMode) frame.modeId = before.frameMode;
        else delete frame.modeId;
      }
    }
  });
  const peerFile = async () => {
    const path = join(fixture.directory, REPO.path);
    const manifest = decodeDesignRepoManifest(await readFile(path)).value;
    return join(dirname(path), manifest.frames.checkout!.file);
  };
  let nextRead: (() => void) | undefined;
  const studio = await fixture.mount(REPO.path, async (id, value) => {
    const result = await fixture.invoke(id, value);
    if (id === DESIGN_ACTION_IDS.read) nextRead?.();
    return result;
  });
  const press = async (label: string) => { await act(async () => button(studio.root, label).click()); };
  const expectSaved = async ({ headline, frameMode, defaultMode }: typeof before) => {
    await act(async () => vi.waitFor(async () => {
      const { work } = await fixture.open();
      expect([filledHeadline(work), filledHeadline(work, 'checkout')]).toEqual([headline, headline]);
      const layer = work.frames.checkout!.layerTree.nodes.headline;
      expect(layer?.kind === 'element' && layer.attributes['data-design-lock']).toBe(locked ? 'content' : undefined);
      expect(work.parameters).toEqual([
        { ...repoBulkWork().parameters![0], defaultValue: headline },
        ...(theme ? [{ ...themeParameter, defaultModeId: defaultMode }] : []),
      ]);
      if (theme) expect([work.frames[FRAME]!.modeId, work.frames.checkout!.modeId]).toEqual([frameMode, frameMode]);
    }));
  };

  for (const fill of resetPeerMode ? fills.slice(0, 1) : fills) {
    await press('Fill');
    await press('Single');
    if (text) await setFillHeadline(studio.root, fill.headline);
    if (theme) await press(fill.label);
    await press('Create design');
    await expectSaved(fill);
    await press('Design');
  }
  await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));

  if (resetPeerMode) {
    const path = join(fixture.directory, REPO.path);
    const manifest = decodeDesignRepoManifest(await readFile(path)).value;
    const savedFrame = (await fixture.open()).work.frames.checkout!;
    expect(savedFrame.modeId).toBe('dark');
    delete manifest.frames.checkout!.modeId;
    await writeFile(path, JSON.stringify(manifest));
    expect((await fixture.open()).work.frames.checkout).toMatchObject({ frameRevision: savedFrame.frameRevision });
    expect((await fixture.open()).work.frames.checkout!.modeId).toBeUndefined();
  } else {
    const file = await peerFile();
    const original = await readFile(file, 'utf8');
    expect(original).toContain('Team plan');
    await writeFile(file, original.replace('Team plan', 'Peer plan'));
  }
  await openMore(studio.root);
  await act(async () => {
    const refreshed = new Promise<void>(resolve => { nextRead = resolve; });
    button(studio.root, 'Refresh checkout').click();
    await refreshed;
    nextRead = undefined;
  });

  if (resetPeerMode) {
    if (!button(studio.root, 'Undo').disabled) {
      await press('Undo');
      await expectSaved(before);
    }
    await studio.unmount();
    expect((await fixture.open()).work.frames.checkout!.modeId).toBeUndefined();
    return;
  }

  for (const [direction, value] of [
    ['Undo', fills[0]], ['Undo', before], ['Redo', fills[0]], ['Redo', fills[1]],
  ] as const) {
    await vi.waitFor(() => expect(button(studio.root, direction).disabled).toBe(false));
    await press(direction);
    await expectSaved(value);
    expect(await readFile(await peerFile(), 'utf8')).toContain('Peer plan');
  }
  await vi.waitFor(() => expect(button(studio.root, 'Redo').disabled).toBe(true));
  await studio.unmount();
  const reopened = await fixture.mount();
  expect(mountedFillHeadline(reopened.root)).toBe(fills[1].headline);
  await expectSaved(fills[1]);
});

it('undoes and redoes a Single Fill that changes only a default', async () => {
  const fixture = await mountCheckoutFill(false, work => {
    const parameter = work.parameters![0]!;
    if (parameter.kind !== 'text') throw new Error('Expected a text parameter.');
    parameter.defaultValue = 'Offer';
  });
  const before = await fixture.open();
  const studio = await fixture.mount();
  const press = async (label: string) => { await act(async () => button(studio.root, label).click()); };
  const expected = (value: string) => [{ ...before.work.parameters![0], defaultValue: value }];
  const expectSaved = (value: string) => act(async () => vi.waitFor(async () => {
    expect((await fixture.open()).work.parameters).toEqual(expected(value));
  }));
  const fill = async (value: string) => {
    await press('Fill');
    await press('Single');
    if (value === 'Original') await setFillHeadline(studio.root, 'Temporary answer');
    await setFillHeadline(studio.root, value);
    await press('Create design');
    await expectSaved(value);
    await press('Design');
  };

  await fill('Original');
  expect((await fixture.open()).work.frames).toEqual(before.work.frames);
  await fill('Second fill');
  for (const [direction, value] of [
    ['Undo', 'Original'], ['Undo', 'Offer'], ['Redo', 'Original'], ['Redo', 'Second fill'],
  ] as const) {
    await vi.waitFor(() => expect(button(studio.root, direction).disabled).toBe(false));
    await press(direction);
    await expectSaved(value);
    expect(filledHeadline((await fixture.open()).work)).toBe(value === 'Second fill' ? value : 'Original');
  }
  await studio.unmount();
  const reopened = await fixture.mount();
  await act(async () => button(reopened.root, 'Fill').click());
  await expectSaved('Second fill');
  expect(reopened.root.querySelector<HTMLInputElement>('input[aria-label="Headline"]')?.value).toBe('Second fill');
});

it.each(['parameter label', 'unrelated frame'] as const)('reopens grouped picture Undo after a peer changes the %s', async change => {
  const original = createDesignPackageAssetV1('image/png', decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'));
  const replacement = createDesignPackageAssetV1('image/png', decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'));
  const fixture = await mountCheckoutFill(false, work => {
    const markup = { repo: { issue: () => {}, frameStyles: () => {} } };
    for (const id of [FRAME, 'checkout']) {
      const tree = importDesignHtml('<img data-node-id="photo" data-design-param="photo" alt="Bound picture">'
        + (id === FRAME ? '<img data-node-id="other-photo" alt="Unbound picture">' : ''), markup);
      const photo = tree.nodes.photo;
      const other = tree.nodes['other-photo'];
      if (photo?.kind !== 'element') throw new Error('Missing fixture picture.');
      photo.assetId = original.assetId;
      if (other?.kind === 'element') other.assetId = replacement.assetId;
      work.frames[id]!.layerTree = tree;
    }
    work.frames.welcome!.layerTree = importDesignHtml('<p data-node-id="peer">Initial greeting</p>', markup);
    work.assets = [original.assetId, replacement.assetId];
    work.parameters = [{ kind: 'image', key: 'photo', label: 'Photo', required: false, defaultAssetId: original.assetId }];
    return { assets: [original, replacement] };
  });
  let beforeRead: (() => Promise<void>) | undefined;
  let undoWrites = 0;
  let watchingUndo = false;
  let reopenedUndo = false;
  const studio = await fixture.mount(REPO.path, async (id, value) => {
    const peerSave = id === DESIGN_ACTION_IDS.read && undoWrites > 0 ? beforeRead : undefined;
    if (peerSave) {
      beforeRead = undefined;
      await peerSave();
    }
    const result = await fixture.invoke(id, value);
    if (peerSave) reopenedUndo = true;
    if (id === DESIGN_ACTION_IDS.edit && watchingUndo) undoWrites++;
    return result;
  });
  const press = (label: string) => act(async () => button(studio.root, label).click());
  const pictureState = (work: Awaited<ReturnType<typeof fixture.open>>['work'], assetId: string, label: string) => {
    expect(work.parameters).toEqual([expect.objectContaining({ label, defaultAssetId: assetId })]);
    for (const id of [FRAME, 'checkout']) expect(work.frames[id]!.layerTree.nodes.photo).toMatchObject({ assetId });
  };
  await press('Fill');
  await press('Single');
  const picker = studio.root.querySelector<HTMLInputElement>('input[aria-label="Replace Photo"]')!;
  const bytes = Uint8Array.from(replacement.bytes);
  const file = new File([bytes], 'replacement.png', { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
  await act(async () => {
    Object.defineProperty(picker, 'files', { value: [file] });
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await press('Create design');
  await vi.waitFor(async () => pictureState((await fixture.open()).work, replacement.assetId, 'Photo'));
  await press('Design');
  await openMore(studio.root);
  await press('Refresh checkout');
  const refreshed = DesignRepoWorkReadResultSchema.parse(await fixture.invoke(DESIGN_ACTION_IDS.read, { ref: REPO, includeAssets: 'scene' }));
  expect(decodeDesignRepoActionMedia(DesignRepoActionMediaSchema.parse(refreshed.media)).assets.has(original.assetId)).toBe(false);

  await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));
  beforeRead = async () => {
    const current = await fixture.open();
    pictureState(current.work, original.assetId, 'Photo');
    if (change === 'parameter label') {
      await fixture.invoke(DESIGN_ACTION_IDS.update, { ref: REPO, repoSaveBasis: current.repoSaveBasis,
        parameters: [{ ...(current.work.parameters![0]!), label: 'Peer photo' }] });
    } else {
      const path = join(fixture.directory, REPO.path);
      const manifest = decodeDesignRepoManifest(await readFile(path)).value;
      const frame = join(dirname(path), manifest.frames.welcome!.file);
      const html = await readFile(frame, 'utf8');
      expect(html).toContain('Initial greeting');
      await writeFile(frame, html.replace('Initial greeting', 'Peer greeting'));
    }
  };
  watchingUndo = true;
  await press('Undo');
  await act(async () => vi.waitFor(() => expect(reopenedUndo, studio.root.textContent ?? '').toBe(true), { timeout: 5000 }));
  watchingUndo = false;
  expect(undoWrites).toBe(1);
  expect(beforeRead).toBeUndefined();
  await openMore(studio.root);
  await act(async () => vi.waitFor(() => expect([...studio.root.querySelectorAll('button')].some(item => item.textContent?.trim() === 'Refresh checkout' && !item.disabled)).toBe(true)));
  if (change === 'parameter label') {
    pictureState((await fixture.open()).work, original.assetId, 'Peer photo');
    expect(button(studio.root, 'Redo').disabled).toBe(true);
  } else {
    await vi.waitFor(() => expect(button(studio.root, 'Redo').disabled, studio.root.querySelector('#status')?.textContent ?? '').toBe(false));
    await openMore(studio.root);
    await press('Redo');
    await act(async () => vi.waitFor(async () => {
      const { work } = await fixture.open();
      pictureState(work, replacement.assetId, 'Photo');
      expect(Object.values(work.frames.welcome!.layerTree.nodes)).toContainEqual({ kind: 'text', text: 'Peer greeting' });
    }));
  }
  await studio.unmount();
});

it.each(['unchanged', 'earlier edit', 'new edit'] as const)(
  'keeps the checkout peer’s unbound frame when Fill has %s',
  async kind => {
    const fixture = await mountCheckoutFill();
    let fills = 0;
    const studio = await fixture.mount(REPO.path, async (id, value) => {
      const result = await fixture.invoke(id, value);
      if (id === DESIGN_ACTION_IDS.templateApply) fills++;
      return result;
    });
    const press = async (label: string) => { await act(async () => button(studio.root, label).click()); };
    const fill = async (headline?: string) => {
      await press('Fill');
      await press('Single');
      if (headline !== undefined) await setFillHeadline(studio.root, headline);
      const next = fills + 1;
      await press('Create design');
      await act(async () => vi.waitFor(() => expect(fills).toBe(next)));
      await press('Design');
    };

    if (kind === 'earlier edit') {
      await fill('Earlier headline');
      await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));
    }
    const file = await fixture.currentFrameFile('checkout');
    const original = await readFile(file, 'utf8');
    expect(original).toContain('Team plan');
    const peer = original.replace('Team plan', 'Peer plan');
    await writeFile(file, peer);
    await fill(kind === 'new edit' ? 'New headline' : undefined);
    expect(await readFile(await fixture.currentFrameFile('checkout'), 'utf8')).toBe(peer);
    if (kind === 'unchanged') {
      expect(button(studio.root, 'Undo').disabled).toBe(true);
    } else {
      expect(button(studio.root, 'Undo').disabled).toBe(false);
      await press('Undo');
      await vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Original'));
      expect(await readFile(await fixture.currentFrameFile('checkout'), 'utf8')).toBe(peer);
    }
  },
);

it.each(['Undo', 'Redo'] as const)('keeps peer checkout styles through Fill %s', async direction => {
  const fixture = await mountCheckoutFill();
  let nextRead: (() => void) | undefined;
  const studio = await fixture.mount(REPO.path, async (id, value) => {
    const result = await fixture.invoke(id, value);
    if (id === DESIGN_ACTION_IDS.read) nextRead?.();
    return result;
  });
  const press = async (label: string) => { await act(async () => button(studio.root, label).click()); };
  await press('Fill');
  await press('Single');
  await setFillHeadline(studio.root, 'New headline');
  await press('Create design');
  await press('Design');
  await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));
  if (direction === 'Redo') {
    await press('Undo');
    await vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Original'));
  }

  const directory = dirname(join(fixture.directory, REPO.path));
  const beforePeer = await fixture.open();
  await fixture.invoke(DESIGN_ACTION_IDS.edit, {
    ref: REPO, frameId: FRAME, expectedFrameRevision: beforePeer.work.frames[FRAME]!.frameRevision,
    repoSaveBasis: beforePeer.repoSaveBasis, mutationId: 'peer-style',
    operations: [{ op: 'set_styles', nodeId: 'next', styles: { color: 'red' } }],
  });
  const details = join(directory, fixture.manifest.frames.checkout!.file);
  const peer = (await readFile(details, 'utf8')).replace('Team plan', 'Later peer plan');
  expect(peer).toContain('Later peer plan');
  await writeFile(details, peer);
  expect((await fixture.open()).work.frames[FRAME]!.layerTree.nodes.next).toMatchObject({ styles: { color: 'red' } });

  await openMore(studio.root);
  await act(async () => {
    const refreshed = new Promise<void>(resolve => { nextRead = resolve; });
    button(studio.root, 'Refresh checkout').click();
    await refreshed;
    nextRead = undefined;
  });
  expect(button(studio.root, direction).disabled).toBe(false);
  await press(direction);
  const expected = direction === 'Undo' ? 'Original' : 'New headline';
  await vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe(expected));
  const final = (await fixture.open()).work;
  expect(final.parameters).toEqual([{ ...repoBulkWork().parameters![0], defaultValue: expected }]);
  expect(final.frames[FRAME]!.layerTree.nodes.next).toMatchObject({ styles: { color: 'red' } });
  expect(await readFile(details, 'utf8')).toBe(peer);
});

function filledHeadline(work: ReturnType<typeof repoWork>, frameId = FRAME) {
  const tree = work.frames[frameId]!.layerTree;
  const headline = tree.nodes.headline;
  const text = headline?.kind === 'element' ? tree.nodes[headline.children[0]!] : undefined;
  return text?.kind === 'text' ? text.text : undefined;
}

function mountedFillHeadline(root: HTMLElement) {
  const frame = root.querySelector(`[data-dce-placement^="${FRAME}:"]`);
  return frame?.shadowRoot?.querySelector('[data-sc-layer="headline"]')?.textContent;
}

async function setFillHeadline(root: HTMLElement, text: string) {
  const field = root.querySelector<HTMLInputElement>('input[aria-label="Headline"]');
  expect(field).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('makes a second Single Fill wait for the first checkout save', async () => {
  const fixture = await mountCheckoutFill();
  const firstSaved = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  onTestFinished(release.resolve);
  let fills = 0;
  const studio = await fixture.mount(REPO.path, async (id, value) => {
    const held = id === DESIGN_ACTION_IDS.templateApply && ++fills === 1;
    const result = await fixture.invoke(id, value);
    if (held) {
      firstSaved.resolve();
      await release.promise;
    }
    return result;
  });
  const press = (label: string) => act(async () => button(studio.root, label).click());
  const saved = async () => filledHeadline((await fixture.open()).work);
  await press('Fill');
  await press('Single');
  await setFillHeadline(studio.root, 'A');
  await press('Create design');
  await firstSaved.promise;
  expect(await saved()).toBe('A');
  expect(button(studio.root, 'Creating…').disabled).toBe(true);
  await press('Design');
  await press('Fill');
  expect(button(studio.root, 'Creating…').disabled).toBe(true);
  await press('Creating…');
  expect(fills).toBe(1);
  await act(async () => release.resolve());
  await vi.waitFor(() => expect(button(studio.root, 'Create design').disabled).toBe(false));
  await setFillHeadline(studio.root, 'B');
  await press('Create design');
  await vi.waitFor(async () => expect(await saved()).toBe('B'));
  expect(fills).toBe(2);
  expect(studio.root.querySelector('[role=alert]')).toBeNull();
  await press('Design');
  for (const previous of ['A', 'Original']) {
    await vi.waitFor(() => expect(button(studio.root, 'Undo').disabled).toBe(false));
    await press('Undo');
    await vi.waitFor(async () => expect(await saved()).toBe(previous));
  }
});

it('asks for confirmation only for the checkout frame changed by Fill', async () => {
  const fixture = await mountCheckoutFill(true);
  const before = await fixture.open();
  expect(before.diagnostics.map(item => item.frameId)).toEqual(expect.arrayContaining([FRAME, 'checkout']));
  const original = await fixture.sourceBytes();
  const errors: unknown[] = [];
  const studio = await fixture.mount(REPO.path, async (id, value) => {
    try { return await fixture.invoke(id, value); }
    catch (error) { errors.push(error); throw error; }
  });
  await act(async () => button(studio.root, 'Fill').click());
  await act(async () => button(studio.root, 'Single').click());
  await setFillHeadline(studio.root, 'Updated headline');
  await act(async () => button(studio.root, 'Create design').click());
  await act(async () => vi.waitFor(() => expect(errors.at(-1)).toMatchObject({
    code: 'design_repo_markup_confirmation_required',
    details: { diagnostics: [expect.objectContaining({ frameId: FRAME })] },
  })));
  expect(await fixture.sourceBytes()).toEqual(original);

  await act(async () => button(studio.root, 'Design').click());
  const confirm = studio.root.querySelector<HTMLButtonElement>(
    `[aria-label="Edit stripped preview for ${fixture.manifest.frames[FRAME]!.file}"]`)!;
  await act(async () => confirm.click());
  await act(async () => button(studio.root, 'Fill').click());
  await act(async () => button(studio.root, 'Single').click());
  await setFillHeadline(studio.root, 'Updated headline');
  await act(async () => button(studio.root, 'Create design').click());
  await act(async () => vi.waitFor(async () => expect(filledHeadline((await fixture.open()).work)).toBe('Updated headline')));
  const saved = await fixture.open();
  expect(saved.diagnostics.map(item => item.frameId)).toEqual(['checkout']);
  await studio.unmount();
  expect(mountedFillHeadline((await fixture.mount()).root)).toBe('Updated headline');
});

it('applies one row from the Action without replacing other checkout frames', async () => {
  const fixture = await mountCheckoutFill();
  const before = await fixture.open();
  const result = await fixture.invoke(DESIGN_ACTION_IDS.templateApply, {
    ref: REPO, repoSaveBasis: before.repoSaveBasis, title: 'Renamed design', frameIds: [FRAME], viewportId: 'mobile',
    rows: [{ values: { headline: 'Action headline' } }],
  });
  expect(result).toMatchObject({ works: [{ ref: REPO, title: 'Renamed design', frames: [{ frameId: FRAME }] }] });
  const saved = await fixture.open();
  expect(saved.title).toBe('Renamed design');
  expect(saved.work.viewports).toEqual(before.work.viewports);
  expect(saved.work.frames[FRAME]!.viewportId).toBe(before.work.frames[FRAME]!.viewportId);
  expect(filledHeadline(saved.work)).toBe('Action headline');
  expect(saved.work.nodes).toEqual(before.work.nodes);
  expect(saved.work.frames.checkout).toEqual(before.work.frames.checkout);
});

it.each([
  { width: 1440, refuseSecond: false, scenario: 'creates one Design per row on desktop' },
  { width: 390, refuseSecond: false, scenario: 'creates one Design per row on phone' },
  { width: 1440, refuseSecond: false, newLibraryStylesheet: true, scenario: 'uses the Bulk preview tokens for repository rows' },
  { width: 1440, refuseSecond: true, scenario: 'retries only the repository Bulk row whose write was refused' },
])('$scenario and keeps the original files', async ({ width, refuseSecond, newLibraryStylesheet }) => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-design-studio-bulk-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!disk) throw new Error('Expected checkout');
  let refused = false;
  const checkout = { ...disk, async replaceFile(input: Parameters<NonNullable<typeof disk.replaceFile>>[0]) {
    if (refuseSecond && !refused && input.path.endsWith('/work.json')
      && decodeDesignRepoManifest(input.bytes).value.title === 'Second offer') {
      refused = true;
      return { success: false as const, errorCode: 'permission_denied', error: 'The checkout refused this write.' };
    }
    return disk.replaceFile!(input);
  }, async readFiles(paths: readonly string[]) {
    return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
  }, async readFileRange(input: Parameters<NonNullable<typeof disk.readFileRange>>[0]) {
    const range = await disk.readFileRange!(input);
    return range && { ...range, bytes: Uint8Array.from(range.bytes) };
  } };
  const work = repoBulkWork();
  if (newLibraryStylesheet) {
    await writeFile(join(directory, 'DESIGN.md'), '# System');
    const mode = work.themeModes[0]!;
    mode.tokens = { ...mode.tokens, '--sc-ink': '#123456' };
  }
  await copyDesignWorkToRepo(checkout, { ref: REPO, title: 'Pricing', work });
  if (newLibraryStylesheet) {
    await writeFile(join(directory, 'tokens.css'), ':root { --sc-ink: #abcdef; --sc-paper: #eeeeee; }');
  }
  const manifestPath = join(directory, REPO.path);
  const original = await readFile(manifestPath);
  const framePath = join(dirname(manifestPath), decodeDesignRepoManifest(original).value.frames[FRAME]!.file);
  const originalFrame = await readFile(framePath);
  const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
    worktreeEnvironment: checkoutEnvironment(checkout),
  } });
  const accountScope = { serverId: 'home', accountId: 'designer' };
  const actions: ActionsService = { async execute(id, value, options) {
    if (typeof id === 'string') throw new Error(`Unexpected Home Action ${id}`);
    expect(options?.machineId).toBe(REPO.machineId);
    return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
  } };
  const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
  const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
  onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
  const { root } = await mountStudio({ subPath: REPO_PATH, width, workAction: (id, value) =>
    account.invokeAction(id, value as JsonValue, { surface: 'ui', accountScope }) });
  expect(root.querySelector('[aria-label="Fill or Design"]'), root.querySelector('#status')?.textContent ?? '').toBeTruthy();
  await prepareRepoBulk(root);
  let previewTokens: Record<string, string> | undefined;
  if (newLibraryStylesheet) {
    const preview = root.querySelector('.dcf-frb .dpc-host')?.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]');
    previewTokens = { '--sc-ink': preview?.style.getPropertyValue('--sc-ink') ?? '',
      '--sc-paper': preview?.style.getPropertyValue('--sc-paper') ?? '' };
    expect(previewTokens).toEqual({ '--sc-ink': '#123456', '--sc-paper': '' });
  }
  await act(async () => button(root, 'Create 2 designs').click());

  const designs = join(directory, '.happier/designs');
  async function publishedDesigns() {
    const paths = (await readdir(designs)).filter(name => name !== 'pricing').map(name => `.happier/designs/${name}/work.json`);
    const manifests = await checkout.readFiles(paths);
    return manifests.flatMap((bytes, index) => bytes ? [{ path: paths[index]!, manifest: decodeDesignRepoManifest(bytes).value }] : []);
  }

  let firstPath: string | undefined;
  if (refuseSecond) {
    await vi.waitFor(() => expect(root.querySelector('.dcf-bulk-status')?.textContent).toBe('1 design created'));
    const first = await publishedDesigns();
    expect(first.map(({ manifest }) => manifest.title)).toEqual(['First offer']);
    firstPath = first[0]!.path;
    await act(async () => button(root, 'Retry 1 failed row').click());
  }
  await vi.waitFor(() => expect(root.querySelector('.dcf-bulk-status')?.textContent).toBe('2 designs created'), { timeout: 20_000 });

  const published = await publishedDesigns();
  expect(published.map(({ manifest }) => manifest.title).sort()).toEqual(['First offer', 'Second offer']);
  if (previewTokens) {
    for (const { path, manifest } of published) {
      expect.soft(manifest.designSystemRef).toEqual({ kind: 'repo', designMdPath: 'DESIGN.md' });
      const opened = await openDesignRepoWork(checkout, { ...REPO, path });
      const frame = Object.values(opened.work.frames)[0]!;
      const scene = resolveDesignRenderScene(opened.work, frame, undefined, opened.repoTokenModes);
      expect(scene.ok).toBe(true);
      if (scene.ok) expect.soft(Object.fromEntries(Object.keys(previewTokens).map(key => [key, scene.tokens[key] ?? '']))).toEqual(previewTokens);
    }
  }
  if (firstPath) expect(published.find(({ manifest }) => manifest.title === 'First offer')?.path).toBe(firstPath);
  const siblings = await Promise.all(published.map(async ({ path, manifest }) =>
    (await Promise.all(Object.values(manifest.frames).map(frame => readFile(join(directory, dirname(path), frame.file), 'utf8')))).join('\n')));
  expect(siblings).toEqual(expect.arrayContaining([expect.stringContaining('First offer'), expect.stringContaining('Second offer')]));
  expect(await readFile(manifestPath)).toEqual(original);
  expect(await readFile(framePath)).toEqual(originalFrame);
});

it('reports a refused repository edit when Bulk would copy the older saved Design', async () => {
  const work = repoBulkWork();
  const reason = 'Confirm the stripped preview before editing this Design frame.';
  const pendingEdit = Promise.withResolvers<never>();
  const studio = await mountStudio({ subPath: REPO_PATH, async workAction(id) {
    if (id === DESIGN_ACTION_IDS.read) return repoOpen(work, '1');
    if (id === DESIGN_ACTION_IDS.edit) return pendingEdit.promise;
    if (id === DESIGN_ACTION_IDS.templateApply) throw new Error('Bulk tried to copy the saved Design.');
    throw new Error(id);
  } });

  await setRepoHeadline(studio.root, 'Unsaved headline');
  expect(repoHeadline(studio.root).textContent).toBe('Unsaved headline');
  await prepareRepoBulk(studio.root);
  await act(async () => {
    pendingEdit.reject(new PluginError({ code: 'design_repo_markup_confirmation_required', message: reason }));
    // Let the save settle before pressing the still-visible control, ahead of the next render.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    button(studio.root, 'Create 2 designs').click();
  });

  expect(studio.root.querySelector('[role=alert]')?.textContent).toContain(reason);
  expect(studio.root.querySelector('#status')?.textContent).toContain(reason);
  expect(studio.executeAction.mock.calls.map(([id]) => id)).not.toContain(DESIGN_ACTION_IDS.templateApply);
});

it('tells the current Session about a fresh repository selection with its saved pin and no Comment choice', async () => {
  const studio = await mountStudio({ width: 390, fileViewer: { owner: 'session', checkout: REPO },
    async workAction(id) {
      if (id === DESIGN_ACTION_IDS.read) return repoOpen(repoWork('Pricing', 7), '2');
      if (id === 'session.input.handoff') return { kind: 'cancelled' };
      throw new Error(id);
    },
  });
  const layer = repoHeadline(studio.root);
  await act(async () => {
    for (const type of ['pointerdown', 'pointerup']) {
      layer.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, button: 0,
        buttons: type === 'pointerdown' ? 1 : 0, clientX: 20, clientY: 20, altKey: true }));
    }
  });
  expect(studio.root.querySelector('.dce-tquick')).toBeTruthy();
  await act(async () => button(studio.root, 'Ask agent').click());
  const thread = studio.root.querySelector<HTMLElement>('.dce-thread')!;
  expect(thread.textContent).not.toContain('Comment on design');
  const composer = thread.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Show the annual total.');
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button(thread, 'Send').click());
  expect(studio.executeAction).toHaveBeenCalledWith('session.input.handoff', expect.objectContaining({
    sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId: 'session' }] } },
    delivery: 'send',
    input: { text: expect.stringContaining('Show the annual total.'), attachments: [{
      value: expect.objectContaining({ value: expect.objectContaining({ ref: REPO, repoSaveBasis: repoBasis('2'),
        frameId: FRAME, expectedFrameRevision: 7, nodeIds: ['headline'] }) }),
      attachmentLocalId: expect.any(String),
    }] },
  }), expect.anything());
});

it.each([1440, 390])('imports a repository folder into a Home Design once at %ipx despite failed reopening', async width => {
  const checkout = { serverId: 'home', workspaceId: 'chosen-workspace', machineId: 'chosen-machine', rootPath: '/work/chosen' };
  const selectActionInput = vi.fn<PluginUiHostApi['selectActionInput']>()
    .mockResolvedValueOnce({ kind: 'cancelled' })
    .mockResolvedValueOnce({ kind: 'projectCheckout', checkout });
  const studio = await mountStudio({ subPath: 'work/scratch', width, selectActionInput, projects: [{
    serverId: 'home', rootPath: checkout.rootPath, label: 'Design', machineId: checkout.machineId, workspaceAddress: checkout,
    projectKey: { serverId: 'home', id: checkout.workspaceId }, project: { serverId: 'home', projectKey: 'design' }, hidden: false, pinned: false, listed: true, reachable: true, worktrees: [],
  }], async workAction(id) {
    if (id === DESIGN_ACTION_IDS.assetsImportRepoFolder) {
      return { artifactId: 'scratch', revision: { headerVersion: 2, bodyVersion: 2 }, assetIds: ['imported-picture'] };
    }
    throw new Error(id);
  } });
  const execute = studio.executeAction.getMockImplementation()!;
  let acknowledged = false;
  let failedReads = 2;
  studio.executeAction.mockImplementation(async (id, value, options) => {
    if (id === 'artifact.get' && acknowledged && failedReads > 0) {
      failedReads--;
      throw new PluginError({ code: 'action_failed', message: 'Folder reopen failed.' });
    }
    const result = await execute(id, value, options);
    if (id === DESIGN_ACTION_IDS.assetsImportRepoFolder) acknowledged = true;
    if (id === 'artifact.get' && acknowledged && result && typeof result === 'object' && 'artifact' in result && result.artifact && typeof result.artifact === 'object') {
      return { ...result, artifact: { ...result.artifact, revision: { headerVersion: 2, bodyVersion: 2 } } };
    }
    return result;
  });
  const uploads = await openInsertPanel(studio.root, 'uploads');
  await act(async () => insertChoice(uploads, 'Import assets…').click());
  await act(async () => button(studio.root, 'Choose checkout').click());
  expect(studio.root.querySelector('input[type="file"][aria-label="Import assets"]')).toBeTruthy();
  expect(studio.root.querySelector('form[aria-label="Import assets"]')).toBeNull();
  await act(async () => button(studio.root, 'Choose checkout').click());
  const form = studio.root.querySelector<HTMLFormElement>('form[aria-label="Import assets"]')!;
  form.querySelector<HTMLInputElement>('input')!.value = 'brand/icons';
  await act(async () => button(form, 'Import').click());
  expect(studio.executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.assetsImportRepoFolder,
    expect.objectContaining({ artifactId: 'scratch', source: { kind: 'repo-folder',
      workspaceId: checkout.workspaceId, machineId: checkout.machineId, path: 'brand/icons' } }), expect.anything());
  for (let attempt = 0; attempt < 2; attempt++) {
    await act(async () => button(studio.root, 'Retry').click());
  }
  expect(studio.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.assetsImportRepoFolder)).toHaveLength(1);
  expect(studio.root.textContent).toContain('Imported 1 asset into this design.');
});
