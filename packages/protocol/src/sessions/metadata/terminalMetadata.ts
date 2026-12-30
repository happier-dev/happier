import { AgentIdV1Schema } from '../../agents/agentIdV1.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { z } from '../../zodRuntimePolicy.js';
import { NativeExternalTranscriptSourceSchema } from './runtimeDescriptorV1.js';
import { WINDOWS_REMOTE_SESSION_LAUNCH_MODES } from './windowsRemoteSessionLaunchMode.js';

/**
 * Session terminal attachment metadata (stored in encrypted `session.metadata`).
 *
 * Keep schemas permissive (passthrough) for forward compatibility.
 * Use factory forms for nohoist/multi-Zod repos.
 */

type TerminalMetadataContext = 'legacy' | 'owner';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Realized hosts the released ui-web-v0.2.12 terminal enum rejects; flat wire metadata carries them as `plain` + `hostKind`. */
const EXTENDED_TERMINAL_HOSTS = ['herdr', 'herdr_core', 'agent_manager'] as const;
const WIRE_PROJECTED_HOST_MODES: readonly unknown[] = [...EXTENDED_TERMINAL_HOSTS, 'pty'];
const WIRE_PROJECTED_REQUESTED_HOSTS: readonly unknown[] = EXTENDED_TERMINAL_HOSTS;

function normalizeTerminalWireSelectors(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const { hostKind, requestedHostKind, ...terminal } = value;
  return {
    ...terminal,
    ...(WIRE_PROJECTED_HOST_MODES.includes(hostKind)
      ? (terminal.mode === 'plain' ? { mode: hostKind } : {})
      : (hostKind === undefined ? {} : { hostKind })),
    ...(WIRE_PROJECTED_REQUESTED_HOSTS.includes(requestedHostKind)
      ? (terminal.requested === 'plain' ? { requested: requestedHostKind } : {})
      : (requestedHostKind === undefined ? {} : { requestedHostKind })),
  };
}

const nativeWriterStopIdentity = {
  sessionId: NonBlankOpaqueIdentifierSchema,
  agentId: AgentIdV1Schema,
  address: NativeExternalTranscriptSourceSchema,
  pid: z.number().check(z.int(), z.minimum(1)),
  startedAtMs: z.number().check(z.int(), z.minimum(0)),
};

export function createSessionTerminalControlServiceabilityV1Schema(zod: typeof z, context: TerminalMetadataContext = 'legacy') {
  return zod.looseObject({
    v: zod.literal(1),
    attachmentId: zod.optional((context === 'owner' ? zod.string().check(zod.maxLength(2_000)) : zod.string())),
    state: zod.enum(['servable', 'recoverable_unservable', 'unknown']),
    observedAt: zod.number(),
    reason: zod.optional((context === 'owner' ? zod.string().check(zod.maxLength(20_000)) : zod.string())),
    retired: zod.optional(zod.boolean()),
    nativeWriterExitV1: zod.optional(zod.strictObject(nativeWriterStopIdentity)),
    // Stored readers predating the keyed report drop this entire field. An
    // unknown kind on the physical tuple would be dropped by those readers.
    nativeWriterSessionEndV1: zod.optional(zod.strictObject({
      kind: zod.literal('happier_managed_process_state'),
      ...nativeWriterStopIdentity,
    })),
  });
}

export const SessionTerminalControlServiceabilityV1Schema = createSessionTerminalControlServiceabilityV1Schema(z);

export function createHerdrTerminalMetadataSchema(zod: typeof z, context: TerminalMetadataContext = 'legacy') {
  const string = (maximum: number) => context === 'owner' ? zod.string().check(zod.maxLength(maximum)) : zod.string();
  const shape = {
    sessionName: string(20_000), socketPath: string(100_000),
    terminalId: string(2_000), paneId: zod.optional(string(2_000)),
  };
  return context === 'owner' ? zod.strictObject(shape) : zod.object(shape);
}

type HerdrTerminalIdentity = Readonly<{
  sessionName: string;
  socketPath: string;
  terminalId: string;
}>;

export function normalizeHerdrTerminalIdentity(
  identity: unknown,
): HerdrTerminalIdentity | null {
  if (!isRecord(identity)) return null;
  if (typeof identity.sessionName !== 'string'
    || typeof identity.socketPath !== 'string'
    || typeof identity.terminalId !== 'string') return null;
  const sessionName = identity.sessionName.trim();
  const socketPath = identity.socketPath.trim();
  const terminalId = identity.terminalId.trim();
  return sessionName && socketPath && terminalId ? { sessionName, socketPath, terminalId } : null;
}

export const normalizeHerdrCoreTerminalIdentity = normalizeHerdrTerminalIdentity;

