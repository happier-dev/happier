import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod/mini';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '../actions/jsonSchemaValidation.js';
import { PluginUiHostMethodV1Schema } from './hostApiDefinition.js';
import { PluginUiNewSessionSeedOriginV1Schema, StoredPluginUiNewSessionSeedOriginV1Schema } from './newSessionSeedOrigin.js';

import {
  PluginUiAcquireComposerInputLockRequestV1Schema,
  PluginUiActiveComposerResultV1Schema,
  PluginUiApplyComposerRequestV1Schema,
  PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1,
  PluginUiFocusComposerRequestV1Schema,
  PluginUiInspectComposerContentRequestV1Schema,
  PluginUiReadComposerRequestV1Schema,
  PluginUiReadMachineDisplayNameRequestV1Schema,
  PluginUiReadMachineDisplayNameResultV1Schema,
  PluginUiPickComposerMediaRequestV1Schema,
  PluginUiReleaseComposerContentRequestV1Schema,
  PluginUiSetComposerDecorationsRequestV1Schema,
  PluginUiSetUnsavedChangesRequestV1Schema,
  PluginUiWatchComposerRequestV1Schema,
  PluginUiDeclarativeOpenSurfaceSelectorV1Schema,
  PluginUiExecuteActionRequestV1Schema,
  PluginUiHostApiResponseEnvelopeV1Schema,
  PluginUiHostApiRequestEnvelopeV1Schema,
  PluginUiHostApiDiagnosticV1Schema,
  PluginUiJsonObjectV1Schema,
  PluginUiLaunchInputV1Schema,
  PluginUiOpenConnectedAccountsRequestV1Schema,
  PluginUiOpenSurfaceRequestV1Schema,
  PluginUiOpenNewSessionRequestV1Schema,
  PluginUiPreparedReviewWorkspaceResultV1Schema,
  PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1,
  PluginUiReplacePageLocationRequestV1Schema,
  PluginUiReplacePageLocationResultV1Schema,
  PluginUiSelectActionInputRequestV1Schema,
  PluginUiSelectActionInputResultV1Schema,
  PluginUiSessionStateV1Schema,
  normalizePluginUiMountedContributedActionReferenceV1,
} from './hostApiRequests.js';
import type {
  PluginUiNewSessionSeedAttachmentV1,
  PluginUiJsonObjectV1,
  PluginUiNewSessionSeedV1,
} from './hostApiRequests.js';
import type { SessionServerStartSpawnDraftV1 } from '../../sessions/creation/sessionSpawnNewInputV2.js';

it('selects a saved Session placement without requiring an Agent recipe or admitting raw paths', () => {
  const candidate = { projectKey: { id: 'project-a' }, serverId: 'server-a', machineId: 'machine-a',
    rootPath: '/workspace', reachable: true, worktrees: [] };
  expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
    hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, projectQuery: { kind: 'saved' },
  }).success).toBe(true);
  expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
    hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, candidates: [candidate],
  }).success).toBe(false);
  expect(PluginUiSelectActionInputResultV1Schema.safeParse({ kind: 'sessionPlacement', candidate }).success).toBe(true);
  expect(PluginUiSelectActionInputResultV1Schema.safeParse({ kind: 'sessionPlacement', candidate: { directory: '/guessed' } }).success).toBe(false);
});

const surface = {
  pluginId: 'acme.preview',
  contributionId: 'preview-web',
  surfaceId: 'sessionSurface:acme.preview:preview-pane',
  sessionId: 'session-1',
  placement: 'sessionPane',
  platform: 'web',
  channel: 'internal',
} as const;

describe('mounted page unsaved changes', () => {
  it('admits only the dirty boolean, without author navigation or target authority', () => {
    expect(PluginUiSetUnsavedChangesRequestV1Schema.parse({ isDirty: true })).toEqual({ isDirty: true });
    expect(PluginUiSetUnsavedChangesRequestV1Schema.parse({ isDirty: false })).toEqual({ isDirty: false });
    for (const payload of [{}, { isDirty: 'true' }, { isDirty: true, target: 'other' }, { isDirty: false, onLeave: 'callback' }]) {
      expect(PluginUiSetUnsavedChangesRequestV1Schema.safeParse(payload).success).toBe(false);
    }
  });
});

describe('qualified Machine display read', () => {
  it('keeps the identity and disclosure envelopes closed and unknown Machines unavailable', () => {
    const request = { serverId: 'home-a', machineId: 'machine-a' };
    expect(PluginUiReadMachineDisplayNameRequestV1Schema.parse(request)).toEqual(request);
    expect(PluginUiHostMethodV1Schema.parse('readMachineDisplayName')).toBe('readMachineDisplayName');
    expect(PluginUiReadMachineDisplayNameRequestV1Schema.safeParse({ machineId: 'machine-a' }).success).toBe(false);
    expect(PluginUiReadMachineDisplayNameRequestV1Schema.safeParse({ ...request, accountId: 'forged' }).success).toBe(false);
    expect(PluginUiReadMachineDisplayNameResultV1Schema.parse({ status: 'ready', displayName: 'Studio' }))
      .toEqual({ status: 'ready', displayName: 'Studio' });
    expect(PluginUiReadMachineDisplayNameResultV1Schema.parse({ status: 'unavailable' })).toEqual({ status: 'unavailable' });
    expect(PluginUiReadMachineDisplayNameResultV1Schema.safeParse({ status: 'unavailable', displayName: 'secret' }).success).toBe(false);
    expect(PluginUiReadMachineDisplayNameResultV1Schema.safeParse({ status: 'ready', displayName: 'Studio', metadata: {} }).success).toBe(false);
  });
});

