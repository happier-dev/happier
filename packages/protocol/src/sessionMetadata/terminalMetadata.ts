import { z } from 'zod';
import { WINDOWS_REMOTE_SESSION_LAUNCH_MODES } from './windowsRemoteSessionLaunchMode.js';
import { lazySchema } from '../lazySchema.js';

/**
 * Session terminal attachment metadata (stored in encrypted `session.metadata`).
 *
 * Keep schemas permissive (passthrough) for forward compatibility.
 * Use factory forms for nohoist/multi-Zod repos.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Hosts that released UIs reject in `terminal.mode` and `terminal.requested` (Herdr through
 * ui-web-v0.2.12, herdr-core and agent-manager through every release before them). The wire
 * carries them as `plain` plus an additive `hostKind`/`requestedHostKind`; see
 * projectSessionMetadataForWire.
 */
const WIRE_PROJECTED_TERMINAL_HOSTS: ReadonlySet<unknown> = new Set(['herdr', 'herdr_core', 'agent_manager']);

function normalizeTerminalWireSelectors(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const { hostKind, requestedHostKind, ...terminal } = value;
  return {
    ...terminal,
    ...(WIRE_PROJECTED_TERMINAL_HOSTS.has(hostKind)
      ? (terminal.mode === 'plain' ? { mode: hostKind } : {})
      : (hostKind === undefined ? {} : { hostKind })),
    ...(WIRE_PROJECTED_TERMINAL_HOSTS.has(requestedHostKind)
      ? (terminal.requested === 'plain' ? { requested: requestedHostKind } : {})
      : (requestedHostKind === undefined ? {} : { requestedHostKind })),
  };
}

export function createHerdrTerminalMetadataSchema(zod: typeof z) {
  return zod.object({
    sessionName: zod.string(),
    socketPath: zod.string(),
    terminalId: zod.string(),
    paneId: zod.string().optional(),
  });
}

/** A herdr-core terminal: `terminalId` is its address (`t7`), stable for the life of that core. */
export function createHerdrCoreTerminalMetadataSchema(zod: typeof z) {
  return zod.object({
    sessionName: zod.string(),
    socketPath: zod.string(),
    terminalId: zod.string(),
  });
}

type HerdrCoreTerminalIdentity = z.infer<ReturnType<typeof createHerdrCoreTerminalMetadataSchema>>;

/** Resolve the usable attachment identity while leaving the stored metadata shape unchanged. */
export function normalizeHerdrCoreTerminalIdentity(
  identity: Partial<HerdrCoreTerminalIdentity> | null | undefined,
): HerdrCoreTerminalIdentity | null {
  const sessionName = identity?.sessionName?.trim();
  const socketPath = identity?.socketPath?.trim();
  const terminalId = identity?.terminalId?.trim();
  if (!sessionName || !socketPath || !terminalId) return null;
  return { sessionName, socketPath, terminalId };
}

/**
 * The session name of a person's own terminal that a terminal-started session runs in. It names the
 * terminal's program, not just its address, so a program Core starts there later is not the session's,
 * and the runner's process group, which owns the local foreground viewer.
 * Happier never labels, ends or removes such a terminal.
 */
export function adoptedHerdrCoreSessionName(adopted: Readonly<{ address: string; pid: number; processGroup: number }>): string {
  return `adopted-${adopted.address}-${adopted.pid}-${adopted.processGroup}`;
}

export function parseAdoptedSessionName(sessionName: string): Readonly<{ address: string; pid: number; processGroup: number }> | null {
  const match = /^adopted-(.+)-(\d+)-(\d+)$/.exec(sessionName);
  return match ? { address: match[1]!, pid: Number(match[2]), processGroup: Number(match[3]) } : null;
}