/** A 0.2 borrowed Core terminal has a process-qualified identity and cannot be attached by Happier. */
export function isLegacyAdoptedHerdrCoreTerminal(terminal: SessionTerminalMetadata | null | undefined): boolean {
  if (terminal?.mode !== 'herdr_core') return false;
  const identity = normalizeHerdrCoreTerminalIdentity(terminal.herdrCore);
  return identity !== null && /^adopted-(.+)-(\d+)-(\d+)$/.test(identity.sessionName);
}

export function readZellijTerminalIdentity(identity: unknown) {
  if (!isRecord(identity) || typeof identity.sessionName !== 'string') return null;
  const sessionName = identity.sessionName.trim();
  if (!sessionName) return null;
  const paneId = typeof identity.paneId === 'string' ? identity.paneId.trim() : undefined;
  const socketDir = typeof identity.socketDirV1 === 'string' ? identity.socketDirV1.trim() : undefined;
  return { sessionName, ...(paneId ? { paneId } : {}), ...(socketDir ? { socketDir } : {}) };
}

export const AGENT_MANAGER_TERMINAL_ID_PATTERN = /^[0-9a-f]{8}$/;

export type AgentManagerTerminalIdentity = Readonly<{
  terminalId: string;
  sessionName: string;
  paneId: string;
  socketPath: string;
}>;

export function readAgentManagerTerminalIdentity(identity: unknown): AgentManagerTerminalIdentity | null {
  if (!isRecord(identity)) return null;
  const { terminalId, sessionName, paneId, socketPath } = identity;
  if (typeof terminalId !== 'string' || !AGENT_MANAGER_TERMINAL_ID_PATTERN.test(terminalId)
    || sessionName !== `am_${terminalId}`
    || typeof paneId !== 'string' || !/^@\d+$/.test(paneId)
    || typeof socketPath !== 'string' || !socketPath.startsWith('/') || socketPath.includes('\0')) return null;
  return { terminalId, sessionName, paneId, socketPath };
}



function createTerminalObjectSchema(zod: typeof z, context: TerminalMetadataContext) {
  // Owner envelopes retain their existing bounded, closed policy. Legacy flat
  // metadata remains a round-trip custodian with permissive presentation fields.
  const string = (ownerMax: number) => context === 'owner' ? zod.string().check(zod.maxLength(ownerMax)) : zod.string();
  const object = <T extends z.core.$ZodShape>(shape: T) => context === 'owner' ? zod.strictObject(shape) : zod.object(shape);
  // `pty`: the Agent runs in a Session-holder terminal (POSIX pty or Windows ConPTY), attached by Session id.
  const terminalModeSchema = zod.enum(['plain', 'tmux', 'zellij', ...EXTENDED_TERMINAL_HOSTS, 'windows_terminal', 'windows_console', 'pty']);
  const requestedModeSchema = zod.enum(['plain', 'tmux', 'zellij', ...EXTENDED_TERMINAL_HOSTS, ...WINDOWS_REMOTE_SESSION_LAUNCH_MODES]);
  return zod.object({
      mode: zod.optional(terminalModeSchema),
      requested: zod.optional(requestedModeSchema),
      fallbackReason: zod.optional(string(20_000)),
      controlServiceabilityV1: zod.optional(createSessionTerminalControlServiceabilityV1Schema(zod, context)),
      tmux: zod.optional(object({
        target: string(20_000),
        tmpDir: zod.optional(zod.nullable(string(100_000))),
      })),
      zellij: zod.optional(object({
        sessionName: string(20_000),
        paneId: zod.optional(string(2_000)),
        socketDirV1: zod.optional(string(100_000)),
      })),
      herdr: zod.optional(createHerdrTerminalMetadataSchema(zod, context)),
      herdrCore: zod.optional(object({
        sessionName: string(20_000),
        socketPath: string(100_000),
        terminalId: string(2_000),
      })),
      agentManager: zod.optional(object({
        sessionName: string(20_000),
        socketPath: string(100_000),
        terminalId: string(2_000),
        paneId: string(2_000),
      })),
      pty: zod.optional(object({ host: zod.enum(['holder']) })),
      windows: zod.optional(object({
        host: zod.enum(['windows_terminal', 'console']),
        windowId: zod.optional(string(2_000)),
        pid: zod.optional(zod.number().check(zod.int())),
        title: zod.optional(string(20_000)),
      })),
  });
}

function refineTerminalMode(value: { mode?: unknown; controlServiceabilityV1?: { retired?: boolean } }, ctx: z.core.$RefinementCtx) {
  if (value.mode === undefined && value.controlServiceabilityV1?.retired !== true) {
    ctx.addIssue({
      code: 'custom',
      path: ['mode'],
      message: 'Mode-less terminal metadata is accepted only for an explicitly retired legacy attachment',
    });
  }
}