describe('qualified Project new-Session origin', () => {
  it('accepts Widgets and a file comparison while refusing unrelated route fields', () => {
    const changes = { kind: 'branch', head: 'topic', base: 'main', comparisonId: 'basis' };
    const origin = { kind: 'project', purpose: 'session', accountId: 'account-a', page: 'changes',
      workspace: { serverId: 'home-a', workspaceId: 'checkout-a', machineId: 'machine-a', rootPath: '/repo' },
      companion: 'widgets', resource: { kind: 'file', path: 'src/a.ts', view: 'changes', changes },
    };
    expect(PluginUiNewSessionSeedOriginV1Schema.parse(origin)).toEqual(origin);
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse({
      ...origin, resource: { ...origin.resource, changes: { ...changes, href: '/foreign' } },
    }).success).toBe(false);
  });
  it('accepts closed ordinary dashboard/file/companion provenance and projects stored extras without granting route authority', () => {
    const origin = { kind: 'project', purpose: 'session', accountId: 'account-a', page: 'overview',
      workspace: { serverId: 'home-a', workspaceId: 'checkout-a', machineId: 'machine-a', rootPath: '/repo' },
      layoutId: 'release-dashboard', surface: 'tabs', companion: 'files',
      resource: { kind: 'file', path: 'src/a.ts', anchor: { kind: 'fileLine', startLine: 3 } },
    };
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse(origin).success).toBe(true);
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse({ ...origin, page: 'unknown-page' }).success).toBe(false);
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse({ ...origin, surface: 'unknown-surface' }).success).toBe(false);
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse({ ...origin, href: '/foreign' }).success).toBe(false);
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse({ ...origin, resource: { ...origin.resource, href: '/foreign' } }).success).toBe(false);
    expect(StoredPluginUiNewSessionSeedOriginV1Schema.parse({ ...origin, future: true,
      resource: { ...origin.resource, future: true, anchor: { ...origin.resource.anchor, future: true } },
    })).toEqual(origin);
    expect(StoredPluginUiNewSessionSeedOriginV1Schema.safeParse({ ...origin, workspace: { ...origin.workspace, rootPath: '' } }).success).toBe(false);
    const attached = { ...origin, attachedDashboard: { sourceId: 'team-source', artifactId: 'shared-dashboard', serverId: 'dashboard-home' } };
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse(attached).success).toBe(true);
    expect(StoredPluginUiNewSessionSeedOriginV1Schema.parse({ ...attached,
      attachedDashboard: { ...attached.attachedDashboard, future: true },
    })).toEqual(attached);
  });
  it('retains only the incumbent qualified plugin companion target and opaque instance identity', () => {
    const origin = { kind: 'project', purpose: 'session', accountId: 'account-a', page: 'overview',
      workspace: { serverId: 'home-a', workspaceId: 'checkout-a', machineId: 'machine-a', rootPath: '/repo' },
      companion: { kind: 'plugin', destination: { pluginId: 'acme.preview', localId: 'project-review' }, instanceKey: 'review-a' },
    };
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse(origin).success).toBe(true);
    expect(PluginUiNewSessionSeedOriginV1Schema.safeParse({ ...origin, companion: { ...origin.companion, launchInput: { grant: true } } }).success).toBe(false);
    expect(StoredPluginUiNewSessionSeedOriginV1Schema.parse({ ...origin, companion: { ...origin.companion,
      future: true, destination: { ...origin.companion.destination, future: true },
    } })).toEqual(origin);
  });
});

describe('linked Session catalog identity', () => {
  it('accepts absent identity and strict catalog identity but rejects undeclared identity fields', () => {
    const state = { sessionId: 'session-1', lifecycle: 'active', runtime: 'waiting',
      operational: 'permission_required', workStatus: { state: 'permission_required', bucket: 'needs_you',
        tone: 'attention', attentionType: 'approval', word: 'Permission required' },
      pendingPermissions: [] };
    const agent = { agentId: 'codex', displayName: 'Codex', brand: { pluginId: 'happier.agent.codex' } };
    expect(PluginUiSessionStateV1Schema.safeParse(state).success).toBe(true);
    expect(PluginUiSessionStateV1Schema.parse({ ...state, agent }).agent).toEqual(agent);
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state, agent: { ...agent, secret: 'not-public' } }).success).toBe(false);
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state, agent: { ...agent, brand: { ...agent.brand, bytes: [] } } }).success).toBe(false);
  });

  it('retains domain state, admitted attention and semantic glyph independently in a closed Work result', () => {
    const state = { sessionId: 'session-1', lifecycle: 'active', runtime: 'waiting', operational: 'failed',
      workStatus: { state: 'failed', bucket: 'needs_you', tone: 'danger', attentionType: 'approval',
        word: 'Failed', glyph: 'failure' }, pendingPermissions: [] };
    expect(PluginUiSessionStateV1Schema.parse(state).workStatus).toEqual(state.workStatus);
    expect(PluginUiSessionStateV1Schema.parse({ ...state,
      workStatus: { ...state.workStatus, attentionType: null, glyph: undefined },
    }).workStatus.attentionType).toBeNull();
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state,
      workStatus: { ...state.workStatus, attentionType: 'needs_you' },
    }).success).toBe(false);
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state,
      workStatus: { ...state.workStatus, glyph: 'private-glyph' },
    }).success).toBe(false);
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state,
      workStatus: { ...state.workStatus, state: undefined },
    }).success).toBe(false);
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state,
      workStatus: { ...state.workStatus, attentionType: undefined },
    }).success).toBe(false);
    expect(PluginUiSessionStateV1Schema.safeParse({ ...state,
      workStatus: { ...state.workStatus, needsYou: true },
    }).success).toBe(false);
  });
});