export function createSessionTerminalMetadataSchema(zod: typeof z) {
  const terminalModeSchema = zod.enum(['plain', 'tmux', 'zellij', 'herdr', 'herdr_core', 'agent_manager', 'windows_terminal', 'windows_console']);
  const requestedModeSchema = zod.enum(['plain', 'tmux', 'zellij', 'herdr', 'herdr_core', 'agent_manager', ...WINDOWS_REMOTE_SESSION_LAUNCH_MODES]);
  const schema = zod
    .object({
      // Optional only for compatibility with retirement tombstones written by the
      // first attachment-bound serviceability writer before it preserved host mode.
      mode: terminalModeSchema.optional(),
      requested: requestedModeSchema.optional(),
      fallbackReason: zod.string().optional(),
      controlServiceabilityV1: zod.object({
        v: zod.literal(1),
        attachmentId: zod.string().optional(),
        state: zod.enum(['servable', 'recoverable_unservable', 'unknown']),
        observedAt: zod.number(),
        reason: zod.string().optional(),
        retired: zod.boolean().optional(),
      }).passthrough().optional(),
      tmux: zod
        .object({
          target: zod.string(),
          tmpDir: zod.string().nullable().optional(),
        })
        .optional(),
      zellij: zod
        .object({
          sessionName: zod.string(),
          paneId: zod.string().optional(),
          /** Socket-root attestation for hosts written by the v1 terminal-host metadata writer. */
          socketDirV1: zod.string().optional(),
        })
        .optional(),
      herdr: createHerdrTerminalMetadataSchema(zod).optional(),
      herdrCore: createHerdrCoreTerminalMetadataSchema(zod).optional(),
      agentManager: zod
        .object({
          /** agent-manager's tmux session for the row (`am_<terminalId>`) on its private server. */
          sessionName: zod.string(),
          socketPath: zod.string(),
          terminalId: zod.string(),
          paneId: zod.string().optional(),
        })
        .optional(),
      windows: zod
        .object({
          host: zod.enum(['windows_terminal', 'console']),
          windowId: zod.string().optional(),
          pid: zod.number().int().optional(),
          title: zod.string().optional(),
        })
        .optional(),
    })
    .passthrough()
    .superRefine((terminal, ctx) => {
      if (terminal.mode !== undefined) return;
      if (terminal.controlServiceabilityV1?.retired === true) return;
      ctx.addIssue({
        code: 'custom',
        path: ['mode'],
        message: 'Terminal mode is required outside legacy retirement tombstones',
      });
    });
  return zod.preprocess(normalizeTerminalWireSelectors, schema);
}

export const SessionTerminalMetadataSchema = lazySchema(() => createSessionTerminalMetadataSchema(z));
export type SessionTerminalMetadata = z.infer<typeof SessionTerminalMetadataSchema>;

/**
 * Released UIs through ui-web-v0.2.12 reject unknown values in both terminal
 * enums, rejecting the entire Session metadata. Keep those enum fields readable
 * and carry the actual and requested Herdr, herdr-core or agent-manager host as additive
 * passthrough properties. Domain readers immediately normalize them; they are never
 * a second selector.
 */
export function projectSessionMetadataForWire(metadata: unknown): unknown {
  if (!isRecord(metadata) || !isRecord(metadata.terminal)) return metadata;
  const terminal = normalizeTerminalWireSelectors(metadata.terminal);
  if (!isRecord(terminal)) return metadata;
  return {
    ...metadata,
    terminal: {
      ...terminal,
      ...(WIRE_PROJECTED_TERMINAL_HOSTS.has(terminal.mode) ? { mode: 'plain', hostKind: terminal.mode } : {}),
      ...(WIRE_PROJECTED_TERMINAL_HOSTS.has(terminal.requested)
        ? { requested: 'plain', requestedHostKind: terminal.requested }
        : {}),
    },
  };
}

export function normalizeSessionMetadataForRead<T extends { terminal?: unknown }>(
  metadata: T,
): Omit<T, 'terminal'> & { terminal?: SessionTerminalMetadata };
export function normalizeSessionMetadataForRead<T extends { terminal?: unknown }>(
  metadata: T | null,
): (Omit<T, 'terminal'> & { terminal?: SessionTerminalMetadata }) | null;
export function normalizeSessionMetadataForRead<T extends { terminal?: unknown }>(metadata: T | null) {
  if (metadata === null) return null;
  const { terminal, ...rest } = metadata;
  return terminal === undefined
    ? rest
    : { ...rest, terminal: SessionTerminalMetadataSchema.parse(terminal) };
}

export type TerminalControlServiceabilityPolicy = Readonly<{
  hostPresence: 'absent' | 'preserved' | 'retired';
  canRequestStop: boolean;
}>;

export function resolveTerminalControlServiceabilityPolicy(
  value: SessionTerminalMetadata['controlServiceabilityV1'] | null | undefined,
): TerminalControlServiceabilityPolicy {
  if (!value || value.v !== 1) {
    return { hostPresence: 'absent', canRequestStop: false };
  }
  if (value.retired === true) {
    return { hostPresence: 'retired', canRequestStop: false };
  }
  const hasAttachmentId = typeof value.attachmentId === 'string' && value.attachmentId.trim().length > 0;
  return {
    hostPresence: 'preserved',
    canRequestStop: hasAttachmentId
      && (value.state === 'servable' || value.state === 'recoverable_unservable'),
  };
}
