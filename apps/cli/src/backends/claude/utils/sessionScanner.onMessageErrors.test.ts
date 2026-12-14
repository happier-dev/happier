import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSessionScanner } from './sessionScanner'
import { appendFile, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { getProjectPath } from './path'
import { logger } from '@/ui/logger'

async function waitFor(predicate: () => boolean, timeoutMs: number = 2000, intervalMs: number = 25): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error('Timed out waiting for condition')
}

describe('sessionScanner onMessage errors', () => {
  let testDir: string
  let projectDir: string
  let scanner: Awaited<ReturnType<typeof createSessionScanner>> | null = null
  let originalClaudeConfigDir: string | undefined
  let claudeConfigDir: string

  beforeEach(async () => {
    testDir = join(tmpdir(), `scanner-test-${Date.now()}`)
    await mkdir(testDir, { recursive: true })

    originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR
    claudeConfigDir = join(testDir, 'claude-config')
    process.env.CLAUDE_CONFIG_DIR = claudeConfigDir

    projectDir = getProjectPath(testDir)
    await mkdir(projectDir, { recursive: true })
  })

  afterEach(async () => {
    if (scanner) {
      await scanner.cleanup()
      scanner = null
    }

    if (originalClaudeConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
    }

    if (existsSync(testDir)) {
      await rm(testDir, { recursive: true, force: true })
    }
  })

  it('logs and continues when onMessage callback throws', async () => {
    const debugSpy = vi.spyOn(logger, 'debug')
    const sessionId = '93a9705e-bc6a-406d-8dce-8acc014dedbd'
    const sessionFile = join(projectDir, `${sessionId}.jsonl`)
    await writeFile(sessionFile, '')

    let didThrow = false
    scanner = await createSessionScanner({
      sessionId,
      transcriptPath: sessionFile,
      workingDirectory: testDir,
      transcriptMissingWarningMs: 0,
      onMessage: () => {
        didThrow = true
        throw new Error('boom')
      },
    })

    await appendFile(sessionFile, JSON.stringify({ type: 'user', uuid: 'u1', message: { content: 'hi' } }) + '\n')

    await waitFor(() => didThrow)
    await waitFor(() => debugSpy.mock.calls.some((c) => String(c[0]).includes('[SESSION_SCANNER] onMessage callback threw')))
  })

  it('follows new Claude output while the historical rows are awaiting durable custody', async () => {
    const sessionId = '93a9705e-bc6a-406d-8dce-8acc014dedbf'
    const sessionFile = join(projectDir, `${sessionId}.jsonl`)
    const row = (uuid: string) => `${JSON.stringify({
      type: 'user', uuid, sessionId,
      timestamp: '2026-12-13T10:00:00.000Z',
      message: { role: 'user', content: uuid },
    })}\n`
    await writeFile(sessionFile, row('historical'))
    let releaseReplay!: () => void
    const pendingReplay = new Promise<void>((resolve) => { releaseReplay = resolve })
    let replayObserved = false
    const liveMessages: string[] = []
    const admitHistory = async () => {
      replayObserved = true
      await pendingReplay
    }
    const starting = createSessionScanner({
      sessionId,
      transcriptPath: sessionFile,
      workingDirectory: testDir,
      replayInitialMessages: true,
      transcriptMissingWarningMs: 0,
      prepareHistoricalMessages: (messages) => {
        expect([...messages].map((message) => message.uuid)).toEqual(['historical'])
        return admitHistory
      },
      onMessage: async (message, observation) => {
        if (observation?.historicalReplay) {
          await admitHistory()
        } else if (message.type === 'user' && message.uuid) {
          liveMessages.push(message.uuid)
        }
      },
    })
    try {
      await waitFor(() => replayObserved)
      await appendFile(sessionFile, row('live'))
      await vi.waitFor(() => expect(liveMessages).toEqual(['live']))
    } finally {
      releaseReplay()
      scanner = await starting
    }
  })

  it('logs scanner sync failures to the default session log file when historical replay throws', async () => {
    const warnFileSpy = vi.spyOn(logger, 'warnFile')
    const sessionId = '93a9705e-bc6a-406d-8dce-8acc014dedbe'
    const sessionFile = join(projectDir, `${sessionId}.jsonl`)
    await writeFile(
      sessionFile,
      `${JSON.stringify({
        type: 'user',
        uuid: 'replay-fail-1',
        sessionId,
        timestamp: '2026-12-13T10:00:00.000Z',
        message: { role: 'user', content: 'historical prompt' },
      })}\n`,
    )

    let attempts = 0
    scanner = await createSessionScanner({
      sessionId,
      transcriptPath: sessionFile,
      workingDirectory: testDir,
      replayInitialMessages: true,
      transcriptMissingWarningMs: 0,
      onMessage: (_message, observation) => {
        if (observation?.historicalReplay && attempts === 0) {
          attempts += 1
          throw new Error('committed transport unavailable')
        }
      },
    })

    expect(attempts).toBe(1)
    expect(warnFileSpy).toHaveBeenCalledWith(
      expect.stringContaining('[SESSION_SCANNER]'),
      expect.objectContaining({
        error: expect.objectContaining({ message: 'committed transport unavailable' }),
      }),
    )
  })
})
