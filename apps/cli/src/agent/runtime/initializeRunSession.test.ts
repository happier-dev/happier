import { describe, expect, it, vi } from 'vitest'
import * as tmp from 'tmp'
import { configuration } from '@/configuration'
import { readTerminalHostAttachmentState, readTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo'
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures'
import { createTestMetadata } from '@/testkit/backends/sessionMetadata'
import * as daemonControl from '@/daemon/controlClient'
import { createDeferredStartupBootstrap } from '@/agent/runtime/startup/createDeferredStartupBootstrap'

import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession'
import type { ApiSessionClient } from '@/api/session/sessionClient'
import type { AgentState, Metadata, Session } from '@/api/types'
import { readSessionRunnerLockStatus, withSessionRunnerOwnership } from '@/daemon/sessionRunnerLock'
import { isSessionRunnerActive, probeSessionRunnerServiceability, resolveSessionRunnerResumeDecision } from '@/daemon/sessions/isSessionRunnerActive'
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories'

function createSessionStub(overrides: Partial<ApiSessionClient> = {}): ApiSessionClient {
  return {
    ensureMetadataSnapshot: async () => null,
    getMetadataSnapshot: () => ({} as Metadata),
    waitForMetadataUpdate: async () => false,
    canWriteOwnerMetadata: () => true,
    readGitIdentityKey: () => undefined,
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

function committedBirth(existingSessionId: string, metadata: Metadata, agentState: AgentState & Record<string, unknown>, disposition: 'created' | 'rejoined' = 'created') {
  return {
    existingSessionId,
    requireDaemonAckOnAttach: true,
    sessionAttachSecret: {
      encryptionMode: 'plain' as const,
      snapshot: {
        metadata,
        metadataVersion: 0,
        agentState,
        agentStateVersion: 0,
        sessionCreationOutcome: { disposition, organizationPlacement: { folderId: null, tagIds: [] } },
      },
    },
  }
}

describe('initialize run session', () => {
  it.each(['direct', 'deferred'] as const)('binds the admitted managed directory before attaching the %s Session client', async startup => {
    const dir = tmp.dirSync({ unsafeCleanup: true })
    const sessionId = `managed-bot-${startup}`
    const managed = createManagedSessionDirectories({ activeServerDir: dir.name }).prepareForCreation({ sessionCreationTag: sessionId })
    const metadata = createTestMetadata({ path: managed.directory, startedBy: 'daemon' })
    const storedMetadata = { ...metadata, path: '' }
    const state = { controlledByUser: false }
    const session = createMutableApiSessionClientFixture({ sessionId, metadata: storedMetadata })
    const report = vi.spyOn(daemonControl, 'notifyDaemonSessionStarted').mockResolvedValue({ status: 'ok' })
    const sessionSyncClient = vi.fn<Parameters<typeof initializeBackendRunSession>[0]['api']['sessionSyncClient']>(() => session)
    const api = { sessionSyncClient, push: () => null }
    const credentials = { token: 'fixture-token', encryption: null }
    const startupMetadataOverrides = { permissionModeOverride: { mode: 'default' as const, updatedAt: 1 } }
    const attach = { existingSessionId: sessionId, sessionAttachSecret: { encryptionMode: 'plain' as const,
      snapshot: { metadata: storedMetadata, metadataVersion: 1, agentState: state, agentStateVersion: 1 } } }
    let deferred: Awaited<ReturnType<typeof createDeferredStartupBootstrap>> | undefined
    try {
      await withSessionRunnerOwnership(async () => {
        if (startup === 'direct') {
          await initializeBackendRunSession({ ...attach, api, metadata, state,
            uiLogPrefix: '[Test]', startupMetadataOverrides })
        } else {
          deferred = await createDeferredStartupBootstrap({ ...attach, credentials, startedBy: 'daemon',
            initialMachineId: 'machine', machineMetadata: { host: 'test', platform: 'linux', happyCliVersion: 'test',
              homeDir: dir.name, happyHomeDir: dir.name, happyLibDir: dir.name },
            initialMetadata: metadata, createInitializedSessionMetadata: () => ({ metadata, state }),
            uiLogPrefix: '[Test]', startupMetadataOverrides,
            initializeBackendApiContext: async () => ({ api, machineId: 'machine' }),
          })
          await deferred.start?.()
        }
        expect(sessionSyncClient).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ path: '' }) }),
          expect.objectContaining({ workingDirectory: managed.directory }))
      })
    } finally {
      await deferred?.cleanup?.()
      await session.close()
      report.mockRestore()
      dir.removeCallback()
    }
  })

  it.each([
    ['direct', 'runtime'], ['deferred', 'runtime'],
    ['direct', 'startup'], ['deferred', 'startup'],
  ] as const)('keeps terminal startup effects with their selected owner through %s startup (%s)', async (startup, terminalHostOwner) => {
    const dir = tmp.dirSync({ unsafeCleanup: true })
    const home = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!
    Object.defineProperty(configuration, 'happyHomeDir', { ...home, value: dir.name })
    const sessionId = `terminal-owner-${startup}-${terminalHostOwner}`
    const metadata = createTestMetadata({ path: dir.name, startedBy: 'daemon',
      terminal: { mode: 'plain', requested: 'tmux', ...(terminalHostOwner === 'startup' ? { fallbackReason: 'tmux unavailable' } : {}) } })
    const events: Array<Parameters<ApiSessionClient['enqueueSessionEventCommitted']>[0]> = []
    const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
      enqueueSessionEventCommitted: async event => { events.push(event); return { persisted: true, delivered: false } },
    } })
    // The daemon IPC and Session API are genuine process/transport boundaries.
    const report = vi.spyOn(daemonControl, 'notifyDaemonSessionStarted').mockResolvedValue({ status: 'ok' })
    const api = {
      sessionSyncClient: () => session,
      push: () => null,
    }
    let deferred: Awaited<ReturnType<typeof createDeferredStartupBootstrap>> | undefined
    try {
      await withSessionRunnerOwnership(async () => {
        if (startup === 'direct') {
          await initializeBackendRunSession({ ...committedBirth(sessionId, metadata, { controlledByUser: false }), api, metadata,
            state: { controlledByUser: false }, uiLogPrefix: '[Test]', ...(terminalHostOwner === 'runtime' ? { terminalHostOwner } : {}),
            startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
          })
        } else {
          deferred = await createDeferredStartupBootstrap({
            credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            startedBy: 'daemon', initialMachineId: 'machine',
            machineMetadata: { host: 'test', platform: 'linux', happyCliVersion: 'test', homeDir: dir.name,
              happyHomeDir: dir.name, happyLibDir: dir.name },
            ...committedBirth(sessionId, metadata, { controlledByUser: false }), initialMetadata: metadata, ...(terminalHostOwner === 'runtime' ? { terminalHostOwner } : {}),
            createInitializedSessionMetadata: () => ({ metadata, state: { controlledByUser: false } }),
            uiLogPrefix: '[Test]', startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
            initializeBackendApiContext: async () => ({ api, machineId: 'machine' }),
          })
          await deferred.start?.()
        }
        const fallbackMessages = events.filter(event => event.type === 'message' && /tmux/i.test(event.message))
        expect(fallbackMessages).toHaveLength(terminalHostOwner === 'runtime' ? 0 : 1)
        const attachment = await readTerminalAttachmentInfo({ happyHomeDir: dir.name, sessionId })
        if (terminalHostOwner === 'runtime') expect(attachment).toBeNull()
        else expect(attachment).not.toBeNull()
        expect(report).toHaveBeenCalledWith(sessionId, expect.objectContaining({ startedBy: 'daemon' }), expect.any(Object))
      })
    } finally {
      await deferred?.cleanup?.()
      await session.close()
      report.mockRestore()
      Object.defineProperty(configuration, 'happyHomeDir', home)
      dir.removeCallback()
    }
  })

  it('owns the fresh Session before its realtime client and releases ownership after startup fails', async () => {
    const dir = tmp.dirSync({ unsafeCleanup: true })
    const home = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!
    Object.defineProperty(configuration, 'happyHomeDir', { ...home, value: dir.name })
    const sessionId = 'fresh-bootstrap-before-webhook'
    const metadata = { path: '/workspace', host: 'test', startedBy: 'daemon' } as Metadata
    const state: AgentState = { controlledByUser: false }
    let lockAtClientBoundary: Awaited<ReturnType<typeof readSessionRunnerLockStatus>> | null = null
    let clientReached = false
    try {
      await expect(withSessionRunnerOwnership(async () => {
        await initializeBackendRunSession({
          api: {
            sessionSyncClient: () => {
              clientReached = true
              throw new Error('client-construction-failed')
            },
          },
          ...committedBirth(sessionId, metadata, state), metadata, state, uiLogPrefix: '[Test]',
          startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
        }).catch(async (error: unknown) => {
          lockAtClientBoundary = await readSessionRunnerLockStatus({ sessionId })
          expect(await isSessionRunnerActive({ sessionId, trackedSessions: [] })).toBe(true)
          const probe = await probeSessionRunnerServiceability({
            sessionId, trackedSessions: [],
            probeCapability: async () => ({ state: 'recoverable_unservable', reason: 'rpc_method_unavailable' }),
          })
          expect(resolveSessionRunnerResumeDecision(probe)).toEqual({ action: 'wait_for_exit', reason: 'rpc_method_unavailable' })
          throw error
        })
      })).rejects.toThrow('client-construction-failed')
      expect(clientReached).toBe(true)
      expect(lockAtClientBoundary).toMatchObject({ ok: true, lock: { sessionId, pid: process.pid } })
      await expect(readSessionRunnerLockStatus({ sessionId })).resolves.toEqual({ ok: false, reason: 'not_found' })
    } finally {
      Object.defineProperty(configuration, 'happyHomeDir', home)
      dir.removeCallback()
    }
  })

  it.each([
    ['report-first', 'terminal'],
    ['persist-first', 'terminal'],
    ['report-first', 'daemon'],
    ['persist-first', 'daemon'],
  ] as const)('persists exact Herdr ownership for %s startup from %s', async (startupSideEffectsOrder, startedBy) => {
    const dir = tmp.dirSync({ unsafeCleanup: true })
    const home = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!
    Object.defineProperty(configuration, 'happyHomeDir', { ...home, value: dir.name })
    const metadata = {
      startedBy,
      terminal: {
        mode: 'herdr',
        herdr: { sessionName: 'work', socketPath: '/tmp/work.sock', terminalId: 'term_42', paneId: 'w1:p2' },
        controlServiceabilityV1: { v: 1, attachmentId: 'attachment-current', state: 'servable', observedAt: 1 },
      },
    } as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub()
    try {
      await initializeBackendRunSession({
        api: {
          sessionSyncClient: () => session,
        },
        ...committedBirth('current-terminal', metadata, state),
        metadata,
        state,
        uiLogPrefix: '[Test]',
        startupSideEffectsOrder,
        startupMetadataOverrides: { permissionModeOverride: { mode: 'default', updatedAt: 1 } },
      }, {
        reportSessionToDaemonIfRunningFn: async () => {},
      })
      expect(await readTerminalHostAttachmentState({ happyHomeDir: dir.name, sessionId: 'current-terminal' })).toMatchObject({
        status: 'present',
        info: {
          version: startedBy === 'terminal' ? 3 : 2,
          ...(startedBy === 'terminal' ? { lifecycle: 'borrowed' } : {}),
          attachmentId: 'attachment-current',
          handle: { kind: 'herdr', terminalId: 'term_42' },
        },
      })
    } finally {
      Object.defineProperty(configuration, 'happyHomeDir', home)
      dir.removeCallback()
    }
  })

  it('closes the acquired session once when cancellation wins during startup effects', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const controller = new AbortController()
    let reportStarted!: () => void
    const reportStartedPromise = new Promise<void>((resolve) => {
      reportStarted = resolve
    })
    let releaseReport!: () => void
    const reportGate = new Promise<void>((resolve) => {
      releaseReport = resolve
    })
    const sessionClose = vi.fn(async () => undefined)
    const session = createSessionStub({ close: sessionClose })
    const persistTerminalAttachmentInfoIfNeededFn = vi.fn(async () => undefined)
    const sendTerminalFallbackMessageIfNeededFn = vi.fn()

    const initializing = initializeBackendRunSession(
      {
        api: {
          sessionSyncClient: () => session,
        },
        ...committedBirth('session-acquired', metadata, state),
        metadata,
        state,
        uiLogPrefix: '[Test]',
        signal: controller.signal,
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        reportSessionToDaemonIfRunningFn: async () => {
          reportStarted()
          await reportGate
        },
        persistTerminalAttachmentInfoIfNeededFn,
        sendTerminalFallbackMessageIfNeededFn,
      },
    )
    await reportStartedPromise
    controller.abort('carrier retired')
    releaseReport()

    await expect(initializing).rejects.toBe('carrier retired')
    expect(sessionClose).toHaveBeenCalledOnce()
    expect(persistTerminalAttachmentInfoIfNeededFn).not.toHaveBeenCalled()
    expect(sendTerminalFallbackMessageIfNeededFn).not.toHaveBeenCalled()
  })

  it('fences an already-cancelled attach before metadata loading', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const controller = new AbortController()
    controller.abort('carrier retired')
    const createBaseSessionForAttachFn = vi.fn(async () =>
      createSessionResponse('attach-session', metadata, state),
    )
    const ensureMetadataSnapshot = vi.fn(async () => ({} as Metadata))
    const session = createSessionStub({ ensureMetadataSnapshot })

    await expect(initializeBackendRunSession(
      {
        api: {
          sessionSyncClient: () => session,
        },

        metadata,
        state,
        existingSessionId: 'attach-session',
        uiLogPrefix: '[Test]',
        signal: controller.signal,
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      { createBaseSessionForAttachFn },
    )).rejects.toBe('carrier retired')

    expect(createBaseSessionForAttachFn).not.toHaveBeenCalled()
    expect(ensureMetadataSnapshot).not.toHaveBeenCalled()
  })

  it('stops attach metadata retries and readiness after cancellation during the first update', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const controller = new AbortController()
    let firstUpdateStarted!: () => void
    const firstUpdateStartedPromise = new Promise<void>((resolve) => {
      firstUpdateStarted = resolve
    })
    let releaseFirstUpdate!: () => void
    const firstUpdateGate = new Promise<void>((resolve) => {
      releaseFirstUpdate = resolve
    })
    const applyStartupMetadataUpdateToSessionFn = vi.fn(async () => {
      firstUpdateStarted()
      await firstUpdateGate
    })
    const onAttachMetadataSnapshotReady = vi.fn(async () => undefined)
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
      getMetadataSnapshot: () => ({ path: '/tmp/stale' } as unknown as Metadata),
      close: vi.fn(async () => undefined),
    })

    const initializing = initializeBackendRunSession(
      {
        api: {
          sessionSyncClient: () => session,
        },

        metadata,
        state,
        existingSessionId: 'attach-session',
        uiLogPrefix: '[Test]',
        signal: controller.signal,
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        onAttachMetadataSnapshotReady,
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('attach-session', metadata, state),
        applyStartupMetadataUpdateToSessionFn,
        reportSessionToDaemonIfRunningFn: vi.fn(async () => undefined),
        persistTerminalAttachmentInfoIfNeededFn: vi.fn(async () => undefined),
        sendTerminalFallbackMessageIfNeededFn: vi.fn(),
      },
    )
    await firstUpdateStartedPromise
    controller.abort('carrier retired')
    releaseFirstUpdate()

    await expect(initializing).rejects.toBe('carrier retired')
    expect(applyStartupMetadataUpdateToSessionFn).toHaveBeenCalledOnce()
    expect(onAttachMetadataSnapshotReady).not.toHaveBeenCalled()
  })

  it('attaches to an existing session, applies startup metadata update, and runs startup side effects', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
      sessionSyncClient: () => session,
    }

    const startupUpdates: Array<{ mode: 'attach' | 'start' | undefined }> = []
    const daemonReports: string[] = []
    const persisted: string[] = []
    let fallbackCount = 0

    const result = await initializeBackendRunSession(
      {
        api,

        metadata,
        state,
        existingSessionId: ' session-123 ',
        uiLogPrefix: '[Qwen]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        createBaseSessionForAttachFn: async () => createSessionResponse('session-123', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async (opts) => {
          startupUpdates.push({ mode: opts.mode })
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
    expect(result.reportedSessionId).toBe('session-123')
    expect(result.session).toBe(session)
    expect(startupUpdates).toEqual([{ mode: 'attach' }])
    expect(daemonReports).toEqual(['session-123'])
    expect(persisted).toEqual(['session-123'])
    expect(fallbackCount).toBe(1)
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
      sessionSyncClient: () => session,
    }

    let applyStartupCalls = 0
    const attachSnapshotErrors: unknown[] = []
    const attachSnapshotMissing: Array<unknown | null> = []

    const result = await initializeBackendRunSession(
      {
        api,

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

  it('still applies startup metadata update when a handoff attach snapshot is unavailable', async () => {
    const metadata = {
      path: '/srv/target-workspace',
      host: 'target-host',
      homeDir: '/Users/target',
      happyHomeDir: '/Users/target/.happier',
      machineId: 'machine_target',
    } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    let localMetadata = {
      path: '/srv/source-workspace',
      host: 'source-host',
      homeDir: '/Users/source',
      happyHomeDir: '/Users/source/.happier',
      machineId: 'machine_source',
    } as unknown as Metadata
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => {
        throw new Error('unavailable')
      },
      getMetadataSnapshot: () => localMetadata,
    })

    const api = {
      sessionSyncClient: () => session,
    }

    let applyStartupCalls = 0
    const attachSnapshotErrors: unknown[] = []
    const attachSnapshotMissing: Array<unknown | null> = []

    await initializeBackendRunSession(
      {
        api,

        metadata,
        state,
        existingSessionId: 'session-handoff-attach-snapshot-missing',
        uiLogPrefix: '[Claude]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
        onAttachMetadataSnapshotError: (error) => {
          attachSnapshotErrors.push(error)
        },
        onAttachMetadataSnapshotMissing: (error) => {
          attachSnapshotMissing.push(error)
        },
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-handoff-attach-snapshot-missing', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {
          applyStartupCalls += 1
          localMetadata = {
            ...localMetadata,
            ...metadata,
            lifecycleState: 'running',
          } as Metadata
        },
        reportSessionToDaemonIfRunningFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(applyStartupCalls).toBe(1)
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
      sessionSyncClient: () => session,
    }

    let reportedMetadata: Metadata | null = null

    await initializeBackendRunSession(
      {
        api,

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
    // The retained Session keeps its accepted workspace identity; the runner's local ids never replace it.
    expect((reportedMetadata as Record<string, unknown> | null)?.workspaceId).toBe('ws_authoritative')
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
      sessionSyncClient: () => session,
    }

    let reportedMetadata: Metadata | null = null

    await initializeBackendRunSession(
      {
        api,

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

  it('retries handoff attach startup metadata publication when the first update does not adopt runtime identity', async () => {
    const metadata = {
      path: '/srv/target-workspace',
      host: 'target-host',
      homeDir: '/Users/target',
      happyHomeDir: '/Users/target/.happier',
      machineId: 'machine_target',
      hostPid: 654,
    } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    let localMetadata = {
      path: '/srv/source-workspace',
      host: 'source-host',
      homeDir: '/Users/source',
      happyHomeDir: '/Users/source/.happier',
      machineId: 'machine_source',
      hostPid: 321,
    } as unknown as Metadata
    const waitForMetadataUpdate = vi.fn(async () => true)
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => localMetadata,
      getMetadataSnapshot: () => localMetadata,
      waitForMetadataUpdate,
    })

    const api = {
      sessionSyncClient: () => session,
    }

    let applyStartupCalls = 0

    await initializeBackendRunSession(
      {
        api,

        metadata,
        state,
        existingSessionId: 'session-handoff-attach-retry-runtime-identity',
        uiLogPrefix: '[Claude]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-handoff-attach-retry-runtime-identity', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {
          applyStartupCalls += 1
          if (applyStartupCalls >= 2) {
            localMetadata = {
              ...localMetadata,
              ...metadata,
              lifecycleState: 'running',
              lifecycleStateSince: 100,
            } as Metadata
          }
        },
        reportSessionToDaemonIfRunningFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
        nowFn: () => 100,
      },
    )

    expect(applyStartupCalls).toBe(2)
    expect(waitForMetadataUpdate).toHaveBeenCalledTimes(1)
    expect(localMetadata).toMatchObject({
      path: '/srv/target-workspace',
      host: 'target-host',
      homeDir: '/Users/target',
      happyHomeDir: '/Users/target/.happier',
      machineId: 'machine_target',
      hostPid: 654,
      lifecycleState: 'running',
      lifecycleStateSince: 100,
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
      sessionSyncClient: () => session,
    }

    await initializeBackendRunSession(
      {
        api,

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
      sessionSyncClient: () => session,
    }

    await initializeBackendRunSession(
      {
        api,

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
      'report-session',
      'persist-terminal',
      'send-fallback',
    ])
  })

  it('creates a new session and reports daemon startup side effects', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const initialSession = createSessionStub()

    const api = {
      sessionSyncClient: () => initialSession,
    }

    const daemonReports: Array<{ sessionId: string; requireDaemonAck?: boolean }> = []
    const persisted: string[] = []
    let fallbackCount = 0

    const result = await initializeBackendRunSession(
      {
        api,
        ...committedBirth('new-session', metadata, state),
        metadata,
        state,
        uiLogPrefix: '[OpenCode]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        reportSessionToDaemonIfRunningFn: async (opts) => {
          daemonReports.push({
            sessionId: opts.sessionId,
            ...(opts.requireDaemonAck ? { requireDaemonAck: true } : {}),
          })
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
    expect(daemonReports).toEqual([{ sessionId: 'new-session', requireDaemonAck: true }])
    expect(persisted).toEqual(['new-session'])
    expect(fallbackCount).toBe(1)
  })

  it('forwards the authoritative create-or-rejoin outcome to the daemon startup report', async () => {
    const metadata = { startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub()
    const reportSessionToDaemonIfRunningFn = vi.fn(async () => {})
    const created = Object.assign(
      createSessionResponse('session-create-outcome', metadata, state),
      {
        sessionCreationOutcome: {
          disposition: 'rejoined' as const,
          organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1'] },
        },
      },
    )

    await initializeBackendRunSession(
      {
        api: {
          sessionSyncClient: () => session,
        },
        existingSessionId: 'session-create-outcome',
        requireDaemonAckOnAttach: true,
        metadata,
        state,
        uiLogPrefix: '[Test]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        createBaseSessionForAttachFn: async () => created,
        applyStartupMetadataUpdateToSessionFn: async () => {},
        reportSessionToDaemonIfRunningFn,
        persistTerminalAttachmentInfoIfNeededFn: async () => {},
        sendTerminalFallbackMessageIfNeededFn: () => {},
      },
    )

    expect(reportSessionToDaemonIfRunningFn).toHaveBeenCalledWith({
      sessionId: 'session-create-outcome',
      metadata,
      sessionCreationOutcome: {
        disposition: 'rejoined',
        organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1'] },
      },
      requireDaemonAck: true,
    })
  })

  it('fails a daemon-started fresh session before terminal side effects when required acknowledgement is refused', async () => {
    const metadata = {
      terminal: { mode: 'tmux' },
      startedBy: 'daemon',
    } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const close = vi.fn(async () => undefined)
    const session = createSessionStub({ close })
    const requiredAckFailure =
      new Error('Daemon session readiness was not acknowledged')
    const persistTerminalAttachmentInfoIfNeededFn = vi.fn(async () => {})
    const sendTerminalFallbackMessageIfNeededFn = vi.fn()

    await expect(initializeBackendRunSession(
      {
        api: {
          sessionSyncClient: () => session,
        },
        ...committedBirth('fresh-refused-session', metadata, state),
        metadata,
        state,
        uiLogPrefix: '[Pi]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
      },
      {
        reportSessionToDaemonIfRunningFn: async (report) => {
          expect(report).toMatchObject({
            sessionId: 'fresh-refused-session',
            requireDaemonAck: true,
          })
          throw requiredAckFailure
        },
        persistTerminalAttachmentInfoIfNeededFn,
        sendTerminalFallbackMessageIfNeededFn,
      },
    )).rejects.toBe(requiredAckFailure)

    expect(persistTerminalAttachmentInfoIfNeededFn).not.toHaveBeenCalled()
    expect(sendTerminalFallbackMessageIfNeededFn).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })

  it('applies startup side effects in persist-first order when requested', async () => {
    const metadata = { terminal: { mode: 'tmux' } } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
      sessionSyncClient: () => session,
    }

    const events: string[] = []

    await initializeBackendRunSession(
      {
        api,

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

  it('does not block ordinary existing-session attach completion on daemon report retries', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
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

        metadata,
        state,
        existingSessionId: 'session-ordinary-attach-daemon-report',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        startupSideEffectsOrder: 'persist-first',
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-ordinary-attach-daemon-report', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('fallback')
        },
        reportSessionToDaemonIfRunningFn: async (report) => {
          expect(report.requireDaemonAck).toBeUndefined()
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

  it('waits for daemon readiness before completing an authority-backed existing-session attach', async () => {
    const metadata = { terminal: { mode: 'tmux' }, startedBy: 'daemon' } as unknown as Metadata
    const state = { controlledByUser: false } as AgentState
    const session = createSessionStub({
      ensureMetadataSnapshot: async () => ({ path: '/tmp/project' } as unknown as Metadata),
    })

    const api = {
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

        metadata,
        state,
        existingSessionId: 'session-attach-daemon-report',
        uiLogPrefix: '[Codex]',
        startupMetadataOverrides: {
          permissionModeOverride: { mode: 'default', updatedAt: 100 },
        },
        startupSideEffectsOrder: 'persist-first',
        requireDaemonAckOnAttach: true,
      },
      {
        createBaseSessionForAttachFn: async () =>
          createSessionResponse('session-attach-daemon-report', metadata, state),
        applyStartupMetadataUpdateToSessionFn: async () => {},
        persistTerminalAttachmentInfoIfNeededFn: async () => {
          events.push('persist')
        },
        sendTerminalFallbackMessageIfNeededFn: () => {
          events.push('fallback')
        },
        reportSessionToDaemonIfRunningFn: async (report) => {
          expect(report.requireDaemonAck).toBe(true)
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

    expect(settled).toBe(false)
    expect(events).toEqual(['persist', 'fallback', 'report-start'])

    releaseDaemonReport()
    await daemonReportFinished
    await initializePromise

    expect(events).toEqual(['persist', 'fallback', 'report-start', 'report-end', 'initialized'])
  })

})