describe('mounted entity drag host methods', () => {
  it('negotiates hosted adapters through the canonical Host API vocabulary', () => {
    expect(PluginUiHostMethodV1Schema.safeParse('readEntityDragItem').success).toBe(true);
    expect(PluginUiHostMethodV1Schema.safeParse('updateEntityDragDrop').success).toBe(true);
  });
});

const admittedPoint = {
  pointId: 'connection',
  protocol: { id: 'connection', version: 1 },
} as const;

const admittedOperation = {
  point: admittedPoint,
  contributor: {
    pluginId: 'happier.scm.forge.github',
    contributionId: 'github-connection',
    occurrenceId: 'contributor-occurrence-1',
    sourceCustody: { kind: 'development', registeredRootId: 'github-root' },
  },
  role: 'setup',
  action: { pluginId: 'happier.scm.forge.github', localId: 'connection/prepare-v1' },
} as const;

function nestedJson(depth: number): unknown {
  let value: unknown = 'leaf';
  for (let index = 0; index < depth; index += 1) value = { next: value };
  return value;
}

describe('plugin UI diagnostic bounds', () => {
  it('admits Action data beyond the surface launch budget without relaxing strict JSON or launch admission', () => {
    const input = { entries: Array.from({ length: 100 }, (_, index) => ({
      entryRef: { source: { pluginId: 'acme.forge', localId: 'forge' }, kindId: 'pull-request',
        collisionScope: 'acme/repository', entryId: String(index) },
    })) };
    expect(new TextEncoder().encode(JSON.stringify(input)).byteLength).toBeGreaterThan(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1);
    expect(PluginUiExecuteActionRequestV1Schema.safeParse({ action: 'sessions/read-links', input }).success).toBe(true);
    expect(PluginUiLaunchInputV1Schema.safeParse(input).success).toBe(false);
    expect(PluginUiExecuteActionRequestV1Schema.safeParse({ action: 'sessions/read-links',
      input: { entries: undefined } }).success).toBe(false);
  });
  it('carries only an exact Session address beside ordinary strict Action input', () => {
    const request = { action: 'session.message.send', input: { sessionId: 'reviewed', text: 'Repair' },
      sessionAddress: { serverId: 'reviewed-home', sessionId: 'reviewed' } };
    expect(PluginUiExecuteActionRequestV1Schema.parse(request)).toEqual(request);
    expect(PluginUiExecuteActionRequestV1Schema.parse({ action: 'plugins.list' })).toEqual({ action: 'plugins.list' });
    for (const sessionAddress of [{ selector: 'manager' }, { serverId: 'home', sessionId: 'reviewed', extra: true }]) {
      expect(PluginUiExecuteActionRequestV1Schema.safeParse({ ...request, sessionAddress }).success).toBe(false);
    }
  });

  it('rejects deep oversized details without entering recursive JSON.stringify', () => {
    expect(() => PluginUiHostApiDiagnosticV1Schema.safeParse({
      code: 'deep-diagnostic',
      severity: 'error',
      details: nestedJson(12_000),
    })).not.toThrow();
    expect(PluginUiHostApiDiagnosticV1Schema.safeParse({
      code: 'deep-diagnostic',
      severity: 'error',
      details: nestedJson(12_000),
    }).success).toBe(false);
  });
});

describe('plugin UI Host API response envelope', () => {
  it('keeps a domain result separate from a typed host error even when its JSON carries an error code', () => {
    const response = PluginUiHostApiResponseEnvelopeV1Schema.parse({
      version: 1,
      requestId: 'request-1',
      surface,
      method: 'executeAction',
      kind: 'result',
      payload: {
        code: 'timeout',
        outcome: 'domain-success',
      },
    });

    expect(response).toMatchObject({
      kind: 'result',
      payload: { code: 'timeout', outcome: 'domain-success' },
    });
    expect(PluginUiHostApiResponseEnvelopeV1Schema.safeParse({
      version: 1,
      requestId: 'request-1',
      surface,
      method: 'executeAction',
      payload: { code: 'timeout' },
    }).success).toBe(false);
  });
});

const admittedSelection = {
  target: {
    pluginId: 'acme.preview',
    sourceCustody: { kind: 'development', registeredRootId: 'preview-root' },
  },
  point: admittedPoint,
  contributor: {
    pluginId: admittedOperation.contributor.pluginId,
    contributionId: admittedOperation.contributor.contributionId,
    sourceCustody: admittedOperation.contributor.sourceCustody,
  },
} as const;

