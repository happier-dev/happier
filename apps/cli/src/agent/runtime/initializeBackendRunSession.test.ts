import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createBackendRunRuntimeActivityLifecycle,
  initializeBackendRunSession,
} from '@/agent/runtime/initializeBackendRunSession'
import type { ApiSessionClient } from '@/api/session/sessionClient'
import type { AgentState, Metadata, Session } from '@/api/types'
import { createSessionRuntimeActivity } from '@/session/runtimeActivity/createSessionRuntimeActivity'
import type {
  SessionRuntimeActivityContributionHandle,
  SessionRuntimeActivitySnapshotPublisher,
} from '@/session/runtimeActivity/types'
import { createDeferred } from '@/testkit/async/deferred'
import { HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY } from '@/daemon/spawn/pendingFirstInput'

function createSessionStub(overrides: Partial<ApiSessionClient> = {}): ApiSessionClient {
  return {
    ensureMetadataSnapshot: async () => ({} as Metadata),
    ...overrides,
  } as unknown as ApiSessionClient
}

function createSessionResponse(id: string, metadata: Metadata, state: AgentState): Session {
  return {
    id,
    seq: 0,
    encryptionMode: 'e2ee',
    encryptionKey: new Uint8Array([1]),
    encryptionVariant: 'legacy',
    metadata,
    metadataVersion: 0,
    agentState: state,
    agentStateVersion: 0,
  }
}

/** Starts with an offline placeholder and exposes the reconnect and runtime-ready entry points. */
async function startOfflineWithFirstInput() {
  const firstInput = { text: 'Commit after reconnecting.', localId: 'spawn-first:offline' }
  vi.stubEnv(HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY, JSON.stringify(firstInput))
  const enqueueOffline = vi.fn(async () => undefined)
  const offlineSession = createSessionStub({ sessionId: 'offline-tag', enqueueSessionUserMessage: enqueueOffline })
  let swapSession: ((session: ApiSessionClient) => void | Promise<void>) | undefined
  const reportToDaemon = vi.fn(async (..._args: unknown[]) => {})

  const result = await initializeBackendRunSession({
    api: {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => offlineSession,
    },
    sessionTag: 'tag-offline-first-input',
    metadata: {} as Metadata,
    state: { controlledByUser: false },
    uiLogPrefix: '[test]',
    startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
    allowOfflineStub: true,
    deferPendingFirstInputCommitUntilRuntimeReady: true,
  }, {
    setupOfflineReconnectionFn: (opts) => {
      swapSession = opts.onSessionSwap
      return { session: offlineSession, reconnectionHandle: null, isOffline: true }
    },
    primeAgentStateForUiFn: () => {},
    reportSessionToDaemonIfRunningFn: reportToDaemon,
    persistTerminalAttachmentInfoIfNeededFn: async () => {},
    sendTerminalFallbackMessageIfNeededFn: () => {},
  })

  const commit = result.commitPendingFirstInputAfterRuntimeReady
  if (!commit || !swapSession) throw new Error('Expected offline first input to expose both entry points')
  return { firstInput, enqueueOffline, swapSession, commit, reportToDaemon }
}