function createOwnerTerminalSchema(zod: typeof z) {
  const schema = (<T extends z.ZodMiniObject>(schema: T) => zod.core.clone(schema, { ...schema._zod.def, catchall: zod.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(zod.extend(createTerminalObjectSchema(zod, 'owner'), {
    controlServiceabilityV1: zod.optional((<T extends z.ZodMiniObject>(schema: T) => zod.core.clone(schema, { ...schema._zod.def, catchall: zod.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(createSessionTerminalControlServiceabilityV1Schema(zod, 'owner'))),
  })).check(zod.superRefine(refineTerminalMode));
  return (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new zod.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(zod.transform(normalizeTerminalWireSelectors), schema);
}

function createLegacyTerminalSchema(zod: typeof z) {
  return (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new zod.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(zod.transform(normalizeTerminalWireSelectors), (<T extends z.ZodMiniObject>(schema: T) => zod.core.clone(schema, { ...schema._zod.def, catchall: zod.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(createTerminalObjectSchema(zod, 'legacy')).check(zod.superRefine(refineTerminalMode)));
}

export function createSessionTerminalMetadataSchema(zod: typeof z, context: 'owner'): ReturnType<typeof createOwnerTerminalSchema>;
export function createSessionTerminalMetadataSchema(zod: typeof z, context?: 'legacy'): ReturnType<typeof createLegacyTerminalSchema>;
export function createSessionTerminalMetadataSchema(zod: typeof z, context: TerminalMetadataContext = 'legacy') {
  return context === 'owner' ? createOwnerTerminalSchema(zod) : createLegacyTerminalSchema(zod);
}

export const SessionTerminalMetadataSchema = createSessionTerminalMetadataSchema(z);
export type SessionTerminalMetadata = z.infer<typeof SessionTerminalMetadataSchema>;

/** Flat metadata only: the released ui-web-v0.2.12 terminal enums reject extended hosts.
 * Additive selectors preserve its reader and round-trip writes; domain readers
 * normalize them immediately. Account-owned envelopes keep their strict shape.
 */
export function projectSessionMetadataForWire(metadata: unknown): unknown {
  if (!isRecord(metadata) || !isRecord(metadata.terminal)) return metadata;
  const terminal = normalizeTerminalWireSelectors(metadata.terminal);
  if (!isRecord(terminal)) return metadata;
  return {
    ...metadata,
    terminal: {
      ...terminal,
      ...(WIRE_PROJECTED_HOST_MODES.includes(terminal.mode) ? { mode: 'plain', hostKind: terminal.mode } : {}),
      ...(WIRE_PROJECTED_REQUESTED_HOSTS.includes(terminal.requested) ? { requested: 'plain', requestedHostKind: terminal.requested } : {}),
    },
  };
}

export function normalizeSessionMetadataForRead<T extends { terminal?: unknown }>(metadata: T): Omit<T, 'terminal'> & { terminal?: SessionTerminalMetadata };
export function normalizeSessionMetadataForRead<T extends { terminal?: unknown }>(metadata: T | null): (Omit<T, 'terminal'> & { terminal?: SessionTerminalMetadata }) | null;
export function normalizeSessionMetadataForRead<T extends { terminal?: unknown }>(metadata: T | null) {
  if (metadata === null) return null;
  const { terminal, ...rest } = metadata;
  return terminal === undefined ? rest : { ...rest, terminal: SessionTerminalMetadataSchema.parse(terminal) };
}

/**
 * The one reader for the terminal control-serviceability state held in owner metadata. Hosts hold
 * this evidence in different views (decoded owner metadata, the renderable list projection, the
 * CLI's decrypted row), so the shape is parsed here rather than per host: a malformed or
 * foreign-version envelope is `null` (no evidence), never a fabricated state.
 */
export function readSessionTerminalControlServiceabilityStateV1(
  value: unknown,
): 'servable' | 'recoverable_unservable' | 'unknown' | null {
  if (value === null || value === undefined) return null;
  const parsed = SessionTerminalControlServiceabilityV1Schema.safeParse(value);
  return parsed.success ? parsed.data.state : null;
}

/** The daemon retires a terminal with both the flag and this reason; the list's display projection carries only the reason. */
export function isSessionTerminalPermanentlyAbsent(
  value: SessionTerminalMetadata['controlServiceabilityV1'] | null | undefined,
): boolean {
  return value?.v === 1
    && (value.retired === true || (value.state === 'unknown' && value.reason === 'attachment_retired'));
}