describe('plugin UI Composer host API payloads', () => {
    const composer = { kind: 'session', sessionId: 'session-1' } as const;
    const mediaHandle = {
      v: 1,
      id: 'staged-image-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
      owner: { pluginId: 'acme.preview', localId: 'image' },
      mediaKind: 'image',
      mimeType: 'image/png',
      name: 'hero.png',
      sizeBytes: 2,
      sha256: 'a'.repeat(64),
    } as const;

  it('embeds the exact Composer ref validator in Zod-owned host API parents', () => {
    expect(PluginUiActiveComposerResultV1Schema.safeParse({ kind: 'session' }).success).toBe(false);
    expect(PluginUiReadComposerRequestV1Schema.safeParse({
      ref: { kind: 'session' },
    }).success).toBe(false);
    expect(PluginUiPickComposerMediaRequestV1Schema.safeParse({
      ref: { kind: 'session' },
      request: { attachmentLocalId: 'image', kinds: ['image'] },
    }).success).toBe(false);
  });

  it('keeps every flat Composer request strict and preserves ordinary absence as a result', () => {
    expect(PluginUiActiveComposerResultV1Schema.parse(null)).toBeNull();
    expect(PluginUiActiveComposerResultV1Schema.parse(composer)).toEqual(composer);

    expect(PluginUiReadComposerRequestV1Schema.parse({ ref: composer })).toEqual({ ref: composer });
    expect(PluginUiWatchComposerRequestV1Schema.parse({ ref: composer })).toEqual({ ref: composer });
    expect(PluginUiApplyComposerRequestV1Schema.parse({
      ref: composer,
      transaction: { expectedRevision: 4, operations: [{ kind: 'text.clear' }] },
    })).toEqual({
      ref: composer,
      transaction: { expectedRevision: 4, operations: [{ kind: 'text.clear' }] },
    });
    expect(PluginUiFocusComposerRequestV1Schema.parse({ ref: composer })).toEqual({ ref: composer });
    expect(PluginUiSetComposerDecorationsRequestV1Schema.parse({
      ref: composer,
      key: 'acme.issue.diagnostics',
      decorations: null,
    })).toEqual({
      ref: composer,
      key: 'acme.issue.diagnostics',
      decorations: null,
    });
    expect(PluginUiAcquireComposerInputLockRequestV1Schema.parse({
      ref: composer,
      request: { reason: 'Preparing issue context', mode: 'submit' },
    })).toEqual({
      ref: composer,
      request: { reason: 'Preparing issue context', mode: 'submit' },
    });

    expect(PluginUiReadComposerRequestV1Schema.safeParse({ ref: composer, extra: true }).success).toBe(false);
    expect(PluginUiSetComposerDecorationsRequestV1Schema.safeParse({
      ref: composer,
      key: 'acme.issue.diagnostics',
      decorations: null,
      revision: 4,
    }).success).toBe(false);
    expect(PluginUiAcquireComposerInputLockRequestV1Schema.safeParse({
      ref: composer,
      request: { reason: 'Preparing issue context', mode: 'submit' },
      subscriptionId: 'guest-supplied',
    }).success).toBe(false);
  });

  it('admits only opaque host-bound media operations and never a transfer payload', () => {
    expect(PluginUiPickComposerMediaRequestV1Schema.parse({
      ref: composer,
      request: { attachmentLocalId: 'image', kinds: ['image'] },
    })).toEqual({
      ref: composer,
      request: { attachmentLocalId: 'image', kinds: ['image'] },
    });
    expect(PluginUiInspectComposerContentRequestV1Schema.parse({
      handle: mediaHandle,
      request: { offset: 0, maxBytes: 2 },
    })).toEqual({
      handle: mediaHandle,
      request: { offset: 0, maxBytes: 2 },
    });
    expect(PluginUiReleaseComposerContentRequestV1Schema.parse({ handle: mediaHandle }))
      .toEqual({ handle: mediaHandle });

    expect(PluginUiPickComposerMediaRequestV1Schema.safeParse({
      ref: composer,
      request: { attachmentLocalId: 'image', kinds: ['image', 'image'] },
    }).success).toBe(false);
    expect(PluginUiPickComposerMediaRequestV1Schema.safeParse({
      ref: composer,
      request: { attachmentLocalId: 'image', kinds: ['image'] },
      path: '/tmp/hero.png',
    }).success).toBe(false);
    expect(PluginUiInspectComposerContentRequestV1Schema.safeParse({
      handle: { ...mediaHandle, uri: 'file:///tmp/hero.png' },
      request: { offset: 0, maxBytes: 2 },
    }).success).toBe(false);
    expect(PluginUiInspectComposerContentRequestV1Schema.safeParse({
      handle: mediaHandle,
      request: { offset: 0, maxBytes: 2, bytesBase64: 'aGk=' },
    }).success).toBe(false);
    expect(PluginUiReleaseComposerContentRequestV1Schema.safeParse({
      handle: { ...mediaHandle, sessionId: 'transfer-session-1' },
    }).success).toBe(false);
  });
});

describe('plugin UI launch input bounds', () => {
  function utf8Bytes(value: unknown): number {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  }

  it('rejects a value above the canonical UTF-8 bound instead of truncating it', () => {
    const withinBound = { blob: 'a'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1 - 64) };
    expect(utf8Bytes(withinBound)).toBeLessThanOrEqual(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1);
    expect(PluginUiLaunchInputV1Schema.parse(withinBound)).toEqual(withinBound);

    const overBound = { blob: 'a'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1) };
    const rejected = PluginUiLaunchInputV1Schema.safeParse(overBound);
    expect(rejected.success).toBe(false);
    // A truncating implementation would report success with a shorter value.
    expect((rejected as { data?: unknown }).data).toBeUndefined();
  });

  it('measures the bound in UTF-8 bytes, not code units', () => {
    // Each `€` is one code unit but three UTF-8 bytes, so a code-unit bound
    // would admit this value.
    const multiByte = '€'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1 / 2);
    expect(multiByte.length).toBeLessThan(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1);
    expect(PluginUiLaunchInputV1Schema.safeParse(multiByte).success).toBe(false);
  });

  it('accepts every JSON shape a bounded author argument can take', () => {
    for (const value of [null, true, 7, 'selection', ['a', 'b'], { nested: { id: 'x' } }]) {
      expect(PluginUiLaunchInputV1Schema.safeParse(value).success).toBe(true);
    }
    expect(PluginUiLaunchInputV1Schema.safeParse(() => undefined).success).toBe(false);
  });
});