describe('initializeBackendRunSession', () => {
  beforeEach(() => vi.stubEnv(HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY, undefined))
  afterEach(() => vi.unstubAllEnvs())

  it('lets consumers created against the offline placeholder follow the reconnected session', async () => {
    const offlineSession = createSessionStub({ sessionId: 'offline-tag', updateMetadata: vi.fn(async () => {}) })
    const onlineSession = createSessionStub({ sessionId: 'online-session', updateMetadata: vi.fn(async () => {}) })
    let swapSession: ((session: ApiSessionClient) => void | Promise<void>) | undefined
    const result = await initializeBackendRunSession({
      api: { getOrCreateSession: async () => null, sessionSyncClient: () => offlineSession },
      sessionTag: 'tag-offline-consumer',
      metadata: {} as Metadata,
      state: { controlledByUser: false },
      uiLogPrefix: '[test]',
      startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
      allowOfflineStub: true,
    }, {
      setupOfflineReconnectionFn: (opts) => {
        swapSession = opts.onSessionSwap
        return { session: offlineSession, reconnectionHandle: null, isOffline: true }
      },
      primeAgentStateForUiFn: () => {},
      reportSessionToDaemonIfRunningFn: async () => {},
      persistTerminalAttachmentInfoIfNeededFn: async () => {},
      sendTerminalFallbackMessageIfNeededFn: () => {},
    })
    // A runtime keeps the session it was created with for the whole run.
    const capturedByRuntime = result.session
    Object.assign(capturedByRuntime, { getPermissionMode: () => 'default' })

    await swapSession?.(onlineSession)
    await capturedByRuntime.updateMetadata((metadata) => metadata)

    expect(capturedByRuntime.sessionId).toBe('online-session')
    expect(onlineSession.updateMetadata).toHaveBeenCalledTimes(1)
    expect(offlineSession.updateMetadata).not.toHaveBeenCalled()
    expect((capturedByRuntime as { getPermissionMode?: () => string }).getPermissionMode?.()).toBe('default')
  })

  it('configures an attached session before reporting it to the daemon', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      sessionId: 'session-configure-before-report',
      ensureMetadataSnapshot: async () => metadata,
    })
    const order: string[] = []

    await initializeBackendRunSession(
      {
        api: {
          getOrCreateSession: async () => null,
          sessionSyncClient: () => session,
        },
        sessionTag: 'tag-configure-before-report',
        metadata,
        state,
        existingSessionId: 'session-configure-before-report',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 1 },
        },
        configureSessionClient: () => {
          order.push('configure')
        },
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse(
          'session-configure-before-report',
          metadata,
          state,
        ),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async () => {
          order.push('report')
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(order).toEqual(['configure', 'report'])
  })

  it('exposes the one provider-agnostic Activity lifecycle used by every backend construction path', async () => {
    const configuredContributors: SessionRuntimeActivityContributionHandle[] = []
    const publisher: SessionRuntimeActivitySnapshotPublisher = {
      publish: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    }
    const session = createSessionStub({
      sessionId: 'session-shared-owner',
      getRuntimeActivitySnapshotPublisher: () => publisher,
    })
    let creationCount = 0

    const lifecycle = await createBackendRunRuntimeActivityLifecycle({
      runtimeActivityApplicability: 'supported',
      configureAgentRuntime: (contributionHandle) => {
        configuredContributors.push(contributionHandle)
      },
      resolvePublisher: (candidate) => candidate.getRuntimeActivitySnapshotPublisher?.() ?? null,
    }, (applicability) => {
      creationCount += 1
      return createSessionRuntimeActivity(applicability)
    })

    expect(creationCount).toBe(1)
    expect(configuredContributors).toHaveLength(1)
    expect(lifecycle.clientConfig().executionRunContributionHandle).toBeDefined()

    await lifecycle.attachSession(session)
    await lifecycle.attachSession(session)
    expect(creationCount).toBe(1)

    await lifecycle.dispose()
    expect(publisher.close).toHaveBeenCalledTimes(1)
  })

  it.each(['fresh', 'existing'] as const)(
    'starts a %s nonparticipating runtime idle without predecessor or attach truth',
    async () => {
      const publisher: SessionRuntimeActivitySnapshotPublisher = {
        publish: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      }
      const session = createSessionStub({
        sessionId: 'session-with-real-id',
        getRuntimeActivitySnapshotPublisher: () => publisher,
      })
      const lifecycle = await createBackendRunRuntimeActivityLifecycle({
        runtimeActivityApplicability: 'not_applicable',
        resolvePublisher: (candidate) => candidate.getRuntimeActivitySnapshotPublisher?.() ?? null,
      })

      await lifecycle.attachSession(session)

      expect(publisher.publish).toHaveBeenCalledOnce()
      expect(publisher.publish).toHaveBeenCalledWith({ state: 'idle', activeCount: 0 })
      await lifecycle.dispose()
    },
  )

  it('defaults omitted provider preparation to not-applicable for a fresh session', async () => {
    const observedApplicability: string[] = []
    const publisher: SessionRuntimeActivitySnapshotPublisher = {
      publish: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    }
    const session = createSessionStub({
      sessionId: 'fresh-codex-session',
      getRuntimeActivitySnapshotPublisher: () => publisher,
    })
    const lifecycle = await createBackendRunRuntimeActivityLifecycle(undefined, (applicability) => {
      observedApplicability.push(applicability)
      return createSessionRuntimeActivity(applicability)
    })
    await lifecycle.attachSession(session)

    expect(observedApplicability).toEqual(['not_applicable'])
    expect(publisher.publish).toHaveBeenCalledWith({ state: 'idle', activeCount: 0 })
    await lifecycle.dispose()
  })

  it('fails closed when supported applicability has no producer configuration', async () => {
    await expect(createBackendRunRuntimeActivityLifecycle({
      runtimeActivityApplicability: 'supported',
      resolvePublisher: () => null,
    })).rejects.toThrow(/exactly one.*producer/i)
  })

  it.each(['unavailable', 'not_applicable'] as const)(
    'rejects producer configuration when applicability is %s',
    async (runtimeActivityApplicability) => {
      await expect(createBackendRunRuntimeActivityLifecycle({
        runtimeActivityApplicability,
        configureAgentRuntime: () => {},
        resolvePublisher: () => null,
      })).rejects.toThrow(/cannot configure.*producer/i)
    },
  )

  it('attaches to an existing session, applies startup metadata update, and runs startup side effects', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })
    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: (_baseSession: Session, receivedRuntimeActivity?: unknown) => {
        expect(receivedRuntimeActivity).toMatchObject({ executionRunContributionHandle: expect.any(Object) })
        return session
      },
    }

    const startupUpdates: Array<{ mode: 'attach' | 'start' | undefined }> = []
    const daemonReports: string[] = []
    const persisted: string[] = []
    let fallbackCount = 0
    let primedWithPrefix: string | null = null

    const result = await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-1',
        metadata,
        state,
        existingSessionId: ' session-123 ',
        uiLogPrefix: '[Qwen]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse(' session-123 ', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async (opts) => {
          startupUpdates.push({ mode: opts.mode })
        },
        primeAgentStateForUiFn: (_session, logPrefix) => {
          primedWithPrefix = logPrefix
        },
        reportSessionToDaemonIfRunningFn: async (opts) => {
          daemonReports.push(opts.sessionId)
        },
        persistTerminalAttachmentInfoIfNeededFn: async (opts) => {
          persisted.push(opts.sessionId)
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          fallbackCount += 1
        },
      },
    )

    expect(result.attachedToExistingSession).toBe(true)
    expect(result.reportedSessionId).toBe(' session-123 ')
    expect(result.session).toBe(session)
    expect(startupUpdates).toEqual([{ mode: 'attach' }])
    expect(daemonReports).toEqual([' session-123 '])
    expect(persisted).toEqual([' session-123 '])
    expect(fallbackCount).toBe(1)
    expect(primedWithPrefix).toBe('[Qwen]')
  })

  it('does not apply startup metadata update when attach snapshot is unavailable', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => {
        throw new Error('unavailable')
      },
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    let applyStartupCalls = 0
    const attachSnapshotErrors: unknown[] = []
    const attachSnapshotMissing: Array<unknown | null> = []

    const result = await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-2',
        metadata,
        state,
        existingSessionId: 'session-456',
        uiLogPrefix: '[Kilo]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onAttachMetadataSnapshotError: (error) => {
          attachSnapshotErrors.push(error)
        },
        onAttachMetadataSnapshotMissing: (error) => {
          attachSnapshotMissing.push(error)
        },
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse('session-456', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {
          applyStartupCalls += 1
        },
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(result.attachedToExistingSession).toBe(true)
    expect(applyStartupCalls).toBe(0)
    expect(attachSnapshotErrors).toHaveLength(1)
    expect(attachSnapshotMissing).toHaveLength(1)
  })

  it('reports merged authoritative attach metadata to the daemon for existing-session attaches', async () => {
    const metadata = {
      path: '/tmp/local-workspace',
      workspaceId: 'ws_local',
      workspaceLocationId: 'loc_local',
      workspaceCheckoutId: 'checkout_local',
      hostPid: 321,
      acpSessionModesV1: { v: 1, provider: 'codex' },
    } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({
        path: '/srv/canonical-workspace',
        workspaceId: 'ws_authoritative',
        workspaceLocationId: 'loc_authoritative',
        workspaceCheckoutId: 'checkout_authoritative',
        permissionMode: 'ask',
        permissionModeUpdatedAt: 7,
      } as unknown as Metadata),
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    let reportedMetadata: Metadata | null = null

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-attach-report-merged-metadata',
        metadata,
        state,
        existingSessionId: 'session-report-merged-metadata',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        metadataKeysToUnsetOnAttach: ['acpSessionModesV1'],
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-report-merged-metadata', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async (opts) => {
          reportedMetadata = opts.metadata
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(reportedMetadata).toMatchObject({
      path: '/srv/canonical-workspace',
      hostPid: 321,
      permissionMode: 'default',
      permissionModeUpdatedAt: 100,
      lifecycleState: 'running',
    })
    expect((reportedMetadata as Record<string, unknown> | null)?.workspaceId).toBeUndefined()
    expect((reportedMetadata as Record<string, unknown> | null)?.workspaceLocationId).toBeUndefined()
    expect((reportedMetadata as Record<string, unknown> | null)?.workspaceCheckoutId).toBeUndefined()
    expect((reportedMetadata as any)?.acpSessionModesV1).toBeUndefined()
  })

  it('reports runtime machine identity to the daemon for handoff attaches', async () => {
    const metadata = {
      path: '/srv/target-workspace',
      host: 'target-host',
      homeDir: '/Users/target',
      happyHomeDir: '/Users/target/.happier',
      machineId: 'machine_target',
      hostPid: 654,
    } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({
        path: '/srv/source-workspace',
        host: 'source-host',
        homeDir: '/Users/source',
        happyHomeDir: '/Users/source/.happier',
        machineId: 'machine_source',
      } as unknown as Metadata),
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    let reportedMetadata: Metadata | null = null

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-attach-report-runtime-identity',
        metadata,
        state,
        existingSessionId: 'session-report-runtime-identity',
        uiLogPrefix: '[Claude]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-report-runtime-identity', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async (opts) => {
          reportedMetadata = opts.metadata
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(reportedMetadata).toMatchObject({
      path: '/srv/target-workspace',
      host: 'target-host',
      homeDir: '/Users/target',
      happyHomeDir: '/Users/target/.happier',
      machineId: 'machine_target',
      hostPid: 654,
      lifecycleState: 'running',
    })
  })

  it('awaits async attach metadata callbacks before running startup side effects', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const events: string[] = []
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-attach-await',
        metadata,
        state,
        existingSessionId: 'session-await',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onAttachMetadataSnapshotReady: async () => {
          events.push('attach-callback-start')
          await Promise.resolve()
          events.push('attach-callback-end')
        },
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse('session-await', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {
          events.push('startup-update')
        },
        primeAgentStateForUiFn: () => {
          events.push('prime-agent-state')
        },
        reportSessionToDaemonIfRunningFn: async () => {
          events.push('report-session')
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist-terminal')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('send-fallback')
        },
      },
    )

    expect(events).toEqual([
      'startup-update',
      'attach-callback-start',
      'attach-callback-end',
      'prime-agent-state',
      'report-session',
      'persist-terminal',
      'send-fallback',
    ])
  })

  it('awaits async attach startup metadata updates before attach callbacks and side effects', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const events: string[] = []
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-attach-startup-await',
        metadata,
        state,
        existingSessionId: 'session-startup-await',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onAttachMetadataSnapshotReady: () => {
          events.push('attach-callback')
        },
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse('session-startup-await', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {
          events.push('startup-update-start')
          await Promise.resolve()
          events.push('startup-update-end')
        },
        primeAgentStateForUiFn: () => {
          events.push('prime-agent-state')
        },
        reportSessionToDaemonIfRunningFn: async () => {
          events.push('report-session')
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist-terminal')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('send-fallback')
        },
      },
    )

    expect(events).toEqual([
      'startup-update-start',
      'startup-update-end',
      'attach-callback',
      'prime-agent-state',
      'report-session',
      'persist-terminal',
      'send-fallback',
    ])
  })

  it('creates a new session and reports daemon startup side effects', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const initialSession = createSessionStub()
    const swappedSession = createSessionStub()

    const api = {
      getOrCreateSession: async () => createSessionResponse('new-session', metadata, state),
      sessionSyncClient: () => initialSession,
    }

    const daemonReports: string[] = []
    const persisted: string[] = []
    let fallbackCount = 0
    let onSessionSwapCount = 0

    const result = await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-3',
        metadata,
        state,
        uiLogPrefix: '[OpenCode]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onSessionSwap: (newSession) => {
          if (newSession === swappedSession) {
            onSessionSwapCount += 1
          }
        },
      },
      {
        setupOfflineReconnectionFn: () => {
          onSessionSwapCount += 0
          return {
            session: initialSession,
            reconnectionHandle: null,
            isOffline: false,
          }
        },
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async (opts) => {
          daemonReports.push(opts.sessionId)
        },
        persistTerminalAttachmentInfoIfNeededFn: async (opts) => {
          persisted.push(opts.sessionId)
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          fallbackCount += 1
        },
      },
    )

    expect(result.attachedToExistingSession).toBe(false)
    expect(result.reportedSessionId).toBe('new-session')
    expect(result.session).toBe(initialSession)
    expect(daemonReports).toEqual(['new-session'])
    expect(persisted).toEqual(['new-session'])
    expect(fallbackCount).toBe(1)
    expect(onSessionSwapCount).toBe(0)

    // Ensure callback wiring remains available for runtime reconnection swaps.
    const setupResult = await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-4',
        metadata,
        state,
        uiLogPrefix: '[OpenCode]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onSessionSwap: (newSession) => {
          if (newSession === swappedSession) {
            onSessionSwapCount += 1
          }
        },
      },
      {
        setupOfflineReconnectionFn: (opts) => {
          opts.onSessionSwap(swappedSession)
          return {
            session: initialSession,
            reconnectionHandle: null,
            isOffline: false,
          }
        },
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(setupResult.session).toBe(initialSession)
    expect(onSessionSwapCount).toBe(1)
  })

  it('defers a fresh-session daemon report until the provider runtime is ready without blocking initialization', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub()
    const runtimeReady = createDeferred<void>()
    const daemonReports: string[] = []

    const result = await initializeBackendRunSession(
      {
        api: {
          getOrCreateSession: async () => createSessionResponse('runtime-ready-session', metadata, state),
          sessionSyncClient: () => session,
        },
        sessionTag: 'tag-runtime-ready',
        metadata,
        state,
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        waitForDaemonReportReadiness: async () => await runtimeReady.promise,
      },
      {
        setupOfflineReconnectionFn: () => ({
          session,
          reconnectionHandle: null,
          isOffline: false,
        }),
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async (opts) => {
          daemonReports.push(opts.sessionId)
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(result.session).toBe(session)
    expect(daemonReports).toEqual([])

    runtimeReady.resolve()
    await vi.waitFor(() => {
      expect(daemonReports).toEqual(['runtime-ready-session'])
    })
  })

  it.each([null, 'Directive title'])('creates the session with title %s before admitting the daemon-carried input', async (title) => {
    vi.stubEnv('HAPPIER_DAEMON_PENDING_FIRST_INPUT', JSON.stringify({
      text: title ? 'TITLE: ' + title + '\nCommit me through Pending.' : 'Commit me through Pending.',
      localId: 'spawn-first:stable-nonce',
      meta: { model: 'opus', profileId: 'profile-work' },
    }))
    const metadata = {} as Metadata
    const metadataAtCreation: Metadata[] = []
    const state = { controlledByUser: false } as AgentState
    const events: string[] = []
    const enqueueSessionUserMessage = vi.fn(async () => {
      events.push('pending-committed')
    })
    const session = createSessionStub({ enqueueSessionUserMessage })

    try {
      await initializeBackendRunSession(
        {
          api: {
            getOrCreateSession: async ({ metadata: initialMetadata }) => {
              metadataAtCreation.push(initialMetadata)
              return createSessionResponse('new-session-with-first-input', initialMetadata, state)
            },
            sessionSyncClient: () => session,
          },
          sessionTag: 'tag-first-input',
          metadata,
          state,
          uiLogPrefix: '[Codex]',
          startupMetadataOverrides: {
            permissionModeOverride: { mode: 'default', updatedAt: 1 },
          },
        },
        {
          setupOfflineReconnectionFn: () => ({ session, reconnectionHandle: null, isOffline: false }),
          primeAgentStateForUiFn: () => {},
          reportSessionToDaemonIfRunningFn: async () => {
            events.push('daemon-report')
          },
          persistTerminalAttachmentInfoIfNeededFn: async () => {},
          sendTerminalFallbackMessageIfNeededFn: () => {},
        },
      )

      expect(metadataAtCreation[0]?.summary?.text).toBe(title ?? undefined)
      expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        text: 'Commit me through Pending.',
        localId: 'spawn-first:stable-nonce',
        meta: { model: 'opus', profileId: 'profile-work', source: 'ui', sentFrom: 'cli' },
        requestedAction: { v: 1, kind: 'send_now' },
      }))
      expect(events).toEqual(['pending-committed', 'daemon-report'])
      expect(process.env.HAPPIER_DAEMON_PENDING_FIRST_INPUT).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('defers daemon-carried first input until the provider input consumer is ready', async () => {
    vi.stubEnv('HAPPIER_DAEMON_PENDING_FIRST_INPUT', JSON.stringify({
      text: 'Commit after runtime readiness.',
      localId: 'spawn-first:runtime-ready',
    }))
    const metadata = {} as Metadata
    const state = { controlledByUser: false } as AgentState
    const enqueueSessionUserMessage = vi.fn(async () => undefined)
    const session = createSessionStub({ sessionId: 'runtime-ready-session', enqueueSessionUserMessage })

    try {
      const result = await initializeBackendRunSession(
        {
          api: {
            getOrCreateSession: async () => createSessionResponse('runtime-ready-session', metadata, state),
            sessionSyncClient: () => session,
          },
          sessionTag: 'tag-runtime-ready-first-input',
          metadata,
          state,
          uiLogPrefix: '[Codex]',
          startupMetadataOverrides: {
            permissionModeOverride: { mode: 'default', updatedAt: 1 },
          },
          deferPendingFirstInputCommitUntilRuntimeReady: true,
        },
        {
          setupOfflineReconnectionFn: () => ({ session, reconnectionHandle: null, isOffline: false }),
          primeAgentStateForUiFn: () => {},
          reportSessionToDaemonIfRunningFn: async () => {},
          persistTerminalAttachmentInfoIfNeededFn: async () => {},
          sendTerminalFallbackMessageIfNeededFn: () => {},
        },
      )

      expect(enqueueSessionUserMessage).not.toHaveBeenCalled()
      expect(process.env.HAPPIER_DAEMON_PENDING_FIRST_INPUT).toBeDefined()
      const commit = result.commitPendingFirstInputAfterRuntimeReady
      expect(commit).toBeTypeOf('function')
      await Promise.all([commit!(), commit!()])
      expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        text: 'Commit after runtime readiness.',
        localId: 'spawn-first:runtime-ready',
        meta: { source: 'ui', sentFrom: 'cli' },
        requestedAction: { v: 1, kind: 'send_now' },
      }))
      expect(process.env.HAPPIER_DAEMON_PENDING_FIRST_INPUT).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('retains daemon-carried first input for retry on the same deferred callback after a failure', async () => {
    vi.stubEnv('HAPPIER_DAEMON_PENDING_FIRST_INPUT', JSON.stringify({
      text: 'Retry this exact turn.',
      localId: 'spawn-first:retry-stable',
    }))
    const metadata = {} as Metadata
    const state = { controlledByUser: false } as AgentState
    const enqueueSessionUserMessage = vi.fn()
      .mockRejectedValueOnce(new Error('temporary Pending failure'))
      .mockResolvedValueOnce(undefined)
    const session = createSessionStub({ sessionId: 'new-session-retry-first-input', enqueueSessionUserMessage })
    const options = {
      api: {
        getOrCreateSession: async () => createSessionResponse('new-session-retry-first-input', metadata, state),
        sessionSyncClient: () => session,
      },
      sessionTag: 'tag-retry-first-input',
      metadata,
      state,
      uiLogPrefix: '[Codex]',
      startupMetadataOverrides: {
        permissionModeOverride: { mode: 'default' as const, updatedAt: 1 },
      },
      deferPendingFirstInputCommitUntilRuntimeReady: true,
    }
    const deps = {
      setupOfflineReconnectionFn: () => ({ session, reconnectionHandle: null, isOffline: false }),
      primeAgentStateForUiFn: () => {},
      reportSessionToDaemonIfRunningFn: async () => {},
      persistTerminalAttachmentInfoIfNeededFn: async () => {},
      sendTerminalFallbackMessageIfNeededFn: () => {},
    }

    try {
      const startup = await initializeBackendRunSession(options, deps)
      const commit = startup.commitPendingFirstInputAfterRuntimeReady!
      const first = commit()
      expect(commit()).toBe(first)
      await expect(first).rejects.toThrow('temporary Pending failure')
      expect(process.env.HAPPIER_DAEMON_PENDING_FIRST_INPUT).toBeDefined()

      await expect(commit()).resolves.toBeUndefined()

      expect(enqueueSessionUserMessage).toHaveBeenCalledTimes(2)
      expect(enqueueSessionUserMessage.mock.calls[0]?.[0]).toEqual(enqueueSessionUserMessage.mock.calls[1]?.[0])
      expect(process.env.HAPPIER_DAEMON_PENDING_FIRST_INPUT).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('keeps deferred first input pending offline and only delivers it to the reconnected session', async () => {
    const { firstInput, enqueueOffline, swapSession, commit } = await startOfflineWithFirstInput()
    const enqueueOnline = vi.fn(async () => undefined)
    const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })
    const signal = new AbortController().signal

    await expect(commit(signal)).resolves.toBeUndefined()
    expect(enqueueOffline).not.toHaveBeenCalled()
    expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeDefined()

    await swapSession(onlineSession)
    await expect(commit(signal)).resolves.toBeUndefined()
    expect(enqueueOnline).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...firstInput, firstInput: { signal } }))
    expect(enqueueOffline).not.toHaveBeenCalled()
    expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined()
  })

  it('can retry the same deferred first input after a failed swap enqueue', async () => {
    const { firstInput, enqueueOffline, swapSession, commit } = await startOfflineWithFirstInput()
    const enqueueOnline = vi.fn<ApiSessionClient['enqueueSessionUserMessage']>()
      .mockRejectedValueOnce(new Error('temporary Pending failure'))
      .mockResolvedValueOnce(undefined)
    const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })
    const signal = new AbortController().signal

    await commit(signal)
    await expect(swapSession(onlineSession)).resolves.toBeUndefined()
    expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeDefined()
    await expect(commit(signal)).resolves.toBeUndefined()

    expect(enqueueOnline.mock.calls).toEqual([
      [expect.objectContaining(firstInput)],
      [expect.objectContaining(firstInput)],
    ])
    expect(enqueueOnline.mock.calls[1]?.[0].firstInput?.signal).toBe(signal)
    expect(enqueueOffline).not.toHaveBeenCalled()
    expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined()
  })

  it('completes the skipped reconnect startup once after a later successful admission', async () => {
    const { swapSession, commit, reportToDaemon } = await startOfflineWithFirstInput()
    const enqueueOnline = vi.fn<ApiSessionClient['enqueueSessionUserMessage']>()
      .mockRejectedValueOnce(new Error('temporary Pending failure'))
      .mockResolvedValueOnce(undefined)
    const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })

    await commit()
    await swapSession(onlineSession)
    expect(reportToDaemon).not.toHaveBeenCalled()

    await commit(new AbortController().signal)
    await commit(new AbortController().signal)

    expect(reportToDaemon).toHaveBeenCalledTimes(1)
    expect(reportToDaemon.mock.calls[0]?.[0]).toMatchObject({ sessionId: 'real-session' })
  })

  it.each(['before reconnect', 'during admission'] as const)(
    'finishes reconnect startup when the first input is stopped %s',
    async (when) => {
      const { swapSession, commit, reportToDaemon } = await startOfflineWithFirstInput()
      const runtime = new AbortController()
      const stop = new AbortController()
      const enqueueOnline = vi.fn<ApiSessionClient['enqueueSessionUserMessage']>(async ({ firstInput }) => {
        if (when === 'during admission') stop.abort()
        firstInput?.signal?.throwIfAborted()
      })
      const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })

      await commit(runtime.signal, { stopSignal: stop.signal })
      if (when === 'before reconnect') stop.abort()
      await swapSession(onlineSession)

      expect(reportToDaemon).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'real-session' }), undefined)
      expect(enqueueOnline).toHaveBeenCalledTimes(when === 'before reconnect' ? 0 : 1)
      expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeDefined()
    },
  )

  it('does not finish reconnect startup when the runner is shutting down', async () => {
    const { swapSession, commit, reportToDaemon } = await startOfflineWithFirstInput()
    const runtime = new AbortController()
    const stop = new AbortController()
    const enqueueOnline = vi.fn(async () => undefined)
    const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })

    await commit(runtime.signal, { stopSignal: stop.signal })
    stop.abort()
    runtime.abort()
    await swapSession(onlineSession)

    expect(reportToDaemon).not.toHaveBeenCalled()
    expect(enqueueOnline).not.toHaveBeenCalled()
  })

  it('keeps a deferred admission successful when the completed startup fails', async () => {
    const { swapSession, commit, reportToDaemon } = await startOfflineWithFirstInput()
    reportToDaemon.mockRejectedValueOnce(new Error('daemon report failed'))
    const enqueueOnline = vi.fn<ApiSessionClient['enqueueSessionUserMessage']>()
      .mockRejectedValueOnce(new Error('temporary Pending failure'))
      .mockResolvedValueOnce(undefined)
    const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })

    await commit()
    await swapSession(onlineSession)
    await expect(commit(new AbortController().signal)).resolves.toBeUndefined()

    expect(reportToDaemon).toHaveBeenCalledTimes(1)
    expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined()
  })

  it('waits for runtime readiness after reconnecting and shares one enqueue', async () => {
    const { firstInput, enqueueOffline, swapSession, commit } = await startOfflineWithFirstInput()
    const enqueueStarted = createDeferred()
    const acknowledgeEnqueue = createDeferred()
    const enqueueOnline = vi.fn(() => {
      enqueueStarted.resolve()
      return acknowledgeEnqueue.promise
    })
    const onlineSession = createSessionStub({ sessionId: 'real-session', enqueueSessionUserMessage: enqueueOnline })

    const swap = Promise.resolve(swapSession(onlineSession))
    const swapOutcome = await Promise.race([
      enqueueStarted.promise.then(() => 'enqueue started'),
      swap.then(() => 'swap finished'),
    ])
    if (swapOutcome === 'enqueue started') acknowledgeEnqueue.resolve()
    expect(swapOutcome).toBe('swap finished')
    const signal = new AbortController().signal
    const runtimeReady = commit(signal)
    expect(commit(signal)).toBe(runtimeReady)
    acknowledgeEnqueue.resolve()
    await Promise.all([swap, runtimeReady])

    expect(enqueueOnline).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...firstInput, firstInput: { signal } }))
    expect(enqueueOffline).not.toHaveBeenCalled()
    expect(process.env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined()
  })

  it('notifies providers after a new session is reported to the daemon', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub()
    const events: string[] = []

    const api = {
      getOrCreateSession: async () => createSessionResponse('new-session-reported', metadata, state),
      sessionSyncClient: () => session,
    }

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-new-session-reported',
        metadata,
        state,
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onDaemonSessionReported: async ({ sessionId }) => {
          events.push(`provider:${sessionId}`)
        },
      },
      {
        setupOfflineReconnectionFn: () => ({
          session,
          reconnectionHandle: null,
          isOffline: false,
        }),
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async (_opts, deps) => {
          events.push('daemon-report')
          await deps?.onReported?.({ sessionId: 'new-session-reported' })
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(events).toEqual(['daemon-report', 'provider:new-session-reported'])
  })

  it('throws when a new session cannot be created and offline stubs are not allowed', async () => {
    const metadata = {} as Metadata
    const state = { controlledByUser: false } as AgentState
    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => createSessionStub(),
    }

    await expect(
      initializeBackendRunSession({
        api,
        sessionTag: 'tag-5',
        metadata,
        state,
        uiLogPrefix: '[Kimi]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      }),
    ).rejects.toThrow('Failed to create session')
  })

  it('applies startup side effects in persist-first order when requested', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    const events: string[] = []

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-6',
        metadata,
        state,
        existingSessionId: 'session-order',
        uiLogPrefix: '[Gemini]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        startupSideEffectsOrder: 'persist-first',
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse('session-order', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        primeAgentStateForUiFn: () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('fallback')
        },
        reportSessionToDaemonIfRunningFn: async () => {
          events.push('report')
        },
      },
    )

    expect(events).toEqual(['persist', 'fallback', 'report'])
  })

  it('does not block existing-session attach completion on daemon report retries', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'terminal' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => session,
    }

    const events: string[] = []
    let releaseDaemonReport!: () => void
    const daemonReportBlocked = new Promise<void>((resolve) => {
      releaseDaemonReport = resolve
    })
    let daemonReportFinishedResolve!: () => void
    const daemonReportFinished = new Promise<void>((resolve) => {
      daemonReportFinishedResolve = resolve
    })

    let settled = false

    const initializePromise = initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-attach-daemon-report',
        metadata,
        state,
        existingSessionId: 'session-attach-daemon-report',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        startupSideEffectsOrder: 'persist-first',
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-attach-daemon-report', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        primeAgentStateForUiFn: () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('fallback')
        },
        reportSessionToDaemonIfRunningFn: async () => {
          events.push('report-start')
          await daemonReportBlocked
          events.push('report-end')
          daemonReportFinishedResolve()
        },
      },
    ).then((result) => {
      settled = true
      events.push('initialized')
      return result
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(settled).toBe(true)
    expect(events).toEqual(['persist', 'fallback', 'report-start', 'initialized'])

    releaseDaemonReport()
    await daemonReportFinished
    await initializePromise

    expect(events).toEqual(['persist', 'fallback', 'report-start', 'initialized', 'report-end'])
  })

  it('does not block fresh terminal-started session initialization on daemon report retries', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'terminal' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub()

    const api = {
      getOrCreateSession: async () => createSessionResponse('fresh-terminal-daemon-report', metadata, state),
      sessionSyncClient: () => session,
    }

    const events: string[] = []
    const daemonReportBlocked = createDeferred<void>()
    const daemonReportFinished = createDeferred<void>()
    let settled = false

    const initializePromise = initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-fresh-terminal-daemon-report',
        metadata,
        state,
        uiLogPrefix: '[Pi]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        setupOfflineReconnectionFn: () => ({
          session,
          reconnectionHandle: null,
          isOffline: false,
        }),
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async () => {
          events.push('report-start')
          await daemonReportBlocked.promise
          events.push('report-end')
          daemonReportFinished.resolve()
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('fallback')
        },
      },
    ).then((result) => {
      settled = true
      events.push('initialized')
      return result
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(settled).toBe(true)
    expect(events).toEqual(['report-start', 'persist', 'fallback', 'initialized'])

    daemonReportBlocked.resolve()
    await daemonReportFinished.promise
    const result = await initializePromise

    expect(result.reportedSessionId).toBe('fresh-terminal-daemon-report')
    expect(events).toEqual(['report-start', 'persist', 'fallback', 'initialized', 'report-end'])
  })

  it('awaits daemon report before resolving fresh daemon-started session initialization', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub()

    const api = {
      getOrCreateSession: async () => createSessionResponse('fresh-daemon-started-report', metadata, state),
      sessionSyncClient: () => session,
    }

    const events: string[] = []
    const daemonReportBlocked = createDeferred<void>()
    let settled = false

    const initializePromise = initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-fresh-daemon-started-report',
        metadata,
        state,
        uiLogPrefix: '[Pi]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        setupOfflineReconnectionFn: () => ({
          session,
          reconnectionHandle: null,
          isOffline: false,
        }),
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async () => {
          events.push('report-start')
          await daemonReportBlocked.promise
          events.push('report-end')
        },
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('fallback')
        },
      },
    ).then((result) => {
      settled = true
      events.push('initialized')
      return result
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(settled).toBe(false)
    expect(events).toEqual(['report-start'])

    daemonReportBlocked.resolve()
    const result = await initializePromise

    expect(settled).toBe(true)
    expect(result.reportedSessionId).toBe('fresh-daemon-started-report')
    expect(events).toEqual(['report-start', 'report-end', 'persist', 'fallback', 'initialized'])
  })

  it('runs startup side effects after offline reconnection swaps in a real session', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'terminal' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const offlineSession = createSessionStub({ sessionId: 'offline-tag' })
    const realSession = createSessionStub({ sessionId: 'real-session' })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => offlineSession,
    }

    const daemonReports: string[] = []
    const persisted: string[] = []
    let fallbackCount = 0
    const primed: string[] = []
    let capturedSwap: ((next: ApiSessionClient) => void) | undefined
    let userOnSwapCount = 0

    const result = await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-offline',
        metadata,
        state,
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        allowOfflineStub: true,
        onSessionSwap: async () => {
          userOnSwapCount += 1
          throw new Error('user onSessionSwap failed')
        },
      },
      {
        setupOfflineReconnectionFn: (opts) => {
          capturedSwap = opts.onSessionSwap
          return {
            session: offlineSession,
            reconnectionHandle: { cancel: () => {}, getSession: () => null, isReconnected: () => false },
            isOffline: true,
          }
        },
        primeAgentStateForUiFn: (session) => {
          primed.push(session.sessionId)
        },
        reportSessionToDaemonIfRunningFn: async (opts) => {
          daemonReports.push(opts.sessionId)
        },
        persistTerminalAttachmentInfoIfNeededFn: async (opts) => {
          persisted.push(opts.sessionId)
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          fallbackCount += 1
        },
      },
    )

    expect(result.attachedToExistingSession).toBe(false)
    expect(result.reportedSessionId).toBeNull()
    expect(result.session.sessionId).toBe('offline-tag')
    expect(primed).toEqual(['offline-tag'])
    expect(daemonReports).toEqual([])
    expect(persisted).toEqual([])
    expect(fallbackCount).toBe(0)

    if (typeof capturedSwap !== 'function') {
      throw new Error('Expected setupOfflineReconnection to provide an onSessionSwap callback')
    }

    const onUnhandled = vi.fn()
    process.on('unhandledRejection', onUnhandled)
    try {
      capturedSwap(realSession)

      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(onUnhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }

    expect(userOnSwapCount).toBe(1)
    expect(primed).toEqual(['offline-tag', 'real-session'])
    expect(daemonReports).toEqual(['real-session'])
    expect(persisted).toEqual(['real-session'])
    expect(fallbackCount).toBe(1)
  })

  it('passes offline notify messages through setupOfflineReconnection when provided', async () => {
    const metadata = { startedBy: 'terminal' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const offlineSession = createSessionStub({ sessionId: 'offline-tag' })

    const api = {
      getOrCreateSession: async () => null,
      sessionSyncClient: () => offlineSession,
    }

    const notifications: string[] = []

    await initializeBackendRunSession(
      {
        api,
        sessionTag: 'tag-offline-notify',
        metadata,
        state,
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        allowOfflineStub: true,
        offlineNotify: (message: string) => notifications.push(message),
      },
      {
        setupOfflineReconnectionFn: (opts) => {
          opts.onNotify?.('hello')
          return {
            session: offlineSession,
            reconnectionHandle: { cancel: () => {}, getSession: () => null, isReconnected: () => false },
            isOffline: true,
          }
        },
        primeAgentStateForUiFn: () => {},
        reportSessionToDaemonIfRunningFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(notifications).toEqual(['hello'])
  })

  it('prepares and seals the target runtime Activity owner before attaching a session client', async () => {
    const metadata = {} as Metadata
    const state = { controlledByUser: false } as AgentState
    const events: string[] = []
    const published: unknown[] = []
    const publisher: SessionRuntimeActivitySnapshotPublisher = {
      publish: vi.fn(async (snapshot) => {
        events.push('publish')
        published.push(snapshot)
      }),
      close: vi.fn(async () => {}),
    }
    const session = createSessionStub({ sessionId: 'session-existing' })

    const result = await initializeBackendRunSession({
      api: {
        getOrCreateSession: async () => null,
        sessionSyncClient: () => {
          events.push('session-client')
          return session
        },
      },
      sessionTag: 'tag-target-owner',
      metadata,
      state,
      existingSessionId: 'session-existing',
      uiLogPrefix: '[test]',
      startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
      runtimeActivityPreparation: {
        runtimeActivityApplicability: 'supported',
        configureAgentRuntime: async (contributor) => {
          events.push('configure')
          await contributor.report({
            state: 'active',
            activeCount: 2,
          }, 'initial-provider-baseline')
        },
        resolvePublisher: () => publisher,
      },
    }, {
      createSessionRuntimeActivityFn: createSessionRuntimeActivity,
      createBaseSessionForAttachFn: async () => createSessionResponse('session-existing', metadata, state),
      primeAgentStateForUiFn: () => {},
      reportSessionToDaemonIfRunningFn: async () => {},
      persistTerminalAttachmentInfoIfNeededFn: async () => {},
      sendTerminalFallbackMessageIfNeededFn: () => {},
    })

    expect(events.slice(0, 3)).toEqual(['configure', 'session-client', 'publish'])
    expect(published).toEqual([{
      state: 'active',
      activeCount: 2,
    }])

    await result.disposeRuntimeActivity?.()
    expect(publisher.close).toHaveBeenCalledTimes(1)
  })

  it('retains one current-runtime Activity owner across transport rebinds even when the server session id changes', async () => {
    const metadata = {} as Metadata
    const state = { controlledByUser: false } as AgentState
    const offlineSession = createSessionStub({ sessionId: 'offline-tag' })
    const firstSession = createSessionStub({ sessionId: 'session-one' })
    const replacementSession = createSessionStub({ sessionId: 'session-one' })
    const differentSession = createSessionStub({ sessionId: 'session-two' })
    const events: string[] = []
    const makePublisher = (label: string): SessionRuntimeActivitySnapshotPublisher => ({
      publish: vi.fn(async (snapshot) => {
        events.push(`${label}:publish:${snapshot.state}:${snapshot.activeCount}`)
      }),
      close: vi.fn(async () => {
        events.push(`${label}:close`)
      }),
    })
    const firstPublisher = makePublisher('first')
    const replacementPublisher = makePublisher('replacement')
    const differentPublisher = makePublisher('different')
    const publishers = new Map<ApiSessionClient, SessionRuntimeActivitySnapshotPublisher>([
      [firstSession, firstPublisher],
      [replacementSession, replacementPublisher],
      [differentSession, differentPublisher],
    ])
    let capturedSwap: ((session: ApiSessionClient) => void | Promise<void>) | undefined
    let creationCount = 0
    let configurationCount = 0

    const result = await initializeBackendRunSession({
      api: {
        getOrCreateSession: async () => null,
        sessionSyncClient: () => offlineSession,
      },
      sessionTag: 'tag-offline-target-owner',
      metadata,
      state,
      uiLogPrefix: '[test]',
      allowOfflineStub: true,
      startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
      runtimeActivityPreparation: {
        runtimeActivityApplicability: 'supported',
        configureAgentRuntime: async (contributor) => {
          configurationCount += 1
          await contributor.report({
            state: 'active',
            activeCount: configurationCount,
          }, 'initial-workflow-baseline')
        },
        resolvePublisher: (session) => publishers.get(session) ?? null,
      },
      onSessionSwap: (session) => {
        events.push(`hook:${session.sessionId}`)
      },
    }, {
      createSessionRuntimeActivityFn: (applicability) => {
        creationCount += 1
        return createSessionRuntimeActivity(applicability)
      },
      setupOfflineReconnectionFn: (options) => {
        capturedSwap = options.onSessionSwap
        return {
          session: offlineSession,
          reconnectionHandle: { cancel: () => {}, getSession: () => null, isReconnected: () => false },
          isOffline: true,
        }
      },
      primeAgentStateForUiFn: () => {},
      reportSessionToDaemonIfRunningFn: async () => {},
      persistTerminalAttachmentInfoIfNeededFn: async () => {},
      sendTerminalFallbackMessageIfNeededFn: () => {},
    })

    if (!capturedSwap) throw new Error('Expected an offline session-swap callback')
    expect(creationCount).toBe(1)

    await capturedSwap(firstSession)
    expect(creationCount).toBe(1)
    expect(events.slice(0, 2)).toEqual(['first:publish:active:1', 'hook:session-one'])

    await capturedSwap(replacementSession)
    expect(creationCount).toBe(1)
    expect(events.slice(2, 5)).toEqual([
      'first:close',
      'replacement:publish:active:1',
      'hook:session-one',
    ])

    await capturedSwap(differentSession)
    expect(creationCount).toBe(1)
    expect(configurationCount).toBe(1)
    expect(events.slice(5, 8)).toEqual([
      'replacement:close',
      'different:publish:active:1',
      'hook:session-two',
    ])

    await result.disposeRuntimeActivity?.()
    expect(differentPublisher.close).toHaveBeenCalledTimes(1)
  })

  it('disposes a prepared target Activity owner when initialization fails', async () => {
    const metadata = {} as Metadata
    const state = { controlledByUser: false } as AgentState
    const contributors: SessionRuntimeActivityContributionHandle[] = []

    await expect(initializeBackendRunSession({
      api: {
        getOrCreateSession: async () => {
          throw new Error('session creation failed')
        },
        sessionSyncClient: () => createSessionStub(),
      },
      sessionTag: 'tag-target-owner-failure',
      metadata,
      state,
      uiLogPrefix: '[test]',
      startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
      runtimeActivityPreparation: {
        runtimeActivityApplicability: 'supported',
        configureAgentRuntime: (contributionHandle) => {
          contributors.push(contributionHandle)
        },
        resolvePublisher: () => null,
      },
    }, {
      createSessionRuntimeActivityFn: createSessionRuntimeActivity,
    })).rejects.toThrow('session creation failed')

    const configuredContributor = contributors[0]
    if (!configuredContributor) throw new Error('Expected a configured contributor')
    expect(() => configuredContributor.report({
      state: 'idle',
      activeCount: 0,
    }, 'after-failure')).toThrow('disposed')
  })
})
