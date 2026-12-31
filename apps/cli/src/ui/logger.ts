/**
 * Design decisions:
 * - Logging should be done only through file for debugging, otherwise we might disturb the claude session when in interactive mode
 * - Use info for logs that are useful to the user - this is our UI
 * - File output location: $HAPPIER_HOME_DIR/logs/<date time in local timezone>.log
 */

import chalk from 'chalk'
import type { HostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope'
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore'
import { redactBugReportSensitiveText, trimBugReportTextHeadToMaxBytes } from '@happier-dev/protocol/bugs/reports/redaction';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { configuration } from '../configuration'
import { closeSync, openSync, readFileSync, readSync, statSync, watch, type FSWatcher } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { inspect } from 'node:util'
import { MAX_PLUGIN_INVOCATION_LOG_MESSAGE_BYTES_V1, PluginInvocationLogRecordV1Schema } from '@happier-dev/protocol/daemon/plugin-invocation-logs'
import type { PluginInvocationLogRecord } from '@/plugins/runtime/invocation/services/logger'
import { writeConsoleErrorBestEffort, writeConsoleLogBestEffort } from '../utils/writeConsoleBestEffort'
import { BufferedFileAppender } from './logFileAppender'
import { isFileLogLevelEnabled, resolveFileLogLevel, type FileLogLevel } from './logFileLevel'
import { pruneLogs } from '@/utils/logs/pruneLogs'
import { safeJsonStringify } from '@/utils/safeJson'
import { createTimestampForFilename } from '@/utils/logs/logFileName'
import {
  DAEMON_LOG_SUFFIX,
  DAEMON_STDERR_LOG_PATH_ENV,
  LOG_FILE_SUFFIX,
  resolveCrashedSessionLogKeepPaths,
  resolveLiveProcessLogKeepPaths,
  LOG_FILE_TAIL_WINDOW_BYTES,
  resolveDaemonLogKeepCount,
  resolveSessionLogKeepCount,
} from '@/utils/logs/logRetention'
// Note: readDaemonState is imported lazily inside listDaemonLogFiles() to avoid
// circular dependency: logger.ts ↔ persistence.ts

const DEFAULT_PLUGIN_INVOCATION_LOG_READ_LIMIT = 100
const MAX_PLUGIN_INVOCATION_LOG_READ_LIMIT = 500
const MAX_PLUGIN_INVOCATION_LOG_READ_BYTES = 1024 * 1024
const MAX_FATAL_ERROR_LOG_CHARS = 50_000

// The file reader needs only the record schema. Loading invocation services here
// also loads Action presentation into lightweight CLI children such as MCP bridges.
function isPluginInvocationLogRecord(value: unknown): value is PluginInvocationLogRecord {
  return PluginInvocationLogRecordV1Schema.safeParse(value).success
}

function readStringPropertyBestEffort(value: object, key: 'message' | 'name' | 'stack'): string | null {
  try {
    const candidate = (value as Record<string, unknown>)[key]
    return typeof candidate === 'string' && candidate.trim() ? candidate : null
  } catch {
    return null
  }
}

/**
 * An Error carries no enumerable own properties, so `JSON.stringify` renders it
 * as `{}`. A top-level Error argument was already unwrapped by hand at each
 * serialization site, but the shape these are actually logged in — an Error
 * CARRIED by an object, `{ pid, error }` — reached the log file as
 * `{"pid":95632,"error":{}}`, which is a failure report with the failure removed.
 * Errors are therefore described here, at the boundary, once, at any depth.
 */
function isErrorLikeForLog(value: unknown): value is object {
  if (!value || typeof value !== 'object') return false
  try {
    if (value instanceof Error) return true
    // Cross-realm Errors fail `instanceof`, so shape is the only usable test.
    return 'stack' in value && 'message' in value
  } catch {
    return false
  }
}

function readUnknownPropertyBestEffort(value: object, key: 'code' | 'cause'): unknown {
  try {
    return (value as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function describeErrorForLog(error: object): Record<string, unknown> | undefined {
  if (!isErrorLikeForLog(error)) return undefined
  const name = readStringPropertyBestEffort(error, 'name')
  const message = readStringPropertyBestEffort(error, 'message')
  // `stack` normally opens with `name: message`, but a cross-realm or trimmed
  // Error may carry only one of the three, so each is emitted on its own.
  let stack = readStringPropertyBestEffort(error, 'stack')
  const code = readUnknownPropertyBestEffort(error, 'code')
  const cause = readUnknownPropertyBestEffort(error, 'cause')
  const causeStack = isErrorLikeForLog(cause) ? readStringPropertyBestEffort(cause, 'stack') : null
  const repeatedCause = causeStack ? `\nCaused by: ${causeStack}` : null
  if (stack && repeatedCause && stack.endsWith(repeatedCause)) {
    stack = stack.slice(0, -repeatedCause.length)
  }
  return {
    ...(name ? { name } : {}),
    ...(message ? { message } : {}),
    ...(stack ? { stack } : {}),
    ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
    ...(cause === undefined ? {} : { cause }),
    failureCause: readSessionRuntimeFailureCause(error) ?? projectActionFailureCauseV1(error, 'cli.log'),
  }
}

function formatConsoleArgument(value: unknown, diagnostic: boolean): unknown {
  if (typeof value === 'string') return diagnostic ? redactBugReportSensitiveText(value) : value
  if (value === null || typeof value !== 'object') return value

  try {
    return redactBugReportSensitiveText(safeJsonStringify(value, 2, describeErrorForLog))
  } catch {
    return '[Unreadable log argument]'
  }
}

function formatFatalErrorForLog(error: unknown): string {
  try {
    let detail: string
    if (error && typeof error === 'object') {
      const stack = readStringPropertyBestEffort(error, 'stack')
      const message = readStringPropertyBestEffort(error, 'message')
      const name = readStringPropertyBestEffort(error, 'name')
      detail = stack ?? (message ? `${name ?? 'Error'}: ${message}` : 'Unknown error')
    } else if (typeof error === 'string') {
      detail = error
    } else {
      try {
        detail = String(error ?? 'Unknown error')
      } catch {
        detail = 'Unknown error'
      }
    }

    const redacted = redactBugReportSensitiveText(detail)
    return redacted.length > MAX_FATAL_ERROR_LOG_CHARS
      ? `${redacted.slice(0, MAX_FATAL_ERROR_LOG_CHARS)}\n…[truncated]`
      : redacted
  } catch {
    return 'Unknown error'
  }
}

export type PluginInvocationLogQuery = Readonly<{
  pluginId: string
  occurrenceId?: string
  correlationId?: string
  cursor?: number
  logId?: string
  limit?: number
}>

export type PluginInvocationLogAccountScope = Readonly<{
  accountId: string
  includeUnattributed: boolean
}>

export type PluginInvocationLogReadResult = Readonly<{
  kind: 'available'
  records: readonly PluginInvocationLogRecord[]
  cursor: number
  hasMore: boolean
  logId: string
  cursorReset: boolean
}> | Readonly<{
  kind: 'unavailable'
}>

export type LoggerOptions = Readonly<{
  logFilePath?: string
  /** Redact every file line at the canonical diagnostics boundary. */
  redactFileOutput?: boolean
  /** Explicitly disable the opt-in, unencrypted remote diagnostics path. */
  allowDangerousRemoteLogging?: boolean
  /** Disable ordinary process-log retention for an independently owned path. */
  pruneCurrentProcessLogs?: boolean
}>

function normalizePluginInvocationLogReadLimit(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_PLUGIN_INVOCATION_LOG_READ_LIMIT
  return Math.min(MAX_PLUGIN_INVOCATION_LOG_READ_LIMIT, Math.max(1, value))
}

function normalizePluginInvocationLogReadCursor(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) return 0
  return value
}

function recordMatchesPluginInvocationLogQuery(
  record: PluginInvocationLogRecord,
  query: PluginInvocationLogQuery,
): boolean {
  if (record.context.plugin.id !== query.pluginId) return false
  if (query.occurrenceId !== undefined && record.context.occurrenceId !== query.occurrenceId) return false
  return query.correlationId === undefined || record.context.correlationId === query.correlationId
}

/**
 * Consistent date/time formatting functions (HH:MM:SS.mmm in local timezone).
 * Avoids eager/first-call ICU `Intl.DateTimeFormat` construction (~18ms self CPU)
 * while still honoring dynamic `process.env.TZ` changes on every call.
 */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

function pad3(value: number): string {
  return value < 10 ? `00${value}` : value < 100 ? `0${value}` : String(value)
}

function createTimestampForLogEntry(date: Date = new Date()): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`
}

function resolveLogsDir(): string {
  const configuredLogsDir = typeof configuration.logsDir === 'string' ? configuration.logsDir.trim() : ''
  if (configuredLogsDir.length > 0) {
    return configuredLogsDir
  }

  const configuredHappyHomeDir = typeof configuration.happyHomeDir === 'string' ? configuration.happyHomeDir.trim() : ''
  const happyHomeDir = configuredHappyHomeDir.length > 0 ? configuredHappyHomeDir : join(homedir(), '.happier')
  return join(happyHomeDir, 'logs')
}

function getSessionLogPath(): string {
  const timestamp = createTimestampForFilename()
  const filename = configuration.isDaemonProcess ? `${timestamp}-daemon.log` : `${timestamp}.log`
  return join(resolveLogsDir(), filename)
}

async function pruneCurrentProcessLogsBestEffort(currentLogPath: string): Promise<void> {
  const logsDir = resolveLogsDir()
  if (configuration.isDaemonProcess) {
    // The total size of all logs belongs to the Storage cleanup, which knows the protected folders.
    const keepCount = resolveDaemonLogKeepCount()
    if (keepCount === undefined) return
    const stderrLogPath = process.env[DAEMON_STDERR_LOG_PATH_ENV]
    await pruneLogs({
      dir: logsDir, suffix: DAEMON_LOG_SUFFIX, keepCount, keepPath: currentLogPath,
      keepPaths: stderrLogPath ? [stderrLogPath] : [],
      resolveKeepPaths: names => resolveLiveProcessLogKeepPaths(logsDir, names),
    })
    return
  }
  const keepCount = resolveSessionLogKeepCount()
  if (keepCount === undefined) return
  await pruneLogs({
    dir: logsDir, suffix: LOG_FILE_SUFFIX, excludeSuffix: DAEMON_LOG_SUFFIX, keepCount, keepPath: currentLogPath,
    resolveKeepPaths: names => [
      ...resolveCrashedSessionLogKeepPaths(logsDir, process.env, names),
      ...resolveLiveProcessLogKeepPaths(logsDir, names),
    ],
  })
}

export class Logger {
  private processDangerouslyUnencryptedServerLoggingUrl: string | undefined
  private readonly allowDangerousRemoteLogging: boolean
  private hasLoggedFileWriteError: boolean = false
  private readonly processFileLogLevel: FileLogLevel
  private readonly fileAppender: BufferedFileAppender
  private readonly hostedLogs = new WeakMap<HostedSessionScope, { path: string; appender: BufferedFileAppender }>()
  private readonly redactFileOutput: boolean
  private readonly pruneLogs: boolean
  private readonly pluginLogOccurrenceId = randomUUID()
  private readonly pluginLogWaiters = new Set<(unavailable?: boolean) => void>()
  private pluginLogWatcher: FSWatcher | null = null
  private hasPrunedAfterWrite = false
  private hasPendingFileWritesSincePrune = false
  private pruneInFlight: Promise<void> | null = null
  private pruneTrailing = false

  public readonly logFilePath: string

  constructor(input: string | LoggerOptions = {}) {
    const options = typeof input === 'string' ? { logFilePath: input } : input
    this.logFilePath = options.logFilePath ?? getSessionLogPath()
    this.redactFileOutput = options.redactFileOutput !== false
    this.pruneLogs = options.pruneCurrentProcessLogs !== false
    this.allowDangerousRemoteLogging = options.allowDangerousRemoteLogging !== false
    this.processFileLogLevel = resolveFileLogLevel({ env: process.env, isDaemonProcess: configuration.isDaemonProcess })
    this.fileAppender = this.createFileAppender(this.logFilePath)
    if (this.pruneLogs) this.schedulePruneLogsBestEffort()

    // Remote logging enabled only when explicitly set with server URL
    if (this.allowDangerousRemoteLogging
      && process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING
      && process.env.HAPPIER_SERVER_URL) {
      this.processDangerouslyUnencryptedServerLoggingUrl = process.env.HAPPIER_SERVER_URL
      writeConsoleLogBestEffort(chalk.yellow('[REMOTE LOGGING] Sending logs to server for AI debugging'))
    }
  }

  private createFileAppender(filePath: string): BufferedFileAppender {
    // The tail-window trim requires one appender per file.
    return new BufferedFileAppender({
      filePath,
      tailWindowBytes: LOG_FILE_TAIL_WINDOW_BYTES,
      onWriteError: (error) => this.handleFileWriteError(error),
    })
  }

  private readHostedLog() {
    const scope = readHostedSessionScope()
    if (this !== logger || !scope?.end) return undefined

    let log = this.hostedLogs.get(scope)
    if (!log) {
      // The launch scope exists before the Session id arrives. Keep the PID suffix for log retention.
      const path = join(dirname(this.logFilePath), `session-${randomUUID()}-${createTimestampForFilename()}.log`)
      log = { path, appender: this.createFileAppender(path) }
      this.hostedLogs.set(scope, log)
    }
    return log
  }

  private get fileLogLevel(): FileLogLevel {
    return readHostedSessionScope()?.runtimeConfiguration.fileLogLevel ?? this.processFileLogLevel
  }

  private get debugFileEnabled(): boolean {
    return isFileLogLevelEnabled(this.fileLogLevel, 'debug')
  }

  private get infoFileEnabled(): boolean {
    return isFileLogLevelEnabled(this.fileLogLevel, 'info')
  }

  private get warnFileEnabled(): boolean {
    return isFileLogLevelEnabled(this.fileLogLevel, 'warn')
  }

  private get debugEnabled(): boolean {
    return readHostedSessionScope()?.runtimeConfiguration.debugEnabled ?? Boolean(process.env.DEBUG)
  }

  private get dangerouslyUnencryptedServerLoggingUrl(): string | undefined {
    if (!this.allowDangerousRemoteLogging) return undefined
    const scope = readHostedSessionScope()
    return scope ? scope.runtimeConfiguration.dangerousRemoteLoggingUrl : this.processDangerouslyUnencryptedServerLoggingUrl
  }

  // Use local timezone for simplicity of locating the logs,
  // in practice you will not need absolute timestamps
  localTimezoneTimestamp(): string {
    return createTimestampForLogEntry()
  }

  debug(message: string, ...args: unknown[]): void {
    if (!this.debugFileEnabled) return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, args)

    // NOTE: @kirill does not think its a good ideas,
    // as it will break us using claude in interactive mode.
    // Instead simply open the debug file in a new editor window.
    //
    // Also log to console in development mode
    // if (process.env.DEBUG) {
    //   this.logToConsole('debug', '', message, ...args)
    // }
  }

  debugLargeJson(
    message: string,
    object: unknown,
    maxStringLength: number = 100,
    maxArrayLength: number = 10,
  ): void {
    if (!this.debugEnabled) return;

    // Some of our messages are huge, but we still want to show them in the logs
    const visited = new WeakSet<object>()
    const truncateStrings = (obj: unknown): unknown => {
      if (typeof obj === 'string') {
        return obj.length > maxStringLength 
          ? obj.substring(0, maxStringLength) + '... [truncated for logs]'
          : obj
      }

      if (typeof obj === 'bigint') {
        return `${obj.toString()}n`
      }
      
      if (Array.isArray(obj)) {
        if (visited.has(obj)) return '[Circular]'
        visited.add(obj)
        const truncatedArray = obj.slice(0, maxArrayLength).map(item => truncateStrings(item))
        if (obj.length > maxArrayLength) {
          truncatedArray.push(`... [truncated array for logs up to ${maxArrayLength} items]` as unknown)
        }
        return truncatedArray
      }
      
      if (obj && typeof obj === 'object') {
        if (visited.has(obj)) return '[Circular]'
        visited.add(obj)
        const result: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(describeErrorForLog(obj) ?? obj)) {
          if (key === 'usage') {
            // Drop usage, not generally useful for debugging
            continue
          }
          result[key] = truncateStrings(value)
        }
        return result
      }
      
      return obj
    }

    const truncatedObject = truncateStrings(object)
    let json = ''
    try {
      json = JSON.stringify(truncatedObject, null, 2)
    } catch {
      json = inspect(truncatedObject, { depth: 8, maxArrayLength })
    }
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, ['\n', json])
  }
  
  info(message: string, ...args: unknown[]): void {
    this.logToConsole('info', '', message, ...args)
    if (!this.infoFileEnabled) return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, args)
  }

  infoFile(message: string, ...args: unknown[]): void {
    if (!this.infoFileEnabled) return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, args)
  }
  
  infoDeveloper(message: string, ...args: unknown[]): void {
    // Always write to debug
    this.debug(message, ...args)
    
    // Write to info if DEBUG mode is on
    if (this.debugEnabled) {
      this.logToConsole('info', '[DEV]', message, ...args)
    }
  }
  
  warn(message: string, ...args: unknown[]): void {
    this.logToConsole('warn', '', message, ...args)
    if (!this.warnFileEnabled) return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, `[WARN] ${message}`, args)
  }

  error(message: string, ...args: unknown[]): void {
    this.logToConsole('error', '', message, ...args)
    if (this.fileLogLevel === 'silent') return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, `[ERROR] ${message}`, args)
  }

  /** Routine file-only diagnostics keep local redaction without console or remote output. */
  debugLocalFile(message: string, ...args: unknown[]): void {
    if (!this.debugFileEnabled) return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, args, false)
  }

  /** Retain local paths, redact credentials, and bypass console and remote output. */
  warnLocalFile(message: string, ...args: unknown[]): void {
    if (!this.warnFileEnabled) return
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, `[WARN] ${message}`, args, false)
  }

  /**
   * Persist an unhandled CLI failure before a detached runner exits. This deliberately
   * records only sanitized Error text: enumerable fields can contain argv or environment
   * snapshots and are never serialized. The write and synchronous drain are best-effort.
   */
  fatal(error: unknown): void {
    try {
      const detail = formatFatalErrorForLog(error)
      this.hasPendingFileWritesSincePrune = true
      const appender = this.readHostedLog()?.appender ?? this.fileAppender
      appender.append(
        `[${this.localTimezoneTimestamp()}] [FATAL] Unhandled CLI error ${detail}\n`,
        { silent: !this.debugEnabled },
      )
    } catch {
      try {
        const appender = this.readHostedLog()?.appender ?? this.fileAppender
        appender.append('[FATAL] Unhandled CLI error Unknown error\n', { silent: !this.debugEnabled })
      } catch {
        // Fatal reporting must never replace or mask the originating failure.
      }
    } finally {
      try {
        this.flushSync()
      } catch {
        // Keep fatal reporting best-effort even if the logger implementation evolves.
      }
    }
  }
  
  getLogPath(): string {
    return this.readHostedLog()?.path ?? this.logFilePath
  }

  private schedulePruneLogsBestEffort(): void {
    if (this.pruneInFlight) {
      this.pruneTrailing = true
      return
    }
    const run = pruneCurrentProcessLogsBestEffort(this.logFilePath)
      .catch(() => {})
      .finally(() => {
        if (this.pruneInFlight === run) this.pruneInFlight = null
        if (this.pruneTrailing) {
          this.pruneTrailing = false
          this.schedulePruneLogsBestEffort()
        }
      })
    this.pruneInFlight = run
  }

  flushSync(scope = readHostedSessionScope()): void {
    if (scope) this.hostedLogs.get(scope)?.appender.flushSync()
    this.fileAppender.flushSync()
    if (this.pruneLogs && (this.hasPendingFileWritesSincePrune || !this.hasPrunedAfterWrite)) {
      this.hasPendingFileWritesSincePrune = false
      this.hasPrunedAfterWrite = true
      this.schedulePruneLogsBestEffort()
    }
  }

  appendPluginInvocationLogRecord(record: Readonly<Record<string, unknown>>, requesterAccountId?: string): void {
    try {
      const line = `${JSON.stringify(requesterAccountId === undefined ? record : { ...record, requesterAccountId })}\n`
      this.hasPendingFileWritesSincePrune = true
      const appender = this.readHostedLog()?.appender ?? this.fileAppender
      appender.append(this.redactFileOutput
        ? redactBugReportSensitiveText(line)
        : line, { silent: true })
      if (appender === this.fileAppender) {
        for (const changed of [...this.pluginLogWaiters]) changed()
      }
    } catch {
      // Structured plugin diagnostics must never interfere with plugin work.
    }
  }

  /**
   * Reads the active daemon's structured plugin records from the canonical log
   * file. The byte cursor advances across complete newline-delimited records.
   * If a line exceeds the bounded read window, the cursor advances through its
   * fragments and discards that line until its delimiter. Follow waits below
   * use the same reader and cursor, not a second diagnostic store.
   */
  readPluginInvocationLogRecords(query: PluginInvocationLogQuery, account?: PluginInvocationLogAccountScope): PluginInvocationLogReadResult {
    const limit = normalizePluginInvocationLogReadLimit(query.limit)
    const requestedCursor = normalizePluginInvocationLogReadCursor(query.cursor)
    try {
      this.fileAppender.flushSync()
      const stats = statSync(this.logFilePath)
      if (!stats.isFile()) return { kind: 'unavailable' }
      const fileSize = Math.max(0, Math.trunc(stats.size))
      // An in-place tail trim keeps the inode; its generation makes earlier cursors reset.
      const logId = `${this.pluginLogOccurrenceId}:${stats.dev}:${stats.ino}:${this.fileAppender.trimGeneration}`
      const cursorReset = requestedCursor > fileSize || (query.logId !== undefined && query.logId !== logId)
      const startOffset = cursorReset ? 0 : requestedCursor
      if (startOffset === fileSize) {
        return {
          kind: 'available',
          records: Object.freeze([]),
          cursor: startOffset,
          hasMore: false,
          logId,
          cursorReset,
        }
      }

      const readLength = Math.min(MAX_PLUGIN_INVOCATION_LOG_READ_BYTES, fileSize - startOffset)
      const buffer = Buffer.allocUnsafe(readLength)
      const descriptor = openSync(this.logFilePath, 'r')
      try {
        const bytesRead = readSync(descriptor, buffer, 0, buffer.length, startOffset)
        const records: PluginInvocationLogRecord[] = []
        let index = 0
        let cursor = startOffset
        const precedingByte = Buffer.allocUnsafe(1)
        let discardLeadingFragment = startOffset > 0
          && (readSync(descriptor, precedingByte, 0, 1, startOffset - 1) !== 1 || precedingByte[0] !== 0x0A)
        while (index < bytesRead) {
          const newlineIndex = buffer.indexOf(0x0A, index)
          if (newlineIndex < 0 || newlineIndex >= bytesRead) {
            // Skip a fragment only when the page made no progress through
            // complete lines. Otherwise the next read can start at the line.
            if (index === 0 && (discardLeadingFragment || bytesRead === MAX_PLUGIN_INVOCATION_LOG_READ_BYTES)) {
              cursor = startOffset + bytesRead
            }
            break
          }
          const line = buffer.subarray(index, newlineIndex)
          index = newlineIndex + 1
          cursor = startOffset + index
          if (discardLeadingFragment) {
            discardLeadingFragment = false
            continue
          }
          if (line.length === 0) continue
          try {
            const parsed: unknown = JSON.parse(line.toString('utf8'))
            if (!parsed || typeof parsed !== 'object' || !('kind' in parsed) || parsed.kind !== 'plugin_invocation_log') continue
            const { requesterAccountId, ...record } = parsed as Record<string, unknown>
            if (account && requesterAccountId !== account.accountId
              && !(requesterAccountId === undefined && account.includeUnattributed)) continue
            if (typeof record.message === 'string' && Buffer.byteLength(record.message) > MAX_PLUGIN_INVOCATION_LOG_MESSAGE_BYTES_V1) {
              const suffix = '…'
              record.message = trimBugReportTextHeadToMaxBytes(record.message, MAX_PLUGIN_INVOCATION_LOG_MESSAGE_BYTES_V1 - Buffer.byteLength(suffix)) + suffix
            }
            if (isPluginInvocationLogRecord(record) && recordMatchesPluginInvocationLogQuery(record, query)) {
              records.push(record)
              if (records.length >= limit) break
            }
          } catch {
            // Generic daemon log lines and interrupted writes are not records.
          }
        }
        return {
          kind: 'available',
          records: Object.freeze(records),
          cursor,
          hasMore: cursor < fileSize,
          logId,
          cursorReset,
        }
      } finally {
        closeSync(descriptor)
      }
    } catch {
      return { kind: 'unavailable' }
    }
  }

  /** Park a diagnostic observer on canonical append/file invalidations. */
  waitForPluginInvocationLogRecords(query: PluginInvocationLogQuery, signal?: AbortSignal, account?: PluginInvocationLogAccountScope): Promise<PluginInvocationLogReadResult> {
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      let currentQuery = query
      let finished = false
      const detach = () => {
        finished = true
        this.pluginLogWaiters.delete(changed)
        signal?.removeEventListener('abort', abort)
        if (this.pluginLogWaiters.size === 0) {
          this.pluginLogWatcher?.close()
          this.pluginLogWatcher = null
        }
      }
      const abort = () => {
        if (finished) return
        detach()
        reject(signal?.reason ?? new DOMException('Log observation cancelled', 'AbortError'))
      }
      const changed = (unavailable = false) => {
        if (finished) return
        const result: PluginInvocationLogReadResult = unavailable
          ? { kind: 'unavailable' }
          : this.readPluginInvocationLogRecords(currentQuery, account)
        if (result.kind === 'unavailable' || result.cursorReset || result.records.length > 0
          || (result.hasMore && result.cursor !== (currentQuery.cursor ?? 0))) {
          detach()
          resolve(result)
          return
        }
        if (result.kind === 'available') currentQuery = { ...currentQuery, cursor: result.cursor, logId: result.logId }
      }
      // Subscribe before the baseline read: an append cannot fall into a gap.
      this.pluginLogWaiters.add(changed)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      if (!this.pluginLogWatcher) {
        try {
          this.pluginLogWatcher = watch(dirname(this.logFilePath), { persistent: false }, (_event, filename) => {
            if (filename !== null && filename.toString() !== basename(this.logFilePath)) return
            for (const notify of [...this.pluginLogWaiters]) notify()
          })
          this.pluginLogWatcher.on('error', () => {
            // A failed OS observation is unavailable, never a silent polling fallback.
            const waiters = [...this.pluginLogWaiters]
            this.pluginLogWatcher?.close()
            this.pluginLogWatcher = null
            for (const notify of waiters) notify(true)
          })
        } catch {
          detach()
          resolve({ kind: 'unavailable' })
          return
        }
      }
      changed()
    })
  }
  
  private logToConsole(level: 'debug' | 'error' | 'info' | 'warn', prefix: string, message: string, ...args: unknown[]): void {
    // Unprefixed info is also used for terminal output.
    const diagnostic = level !== 'info' || prefix !== ''
    const consolePrefix = diagnostic ? redactBugReportSensitiveText(prefix) : prefix
    const consoleMessage = diagnostic ? redactBugReportSensitiveText(message) : message
    const consoleArgs = args.map(arg => formatConsoleArgument(arg, diagnostic))
    switch (level) {
      case 'debug': {
        writeConsoleLogBestEffort(chalk.gray(consolePrefix), consoleMessage, ...consoleArgs)
        break
      }

      case 'error': {
        writeConsoleErrorBestEffort(chalk.red(consolePrefix), consoleMessage, ...consoleArgs)
        break
      }

      case 'info': {
        writeConsoleLogBestEffort(chalk.blue(consolePrefix), consoleMessage, ...consoleArgs)
        break
      }

      case 'warn': {
        writeConsoleErrorBestEffort(chalk.yellow(consolePrefix), consoleMessage, ...consoleArgs)
        break
      }

      default: {
        this.debug('Unknown log level:', level)
        writeConsoleLogBestEffort(chalk.blue(consolePrefix), consoleMessage, ...consoleArgs)
        break
      }
    }
  }

  private async sendToRemoteServer(url: string, level: string, message: string, ...args: unknown[]): Promise<void> {
    try {
      await fetch(url + '/logs-combined-from-cli-and-mobile-for-simple-ai-debugging', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          timestamp: new Date().toISOString(),
          level,
          message: `${message} ${args.map(a => {
            if (typeof a === 'object') {
              try { return safeJsonStringify(a, 2, describeErrorForLog) } catch { return String(a) }
            }
            return String(a)
          }).join(' ')}`,
          source: 'cli',
          platform: process.platform
        })
      })
    } catch (error) {
      // Silently fail to avoid disrupting the session
    }
  }

  private logToFile(prefix: string, message: string, args: readonly unknown[], allowRemote = true): void {
    this.hasPendingFileWritesSincePrune = true
    const unredactedLogLine = `${prefix} ${message} ${args.map(arg => {
      if (typeof arg === 'string') return arg
      try {
        return safeJsonStringify(arg, undefined, describeErrorForLog)
      } catch {
        return '[Unreadable log argument]'
      }
    }).join(' ')}${formatHostedSessionLogTag()}\n`
    const logLine = this.redactFileOutput || !allowRemote
      ? redactBugReportSensitiveText(unredactedLogLine)
      : unredactedLogLine
    
    // Send to remote server if configured
    const remoteLoggingUrl = allowRemote ? this.dangerouslyUnencryptedServerLoggingUrl : undefined
    if (remoteLoggingUrl) {
      // Determine log level from prefix
      let level = 'info'
      if (prefix.includes(this.localTimezoneTimestamp())) {
        level = 'debug'
      }
      // Fire and forget, with explicit .catch to prevent unhandled rejection
      this.sendToRemoteServer(remoteLoggingUrl, level, message, ...args).catch(() => {
        // Silently ignore remote logging errors to prevent loops
      })
    }
    
    const appender = this.readHostedLog()?.appender ?? this.fileAppender
    appender.append(logLine, { silent: !this.debugEnabled })
  }

  private handleFileWriteError(error: unknown): void {
    if (!this.hasLoggedFileWriteError) {
      this.logToConsole('error', '', '[DEV MODE ONLY] Failed to append to log file:', error)
      this.hasLoggedFileWriteError = true
    }
  }
}

// Will be initialized immideately on startup
/** Lines written inside a hosted Session carry it; one process may host several. */
function formatHostedSessionLogTag(): string {
  const sessionId = readHostedSessionScope()?.sessionId
  return sessionId ? ` [session ${sessionId}]` : ''
}

export let logger = new Logger()

/**
 * Temporarily replaces the canonical process logger for a single-process
 * composition. Imports retain the live binding, so existing runtime owners keep
 * logging through the same seam. Restoration synchronously drains the scoped
 * logger before handing the process back to its prior owner.
 */
export function bindProcessLogger(nextLogger: Logger): () => void {
  const previousLogger = logger
  previousLogger.flushSync()
  logger = nextLogger
  let restored = false
  return () => {
    if (restored) return
    restored = true
    nextLogger.flushSync()
    if (logger === nextLogger) logger = previousLogger
  }
}

/**
 * Information about a log file on disk
 */
export type LogFileInfo = {
  file: string;
  path: string;
  modified: Date;
};

/**
 * List daemon log files in descending modification time order.
 * Returns up to `limit` entries; empty array if none.
 */
export async function listDaemonLogFiles(limit: number = 50): Promise<LogFileInfo[]> {
  try {
    const logsDir = resolveLogsDir();
    // Lazy import to avoid circular dependency: logger.ts ↔ persistence.ts
    const statePromise = import('@/persistence')
      .then(({ readDaemonState }) => readDaemonState())
      .catch(() => null);

    let entries: string[];
    try {
      entries = await readdir(logsDir);
    } catch {
      return [];
    }

    const [statted, state] = await Promise.all([
      Promise.all(
        entries
          .filter(file => file.endsWith('-daemon.log'))
          .map(async (file): Promise<LogFileInfo | null> => {
            const fullPath = join(logsDir, file);
            try {
              const stats = await stat(fullPath);
              return { file, path: fullPath, modified: stats.mtime };
            } catch {
              return null;
            }
          }),
      ),
      statePromise,
    ]);

    const logs = statted
      .filter((item): item is LogFileInfo => item !== null)
      .sort((a, b) => b.modified.getTime() - a.modified.getTime());

    // Prefer the path persisted by the daemon if present (return 0th element if present)
    if (!state) {
      return logs.slice(0, Math.max(0, limit));
    }

    if (state.daemonLogPath) {
      const stats = await stat(state.daemonLogPath).catch(() => null);
      if (stats) {
        const persisted: LogFileInfo = {
          file: basename(state.daemonLogPath),
          path: state.daemonLogPath,
          modified: stats.mtime
        };
        const idx = logs.findIndex(l => l.path === persisted.path);
        if (idx >= 0) {
          const [found] = logs.splice(idx, 1);
          logs.unshift(found);
        } else {
          logs.unshift(persisted);
        }
      }
    }

    return logs.slice(0, Math.max(0, limit));
  } catch {
    return [];
  }
}

/**
 * Get the most recent daemon log file, or null if none exist.
 */
export async function getLatestDaemonLog(): Promise<LogFileInfo | null> {
  const [latest] = await listDaemonLogFiles(1);
  return latest || null;
}