describe('plugin UI open and Action components', () => {
  it('projects bounded Action input objects without widening their parsed type to arbitrary JSON', () => {
    const input = { nested: { items: [null, true, 'selection'] } };
    const parsed = PluginUiJsonObjectV1Schema.parse(input);
    expectTypeOf(parsed).toEqualTypeOf<PluginUiJsonObjectV1>();
    expect(parsed).toEqual(input);
    for (const invalid of [null, true, 7, 'selection', ['selection']]) {
      expect(PluginUiJsonObjectV1Schema.safeParse(invalid).success).toBe(false);
    }
    expect(PluginUiJsonObjectV1Schema.safeParse({
      blob: 'a'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1),
    }).success).toBe(false);
  });

  it('keeps the serialized input bound inline in selected Action settlements', () => {
    for (const target of ['draft-7', 'draft-2020-12'] as const) {
      const projection = zodSchemaToJsonSchemaObject(PluginUiSelectActionInputResultV1Schema, { target });
      expect(projection).toMatchObject({
        oneOf: expect.arrayContaining([expect.objectContaining({
          properties: expect.objectContaining({
            input: expect.objectContaining({
              'x-happier-max-serialized-utf8-bytes': PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1,
            }),
          }),
        })]),
      });
      const objectProjection = z.toJSONSchema(PluginUiJsonObjectV1Schema, { target });
      expect(objectProjection).toMatchObject({
        'x-happier-max-serialized-utf8-bytes': PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1,
      });
    }
    const portable = zodSchemaToJsonSchemaObject(PluginUiJsonObjectV1Schema, { target: 'draft-7' });
    const validate = compilePluginJsonSchema(JSON.parse(JSON.stringify(portable)));
    expect(isValidPluginJsonSchemaValue(validate, { repository: 'happier-dev/happier' })).toBe(true);
    expect(isValidPluginJsonSchemaValue(validate, {
      blob: 'a'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1),
    })).toBe(false);
  });
    it('selects an exact Session address without accepting a caller Home, inventory or execution authority', () => {
    const request = { hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' } };
    expect(PluginUiSelectActionInputRequestV1Schema.parse(request)).toEqual(request);
    for (const extra of [{ serverId: 'another-home' }, { sessionId: 'picked-by-plugin' }, { draft: {} }, { candidates: [] }]) {
      expect(PluginUiSelectActionInputRequestV1Schema.safeParse({ ...request, ...extra }).success).toBe(false);
    }
    const selected = { kind: 'sessionAddress', session: { serverId: 'home', sessionId: 'selected-session' } };
    expect(PluginUiSelectActionInputResultV1Schema.parse(selected)).toEqual(selected);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({ ...selected, action: admittedOperation.action }).success).toBe(false);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({ ...selected, session: { ...selected.session, recursive: true } }).success).toBe(false);
  });
    it('accepts only one exact mounted admitted operation and keeps its result closed', () => {
    expect(PluginUiSelectActionInputRequestV1Schema.parse({
      operation: admittedOperation,
      draft: { repository: 'happier-dev/happier' },
    })).toEqual({
      operation: admittedOperation,
      draft: { repository: 'happier-dev/happier' },
    });
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
      operation: {
        ...admittedOperation,
        callerProvenance: 'forbidden',
      },
    }).success).toBe(false);
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
      operation: {
        ...admittedOperation,
        contributorMaterializationId: 'runtime-materialization',
      },
    }).success).toBe(false);
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
      operation: {
        ...admittedOperation,
        contributor: undefined,
      },
    }).success).toBe(false);
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
      operation: {
        ...admittedOperation,
        point: undefined,
      },
    }).success).toBe(false);
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
      operation: {
        ...admittedOperation,
        point: { ...admittedPoint, targetPluginId: 'forbidden-selector' },
      },
    }).success).toBe(false);

    const selectedAccount = {
      service: { pluginId: 'happier.scm.forge.github', localId: 'github' },
      accountId: 'account-1',
    };
    const selectedTeamAccount = {
      teamId: 'team-a',
      selection: { source: 'team_resource', resourceId: 'github-resource-a', deliveryMode: 'brokered' },
    };
    for (const ref of [selectedAccount, selectedTeamAccount]) {
      expect(PluginUiSelectActionInputResultV1Schema.parse({
        kind: 'submitted',
        action: {
          pluginId: 'happier.scm.forge.github',
          localId: 'connection/prepare-v1',
        },
        input: { repository: 'happier-dev/happier' },
        selection: admittedSelection,
        connectedAccount: {
          kind: 'selected',
          fieldPath: 'credentialRef',
          ref,
        },
        presentation: {
          connectedAccountLabel: 'Work account',
          machineDisplayName: 'Development Mac',
        },
      })).toMatchObject({
        kind: 'submitted',
        selection: admittedSelection,
        connectedAccount: { kind: 'selected', ref },
      });
    }
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({
      kind: 'submitted',
      action: admittedOperation.action,
      input: {},
      connectedAccount: { kind: 'none' },
      selection: {
        ...admittedSelection,
        action: admittedOperation.action,
      },
    }).success).toBe(false);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({
      kind: 'submitted',
      action: admittedOperation.action,
      input: {},
      connectedAccount: { kind: 'none' },
      selection: {
        ...admittedSelection,
        contributor: {
          ...admittedSelection.contributor,
          contributionLocalId: admittedSelection.contributor.contributionId,
        },
      },
    }).success).toBe(false);
    expect(PluginUiSelectActionInputResultV1Schema.parse({ kind: 'cancelled' }))
      .toEqual({ kind: 'cancelled' });
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({
      kind: 'cancelled',
      action: { pluginId: 'acme', localId: 'unexpected' },
    }).success).toBe(false);
    });

    it('admits only the literal no-invoke Session server-start draft request', () => {
        const exactDraft = {
            blob: 'a'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1 - 11),
        };
        expect(new TextEncoder().encode(JSON.stringify(exactDraft)).byteLength)
            .toBe(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1);

        expect(PluginUiSelectActionInputRequestV1Schema.parse({
            hostAction: {
                action: 'session.spawn_new',
                projection: 'serverStartDraft',
            },
            draft: exactDraft,
        })).toEqual({
            hostAction: {
                action: 'session.spawn_new',
                projection: 'serverStartDraft',
            },
            draft: exactDraft,
        });

        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            operation: admittedOperation,
            hostAction: {
                action: 'session.spawn_new',
                projection: 'serverStartDraft',
            },
        }).success).toBe(false);
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({ draft: {} }).success).toBe(false);
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            hostAction: {
                action: 'session.spawn_new',
                projection: 'serverStartDraft',
                arbitrary: true,
            },
        }).success).toBe(false);
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            hostAction: {
                action: 'session.spawn_new',
                projection: 'otherProjection',
            },
        }).success).toBe(false);
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            hostAction: {
                action: 'other.action',
                projection: 'serverStartDraft',
            },
        }).success).toBe(false);
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            hostAction: {
                action: 'session.spawn_new',
                projection: 'serverStartDraft',
            },
            draft: [],
        }).success).toBe(false);

        const serverStartDraft = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: {
                kind: 'agent',
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
        } as const satisfies SessionServerStartSpawnDraftV1;
        expect(PluginUiSelectActionInputResultV1Schema.parse({
            kind: 'serverStartDraft',
            draft: serverStartDraft,
        })).toEqual({
            kind: 'serverStartDraft',
            draft: serverStartDraft,
        });
        expect(PluginUiSelectActionInputResultV1Schema.safeParse({
            kind: 'serverStartDraft',
            draft: { ...serverStartDraft, creationKey: 'forbidden' },
        }).success).toBe(false);
        expect(PluginUiSelectActionInputResultV1Schema.safeParse({
            kind: 'serverStartDraft',
            draft: serverStartDraft,
            action: admittedOperation.action,
        }).success).toBe(false);
    });

    it('selects review launch inputs for one exact Session with canonical review draft validation', () => {
        const request = {
            hostAction: { action: 'review.start', projection: 'executionRunLaunch' },
            sessionId: 'session-1',
            serverId: 'server-1',
            draft: { reviewers: [{ kind: 'engine', engineId: '  reviewer  ' }], instructions: '  Review this change  ' },
        };
        expect(PluginUiSelectActionInputRequestV1Schema.parse(request)).toEqual({
            ...request,
            draft: { reviewers: [{ kind: 'engine', engineId: 'reviewer' }], instructions: 'Review this change' },
        });
        for (const invalid of [
            { ...request, sessionId: undefined },
            { ...request, sessionId: '' },
            { ...request, serverId: '' },
            { ...request, draft: undefined },
            { ...request, draft: { reviewers: [], instructions: 'Review' } },
            { ...request, draft: { reviewers: [{ kind: 'engine', engineId: 'reviewer' }], instructions: '  ' } },
            { ...request, draft: { ...request.draft, outputs: ['walkthrough'] } },
            { ...request, hostAction: { action: 'review.start', projection: 'serverStartDraft' } },
            { ...request, operation: admittedOperation },
            { hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' }, sessionId: 'session-1' },
        ]) {
            expect(PluginUiSelectActionInputRequestV1Schema.safeParse(invalid).success).toBe(false);
        }
    });

    it('keeps execution launch settlements limited to canonical credential selection inputs', () => {
        const result = {
            kind: 'executionRunLaunch',
            input: {
                secretReferenceOverlay: { v: 1, bindings: { TOKEN: { ref: 'secret-token' } } },
                teamCredentialModel: {
                    kind: 'team_credential_provider_model',
                    teamId: 'team-1',
                    resourceId: 'resource-1',
                    expectedResourceRevision: 2,
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    modelId: 'model-1',
                    deliveryMode: 'brokered',
                },
                teamCredentialSessionBindingConsent: {
                    v: 1,
                    sessionId: 'session-1',
                    teamId: 'team-1',
                    resourceId: 'resource-1',
                    expectedResourceRevision: 2,
                },
            },
        };
        expect(PluginUiSelectActionInputResultV1Schema.parse(result)).toEqual(result);
        expect(PluginUiSelectActionInputResultV1Schema.parse({ kind: 'executionRunLaunch', input: {} }))
            .toEqual({ kind: 'executionRunLaunch', input: {} });
        for (const invalid of [
            { ...result, input: { modelId: 'model-1' } },
            { ...result, input: { profileId: 'profile-1' } },
            { ...result, input: { outputs: ['walkthrough'] } },
            { ...result, input: { narrator: {} } },
            { ...result, input: { secretReferenceOverlay: { v: 1, bindings: {} } } },
            { ...result, input: { teamCredentialModel: { ...result.input.teamCredentialModel, expectedResourceRevision: -1 } } },
            { ...result, input: { teamCredentialSessionBindingConsent: { ...result.input.teamCredentialSessionBindingConsent, extra: true } } },
            { ...result, sessionId: 'session-1' },
        ]) {
            expect(PluginUiSelectActionInputResultV1Schema.safeParse(invalid).success).toBe(false);
        }
    });

    it('keeps New Session navigation separate from no-invoke input selection', () => {
        const seed = {
            prompt: 'Repair the failing check',
            profileId: 'profile-review',
            checkoutIntent: 'createWorktree',
            placement: {
                kind: 'exactTarget',
                serverId: 'server-1',
                machineId: 'machine-1',
                directory: '/workspace',
            },
        } as const;

        expect(PluginUiOpenNewSessionRequestV1Schema.parse(seed)).toEqual(seed);
        // A plugin names its own skill; the host qualifies it, so another plugin's or a library skill has no spelling.
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({ ...seed, skills: ['site-audit'] }).success).toBe(true);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({ ...seed, skills: ['plugin:other.plugin/site-audit'] }).success).toBe(false);
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
            seed,
        }).success).toBe(false);

        // A seed that declares only some members stays valid: an absent member
        // is "not seeded", never "seeded empty".
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            placement: { kind: 'currentTarget', directory: '/workspace' },
        }).success).toBe(true);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            placement: { machineId: 'machine-1' },
        }).success).toBe(false);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            placement: { kind: 'exactTarget', machineId: 'machine-1', directory: '/workspace' },
        }).success).toBe(false);

        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            projectQuery: { kind: 'repository', repository: {
                kind: 'github', deployment: 'https://github.com', repository: 'acme/api',
            } },
        }).success).toBe(true);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({ candidates: [] }).success).toBe(false);

        // Attachments are the author-shaped half of the incumbent
        // `attachment.add` request. The mounted New Session composer, rather
        // than this Protocol boundary, resolves their host identity and mints
        // an instance after navigation.
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            attachments: [{
                attachmentLocalId: 'entry',
                value: {
                    key: 'triage:42',
                    value: { v: 1, entryId: '42' },
                    presentation: { label: 'Issue #42' },
                },
            }],
        }).success).toBe(true);

        // A seed is caller-authored: the canonical producers hand the host
        // their own readonly delivery plans (frozen attachment drafts)
        // without giving up array ownership. The contract
        // must admit those readonly arrays directly — forcing a defensive
        // copy at every plugin would be a workaround for a contract that
        // never needed mutability, and the host consumes the seed read-only.
        expectTypeOf<readonly PluginUiNewSessionSeedAttachmentV1[]>()
            .toMatchTypeOf<PluginUiNewSessionSeedV1['attachments']>();
        // The same holds at the wire boundary: a frozen caller array parses.
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            attachments: Object.freeze([
                {
                    attachmentLocalId: 'entry',
                    value: {
                        key: 'triage:42',
                        value: { v: 1, entryId: '42' },
                        presentation: { label: 'Issue #42' },
                    },
                },
            ]),
        }).success).toBe(true);

        // The one incumbent host arm accepts exactly one authoring mode, and an
        // unknown seed member is refused rather than silently dropped.
        expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
            hostAction: { action: 'session.spawn_new', projection: 'newSessionSeed' },
        }).success).toBe(false);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            ...seed,
            arbitrary: true,
        }).success).toBe(false);
        // An empty attachment list declares no attach intent and is refused;
        // valid author-shaped additions above remain mounted-composer work.
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            attachments: [],
        }).success).toBe(false);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            prompt: '   ',
        }).success).toBe(false);
        expect(PluginUiOpenNewSessionRequestV1Schema.safeParse({
            prompt: { text: 'old shape', mode: 'replace' },
        }).success).toBe(false);
        expect(PluginUiSelectActionInputResultV1Schema.safeParse({ kind: 'newSessionSeeded' }).success)
            .toBe(false);
    });

    it('projects only the source-neutral prepared workspace fact', () => {
        expect(PluginUiPreparedReviewWorkspaceResultV1Schema.parse({
            kind: 'prepared',
            repositoryPath: '/worktrees/review-42',
            branch: 'review/pr-42',
            created: true,
        })).toMatchObject({
            kind: 'prepared',
            repositoryPath: '/worktrees/review-42',
        });
        expect(PluginUiPreparedReviewWorkspaceResultV1Schema.safeParse({
            kind: 'prepared',
            repositoryPath: '   ',
        }).success).toBe(false);
        expect(PluginUiPreparedReviewWorkspaceResultV1Schema.safeParse({
            kind: 'unavailable',
        }).success).toBe(false);
    });

  it('admits selection drafts above the launch-input bound and retains the submitted input bound', () => {
    const oversized = { blob: 'a'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1) };

    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({
      operation: {
        point: admittedPoint,
        contributor: {
          pluginId: 'acme.provider',
          contributionId: 'provider',
          occurrenceId: 'contributor-occurrence-1',
          sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
        },
        role: 'setup',
        action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
      },
      draft: oversized,
    }).success).toBe(true);
    const submission = {
      kind: 'submitted',
      action: admittedOperation.action,
      selection: admittedSelection,
      connectedAccount: { kind: 'none' },
      presentation: { connectedAccountLabel: null, machineDisplayName: null },
    };
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({
      ...submission, input: {},
    }).success).toBe(true);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({
      ...submission, input: oversized,
    }).success).toBe(false);
  });

  it('uses one exact qualified destination reference for same-plugin and cross-plugin opens', () => {
    const samePlugin = PluginUiOpenSurfaceRequestV1Schema.parse({
      destination: { pluginId: 'acme.review', localId: 'details' },
      input: { itemId: 'review-1' },
      subPath: '/activity/recent/',
      instanceKey: 'review-1',
      presentation: 'window',
    });
    const crossPlugin = PluginUiOpenSurfaceRequestV1Schema.parse({
      destination: { pluginId: 'acme.provider', localId: 'repair' },
    });

    expect(samePlugin.destination).toEqual({ pluginId: 'acme.review', localId: 'details' });
    expect(samePlugin.subPath).toBe('activity/recent');
    expect(samePlugin.presentation).toBe('window');
    expect(crossPlugin.destination).toEqual({ pluginId: 'acme.provider', localId: 'repair' });
    expect(PluginUiOpenSurfaceRequestV1Schema.safeParse({ destination: 'details' }).success).toBe(false);
  });

  it('admits only the Connected Accounts root, one declared purpose, one exact service, or one exact qualified account', () => {
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.parse({})).toEqual({});
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.parse({
      service: { pluginId: 'com.acme.github', localId: 'account' },
    })).toEqual({
      service: { pluginId: 'com.acme.github', localId: 'account' },
    });
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.parse({
      service: { pluginId: 'com.acme.github', localId: 'account' },
      accountId: 'github:work',
    })).toEqual({
      service: { pluginId: 'com.acme.github', localId: 'account' },
      accountId: 'github:work',
    });
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.safeParse({
      accountId: 'github:work',
    }).success).toBe(false);
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.safeParse({
      service: { pluginId: 'com.acme.github', localId: 'account' },
      route: '/settings/connected-services',
    }).success).toBe(false);
    const sourceSetup = {
      service: { pluginId: 'acme.source', localId: 'account' },
      purpose: { consumer: { pluginId: 'acme.source', localId: 'discover' }, purpose: 'source-api' },
    };
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.parse(sourceSetup)).toEqual(sourceSetup);
    // A declared purpose names its own services, so another plugin's page needs only the purpose.
    const { purpose } = sourceSetup;
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.parse({ purpose })).toEqual({ purpose });
    expect(PluginUiOpenConnectedAccountsRequestV1Schema.safeParse({ purpose, accountId: 'github:work' }).success).toBe(false);
  });

  it('keeps declarative selectors and mounted concrete requests distinct', () => {
    expect(PluginUiDeclarativeOpenSurfaceSelectorV1Schema.safeParse({
      destination: { pluginId: 'acme.review', localId: 'details' },
      inputPath: '/selection',
      subPathPath: '/location',
      instanceKeyPath: '/selection/id',
    }).success).toBe(true);
    expect(PluginUiDeclarativeOpenSurfaceSelectorV1Schema.safeParse({
      destination: { pluginId: 'acme.review', localId: 'details' },
      input: { itemId: 'review-1' },
    }).success).toBe(false);
    expect(PluginUiOpenSurfaceRequestV1Schema.safeParse({
      destination: { pluginId: 'acme.review', localId: 'details' },
      inputPath: '/selection',
    }).success).toBe(false);
  });

  it('accepts mounted host and local Action references while keeping qualified references exact', () => {
    const hostAction = PluginUiExecuteActionRequestV1Schema.parse({
      action: 'plugins.reload',
      input: { force: true },
    });
    const localAction = PluginUiExecuteActionRequestV1Schema.parse({
      action: 'refresh',
    });
    const qualifiedAction = PluginUiExecuteActionRequestV1Schema.parse({
      action: { pluginId: 'acme.review', localId: 'refresh' },
    });

    expect(hostAction.action).toBe('plugins.reload');
    expect(localAction.action).toBe('refresh');
    expect(qualifiedAction.action).toEqual({ pluginId: 'acme.review', localId: 'refresh' });
    expect(normalizePluginUiMountedContributedActionReferenceV1({
      callerPluginId: 'acme.review',
      action: localAction.action,
    })).toEqual({ pluginId: 'acme.review', localId: 'refresh' });
    expect(normalizePluginUiMountedContributedActionReferenceV1({
      callerPluginId: 'acme.review',
      action: qualifiedAction.action,
    })).toEqual({ pluginId: 'acme.review', localId: 'refresh' });
    // Host ActionSpec recognition comes first; its dotted id is not a
    // contributed local id and therefore cannot be normalized as one.
    expect(normalizePluginUiMountedContributedActionReferenceV1({
      callerPluginId: 'acme.review',
      action: hostAction.action,
    })).toBeNull();
    expect(PluginUiExecuteActionRequestV1Schema.safeParse({
      action: { pluginId: 'acme.review', localId: 'refresh' },
      destination: { pluginId: 'acme.provider', localId: 'repair' },
    }).success).toBe(false);
    expect(PluginUiExecuteActionRequestV1Schema.safeParse({
      action: {
        pluginId: 'acme.review',
        localId: 'refresh',
        unexpected: true,
      },
    }).success).toBe(false);
    expect(PluginUiExecuteActionRequestV1Schema.safeParse({
      action: '   ',
    }).success).toBe(false);
  });
});

