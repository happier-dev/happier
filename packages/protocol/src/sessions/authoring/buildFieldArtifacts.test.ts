import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod/mini';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { buildSessionAuthoringFieldArtifacts } from './buildFieldArtifacts.js';
import { defineSessionAuthoringFields } from './fieldDefinition.js';

import {
  SESSION_AUTHORING_FIELD_IDS,
  SESSION_AUTHORING_FIELD_DESCRIPTORS,
  SYNCED_SESSION_AUTHORING_FIELD_IDS_V2,
  SyncedSessionAuthoringFieldIdV2Schema,
  SyncedSessionAuthoringValueV2Schema,
  SessionAuthoringValueV1Schema,
  type SessionAuthoringFieldId,
  type SessionAuthoringValueV1,
} from './index.js';

describe('sessionAuthoring field artifacts', () => {
  it('keeps catalog construction cold and admits transformed defaults on first use', () => {
    let built = 0;
    const schema = lazyZodSchema(() => {
      built++;
      return z.string().check(z.trim(), z.minLength(1));
    });
    const definitions = defineSessionAuthoringFields({ title: {
      schema, default: ' kept ', description: 'Title', storageClass: 'template', draftStorage: 'sync',
      contexts: ['newSession'], defaultSurface: 'chip', defaultEditabilityByContext: {},
    } });
    const artifacts = buildSessionAuthoringFieldArtifacts(definitions);
    expect(artifacts.definitions).toBe(definitions);
    expect(artifacts.syncedFieldIds).toEqual(['title']);
    expect(artifacts.shape.title).toBe(schema);
    expect(built).toBe(0);
    expect(artifacts.defaults.title).toBe('kept');
    expect(artifacts.defaults.title).toBe('kept');
    expect(built).toBe(1);
    expect(artifacts.valueSchema.parse({ title: ' next ', extra: true })).toEqual({ title: 'next', extra: true });
    expect(artifacts.syncedValueSchema.safeParse({ title: 'next', extra: true }).success).toBe(false);
    expect(artifacts.syncedValueSchema.safeParse({ title: ' ' }).success).toBe(false);
  });

  it('rejects an invalid default when defaults are first consumed', () => {
    const artifacts = buildSessionAuthoringFieldArtifacts(defineSessionAuthoringFields({ title: {
      schema: z.string().check(z.minLength(1)), default: '', description: 'Title', storageClass: 'template', draftStorage: 'sync',
      contexts: ['newSession'], defaultSurface: 'chip', defaultEditabilityByContext: {},
    } }));
    expect(() => Object.keys(artifacts.defaults)).toThrow('Invalid default for session authoring field "title"');
  });

  it('round-trips both capability kinds through the current synchronized draft catalog', () => {
    const capabilitySelection = {
      mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['tools'], forceExcludeServerIds: [] },
      skills: { v: 1, forceIncludeSkillIds: ['lint'], forceExcludeSkillIds: ['review'], excludeNativeSkillNames: ['native'] },
    };
    const syncedDefaults = Object.fromEntries(Object.entries(SESSION_AUTHORING_FIELD_DESCRIPTORS)
      .filter(([, definition]) => definition.draftStorage === 'sync')
      .map(([key, definition]) => [key, definition.default]));
    const parsed = SyncedSessionAuthoringValueV2Schema.safeParse({
      ...syncedDefaults, targetType: 'new_session', directory: '/repo', capabilitySelection,
    });
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    if (parsed.success) expect(parsed.data).toMatchObject({ capabilitySelection });
    expect(SYNCED_SESSION_AUTHORING_FIELD_IDS_V2).toContain('capabilitySelection');
    expect(SYNCED_SESSION_AUTHORING_FIELD_IDS_V2).not.toContain('mcpSelection');
  });
  it('derives synchronized draft fields from explicit safe catalog dispositions', () => {
    expect(SYNCED_SESSION_AUTHORING_FIELD_IDS_V2).toEqual(
      SESSION_AUTHORING_FIELD_IDS.filter((fieldId) => (
        SESSION_AUTHORING_FIELD_DESCRIPTORS[fieldId].draftStorage === 'sync'
      )),
    );
    expect(SYNCED_SESSION_AUTHORING_FIELD_IDS_V2).toEqual(expect.arrayContaining([
      'executionTarget',
      'directory',
      'checkoutCreationDraft',
      'organizationPlacement',
      'agentTarget',
      'modelSelection',
      'connectedServices',
      'terminal',
      'automation',
    ]));
    expect(SYNCED_SESSION_AUTHORING_FIELD_IDS_V2).not.toEqual(expect.arrayContaining([
      'prompt',
      'environmentVariables',
      'sessionConfigOptionOverrides',
      'sessionEncryptionKeyBase64',
    ]));
    expect(SyncedSessionAuthoringFieldIdV2Schema.safeParse('environmentVariables').success).toBe(false);
    expect(SyncedSessionAuthoringValueV2Schema.shape.terminal.safeParse({
      mode: 'tmux',
      tmux: { sessionName: 'safe', tmpDir: '/private/local/path' },
    }).success).toBe(false);
  });
  it('syncs the no-folder choice beside the remembered folder, for new sessions only', () => {
    expect(SyncedSessionAuthoringValueV2Schema.shape.directory.parse('/repo/project ')).toBe('/repo/project ');
    expect(SYNCED_SESSION_AUTHORING_FIELD_IDS_V2).toContain('directoryKind');
    expect(SESSION_AUTHORING_FIELD_DESCRIPTORS.directoryKind.contexts).toEqual(['newSession']);
    const directoryKind = SyncedSessionAuthoringValueV2Schema.shape.directoryKind;
    expect(directoryKind.safeParse('managed').success).toBe(true);
    expect(directoryKind.safeParse('path').success).toBe(true);
    expect(directoryKind.safeParse('/tmp/project').success).toBe(false);
  });
  it('derives stable field ids and descriptors from one catalog', () => {
    expect(SESSION_AUTHORING_FIELD_IDS).toContain('targetType');
    expect(SESSION_AUTHORING_FIELD_IDS).toEqual(expect.arrayContaining([
      'targetType',
      'executionTarget',
      'directory',
      'checkoutCreationDraft',
      'organizationPlacement',
      'temporaryComputerActivationRef',
    ]));
    expect(SESSION_AUTHORING_FIELD_IDS).toContain('directory');
    expect(SESSION_AUTHORING_FIELD_IDS).toContain('agentTarget');
    expect(SESSION_AUTHORING_FIELD_IDS).toContain('modelSelection');
    expect(SESSION_AUTHORING_FIELD_IDS).toContain('automation');
    expect(SESSION_AUTHORING_FIELD_IDS).not.toContain('workspaceId');
    expect(SESSION_AUTHORING_FIELD_IDS).not.toContain('workspaceLocationId');
    expect(SESSION_AUTHORING_FIELD_IDS).not.toContain('workspaceCheckoutId');
    expect(SESSION_AUTHORING_FIELD_IDS).not.toEqual(expect.arrayContaining([
      'machineId',
      'serverId',
      'agentId',
      'backendTarget',
    ]));

    expect(SESSION_AUTHORING_FIELD_DESCRIPTORS.targetType.storageClass).toBe('template');
    expect(SESSION_AUTHORING_FIELD_DESCRIPTORS.existingSessionId.defaultEditabilityByContext.automationExistingSession).toBe('inherited');

    expectTypeOf<SessionAuthoringFieldId>().toMatchTypeOf<(typeof SESSION_AUTHORING_FIELD_IDS)[number]>();
  });

  it('parses the shared authored value shape', () => {
    const parsed = SessionAuthoringValueV1Schema.parse({
      targetType: 'new_session',
      executionTarget: {
        kind: 'machine',
        target: { serverId: 'server-1', machineId: 'machine-1' },
        selectionOrigin: {
          kind: 'machine_pool',
          poolId: '11111111-1111-4111-8111-111111111111',
        },
      },
      directory: '/tmp/project',
      checkoutCreationDraft: {
        kind: 'git_worktree',
        displayName: 'feature/auth',
        baseRef: 'main',
      },
      organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1', 'tag-2'] },
      prompt: 'ship it',
      displayText: 'ship it',
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'example.agents', localId: 'review-bot' },
      },
      transcriptStorage: 'direct',
      profileId: 'profile-1',
      environmentVariables: {
        FOO: 'bar',
      },
      resumeSessionId: null,
      permissionMode: 'acceptEdits',
      permissionModeUpdatedAt: 123,
      modelSelection: {
        v: 1,
        updatedAt: 124,
        ref: {
          agentTargetKey: 'backend:review-bot',
          providerConnectionId: 'pc_work',
          modelId: 'gpt-5',
        },
      },
      capabilitySelection: { mcp: {
        managedServersEnabled: true,
        forceIncludeServerIds: ['mcp-a'],
        forceExcludeServerIds: [],
      } },
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          github: {
            source: 'connected',
          },
        },
      },
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'dev',
        },
      },
      windowsRemoteSessionLaunchMode: null,
      windowsRemoteSessionConsole: null,
      windowsTerminalWindowName: null,
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
      acpSessionModeId: 'plan',
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 456,
        overrides: {
          speed: {
            updatedAt: 456,
            value: 'fast',
          },
        },
      },
      existingSessionId: null,
      sessionEncryptionMode: null,
      sessionEncryptionKeyBase64: null,
      sessionEncryptionVariant: null,
      automation: {
        enabled: true,
        name: 'Daily summary',
        description: 'Ship the summary',
        triggers: [{
          clientId: 'schedule-1',
          kind: 'schedule',
          persisted: null,
          enabled: true,
          definition: {
            kind: 'schedule',
            schedule: { kind: 'interval', everyMs: 3_600_000, scheduleExpr: null, timezone: 'Europe/Zurich' },
          },
        }],
      },
    });

    expect(parsed.executionTarget).toEqual({
      kind: 'machine',
      target: { serverId: 'server-1', machineId: 'machine-1' },
      selectionOrigin: {
        kind: 'machine_pool',
        poolId: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(parsed.organizationPlacement).toEqual({ folderId: 'folder-1', tagIds: ['tag-1', 'tag-2'] });
    expect(parsed.agentTarget).toEqual({
      kind: 'agent',
      identity: { pluginId: 'example.agents', localId: 'review-bot' },
    });
    expect(parsed.automation?.enabled).toBe(true);
    expect(parsed.modelSelection?.ref).toEqual({
      agentTargetKey: 'backend:review-bot',
      providerConnectionId: 'pc_work',
      modelId: 'gpt-5',
    });
    expectTypeOf<typeof parsed>().toMatchTypeOf<SessionAuthoringValueV1>();
  });

  it('preserves additive authored envelopes without persisting opaque Session-create leaves', () => {
    const parsed = SessionAuthoringValueV1Schema.parse({
      targetType: 'new_session',
      executionTarget: {
        kind: 'machine',
        target: { serverId: 'server-1', machineId: 'machine-1' },
      },
      directory: '/tmp/project',
      organizationPlacement: { folderId: null, tagIds: [] },
      displayText: 'ship it',
      prompt: 'ship it',
      transcriptStorage: 'direct',
      profileId: null,
      environmentVariables: null,
      resumeSessionId: null,
      permissionMode: null,
      permissionModeUpdatedAt: null,
      modelId: null,
      modelUpdatedAt: null,
      capabilitySelection: null,
      connectedServices: null,
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'example.agents', localId: 'review-bot' },
      },
      checkoutCreationDraft: {
        kind: 'git_worktree',
        displayName: 'feature/auth',
        baseRef: 'main',
      },
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'dev',
        },
      },
      windowsRemoteSessionLaunchMode: null,
      windowsRemoteSessionConsole: null,
      windowsTerminalWindowName: null,
      runtimeDescriptorV1: null,
      acpSessionModeId: null,
      sessionConfigOptionOverrides: null,
      existingSessionId: null,
      sessionEncryptionMode: null,
      sessionEncryptionKeyBase64: null,
      sessionEncryptionVariant: null,
      automation: {
        enabled: true,
        name: 'Daily summary',
        description: 'Ship the summary',
        triggers: [],
      },
      futureTopLevelField: {
        kind: 'session_authoring.v2',
        extra: true,
      },
    });

    expect((parsed as any).futureTopLevelField).toEqual({
      kind: 'session_authoring.v2',
      extra: true,
    });
    expect(SessionAuthoringValueV1Schema.safeParse({
      ...parsed,
      automation: { ...parsed.automation!, futureAutomationField: 123 },
    }).success).toBe(false);

    expect(SessionAuthoringValueV1Schema.safeParse({
      ...parsed,
      terminal: {
        mode: 'tmux',
        unrecognizedTerminalSecret: 'must-not-persist',
      },
    }).success).toBe(false);
    expect(SessionAuthoringValueV1Schema.safeParse({
      ...parsed,
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'dev',
          unrecognizedTmuxSecret: 'must-not-persist',
        },
      },
    }).success).toBe(false);
    expect(SessionAuthoringValueV1Schema.safeParse({
      ...parsed,
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'dev',
          target: 'existing-session:window',
        },
      },
    }).success).toBe(false);
    expect(SessionAuthoringValueV1Schema.safeParse({
      ...parsed,
      checkoutCreationDraft: {
        kind: 'git_worktree',
        displayName: 'feature/auth',
        baseRef: 'main',
        unrecognizedCheckoutSecret: 'must-not-persist',
      },
    }).success).toBe(false);
  });

  it('normalizes Windows launch semantics through the existing terminal owner', () => {
    const baseAuthoringValue = {
      targetType: 'new_session',
      executionTarget: null,
      directory: '/tmp/project',
      checkoutCreationDraft: null,
      organizationPlacement: { folderId: null, tagIds: [] },
      prompt: '',
      displayText: '',
      agentTarget: null,
      transcriptStorage: null,
      profileId: null,
      environmentVariables: null,
      resumeSessionId: null,
      permissionMode: null,
      permissionModeUpdatedAt: null,
      modelSelection: null,
      capabilitySelection: null,
      connectedServices: null,
      windowsRemoteSessionLaunchMode: null,
      windowsRemoteSessionConsole: null,
      windowsTerminalWindowName: null,
      runtimeDescriptorV1: null,
      acpSessionModeId: null,
      sessionConfigOptionOverrides: null,
      existingSessionId: null,
      sessionEncryptionMode: null,
      sessionEncryptionKeyBase64: null,
      sessionEncryptionVariant: null,
      automation: null,
    } as const;
    const parsed = SessionAuthoringValueV1Schema.parse({
      ...baseAuthoringValue,
      terminal: {
        mode: 'windows_terminal',
        windows: {
          launchMode: 'windows_terminal',
          console: 'visible',
          windowName: 'Happier QA',
        },
      },
    });

    expect(parsed.terminal).toEqual({
      mode: 'windows_terminal',
      windows: {
        launchMode: 'windows_terminal',
        console: 'visible',
        windowName: 'Happier QA',
      },
    });
    expect(SessionAuthoringValueV1Schema.safeParse({
      ...baseAuthoringValue,
      terminal: {
        windows: {
          launchMode: 'windows_terminal',
          leakedPrivateField: true,
        },
      },
    }).success).toBe(false);
  });

  it('rejects invalid authored values', () => {
    for (const fieldId of ['machineId', 'serverId', 'agentId', 'backendTarget']) {
      expect(SyncedSessionAuthoringFieldIdV2Schema.safeParse(fieldId).success).toBe(false);
      expect(SyncedSessionAuthoringValueV2Schema.safeParse({
        [fieldId]: null,
      }).success).toBe(false);
    }

    expect(SessionAuthoringValueV1Schema.shape.executionTarget.parse({
      kind: 'machine',
      target: {
        serverId: ' server-1 ',
        machineId: ' machine-1 ',
      },
      selectionOrigin: {
        kind: 'machine_pool',
        poolId: '11111111-1111-4111-8111-111111111111',
      },
    })).toEqual({
      kind: 'machine',
      target: { serverId: 'server-1', machineId: 'machine-1' },
      selectionOrigin: {
        kind: 'machine_pool',
        poolId: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(SessionAuthoringValueV1Schema.shape.executionTarget.safeParse({
      serverId: 'server-1',
      machineId: 'machine-1',
    }).success).toBe(false);

    expect(SESSION_AUTHORING_FIELD_DESCRIPTORS.organizationPlacement.schema.safeParse({
      folderId: null,
      tagIds: ['tag-1', 'tag-1'],
    }).success).toBe(false);

    expect(() => SessionAuthoringValueV1Schema.parse({
      targetType: 'unknown',
      directory: '/tmp/project',
    })).toThrow();

    expect(() => SessionAuthoringValueV1Schema.parse({
      targetType: 'new_session',
      directory: '',
    })).toThrow();

    expect(() => SessionAuthoringValueV1Schema.parse({
      targetType: 'new_session',
      directory: '/tmp/project',
      runtimeDescriptorV1: {
        v: 1,
        agentId: '',
        agent: {},
      },
    })).toThrow();
  });
});