describe('plugin UI app-page location replacement', () => {
  it('normalizes both locations, bounds them, and refuses unknown fields', () => {
    // The page root is a real location, and a replacement without a
    // page-internal Back step is the ordinary case.
    expect(PluginUiReplacePageLocationRequestV1Schema.parse({ subPath: '/a//b/' }))
      .toEqual({ subPath: 'a/b' });
    expect(PluginUiReplacePageLocationRequestV1Schema.parse({ subPath: '' }))
      .toEqual({ subPath: '' });
    // The declared Back location rides the SAME bounded sub-path vocabulary,
    // so a page can never nominate a location it could not also navigate to.
    expect(PluginUiReplacePageLocationRequestV1Schema.parse({
      subPath: 'entries/1',
      backLocation: '/entries/',
    })).toEqual({ subPath: 'entries/1', backLocation: 'entries' });

    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({
      subPath: '../escape',
    }).success).toBe(false);
    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({
      subPath: 'entries/1\n',
    }).success).toBe(false);
    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({
      subPath: 'a',
      backLocation: '../escape',
    }).success).toBe(false);
    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({
      subPath: 'a',
      push: true,
    }).success).toBe(false);
    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({}).success).toBe(false);

    const overflow = 'x'.repeat(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1 + 1);
    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({
      subPath: overflow,
    }).success).toBe(false);
    expect(PluginUiReplacePageLocationRequestV1Schema.safeParse({
      subPath: 'a',
      backLocation: overflow,
    }).success).toBe(false);
  });

  it('settles as the host-owned current location and nothing else', () => {
    expect(PluginUiReplacePageLocationResultV1Schema.parse({ subPath: '/a/' }))
      .toEqual({ subPath: 'a' });
    // A result may not smuggle back the plugin's request or a history fact.
    expect(PluginUiReplacePageLocationResultV1Schema.safeParse({
      subPath: 'a',
      backLocation: 'b',
    }).success).toBe(false);
    expect(PluginUiReplacePageLocationResultV1Schema.safeParse({}).success).toBe(false);
  });
});
