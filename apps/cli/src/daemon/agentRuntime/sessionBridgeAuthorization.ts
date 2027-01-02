import type { RequesterLaunchCatalogDemand } from './requesterLaunchCatalogs';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { chmod, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import {
  HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
  HAPPIER_SESSION_LAUNCH_SECRET_VALUES_ENV_KEY,
  encodeSessionLaunchSecretValues,
} from '@/agent/runtime/session/process/agentRuntimeRunnerEnvironment';
export { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/agent/runtime/session/process/agentRuntimeRunnerEnvironment';
import {
  AgentRuntimeDaemonSessionDescriptorV1Schema,
  AgentRuntimeRunnerBootstrapV1Schema,
  type AgentRuntimeRunnerBootstrapLaunchV1,
  type AgentRuntimeRunnerBootstrapV1,
  HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY,
  type AgentRuntimeDaemonSessionDescriptorV1,
} from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import {
  hashPrivateBearer,
  readPrivateBearerFile,
  removePrivateBearerFile,
  replacePrivateBearerFile,
  verifyPrivateBearer,
  writePrivateBearerFile,
} from '@/daemon/privateBearerFile';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import {
  AgentSessionRunnerBindingV1Schema,
  type AgentSessionRunnerBindingV1,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import {
  readCurrentPluginHardRevocationRevision,
} from '@/plugins/store/registry/generationStore';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import {
  verifyProcessLiveness,
  type VerifiedProcessLiveness,
} from '@/daemon/processIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { processGenerationProvesReuse, processIdentityMatches } from '@happier-dev/cli-common/processInstance';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import {
  resolveSessionRunnerEntrypointIdentityFromProcessCommand,
} from '@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity';

type PublicReleaseRing = Parameters<typeof resolveReleaseRingScopedBasename>[1];

const AgentRuntimeDaemonServiceAuthorityDocumentV2Schema = z.strictObject({
  v: z.literal(2),
  sessionId: asHostProtocolZod(SessionIdSchema),
  runner: z.strictObject({
    pid: z.number().check(z.int(), z.positive()),
    processStartTimeMs: z.number().check(z.int(), z.nonnegative()),
    processCommandHash: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
    snapshotIdentity: z.string().check(z.trim(), z.minLength(1), z.maxLength(2_048)),
  }),
  pluginHardRevocationRevision:
    z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  retainedAgent: AgentSessionRunnerBindingV1Schema,
  httpPort: z.number().check(z.int(), z.minimum(1), z.maximum(65_535)),
  capability: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
});

export type AgentRuntimeDaemonServiceAuthorityDocumentV2 = z.infer<
  typeof AgentRuntimeDaemonServiceAuthorityDocumentV2Schema
>;

export type AgentRuntimeDaemonServiceAuthorityRunnerIdentity = Readonly<
  AgentRuntimeDaemonServiceAuthorityDocumentV2['runner']
>;

const AUTHORITY_MUTATION_LOCK_TIMEOUT_MS = 5_000;
const AUTHORITY_MUTATION_LOCK_STALE_AFTER_MS = 30_000;
const AUTHORITY_FILE_BASENAME_PATTERN =
  /^\d+-[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/iu;

export type ForegroundAgentRuntimeBootstrapAuthorization = Readonly<{
  capabilityHash: string;
  descriptor: AgentRuntimeDaemonSessionDescriptorV1;
  foregroundAdmissionFilePath: string;
  bootstrapFilePath: string;
  authorityFilePath: string;
}>;

export type RunnerAgentSessionBootstrapAuthorization = Readonly<{
  descriptor: AgentRuntimeDaemonSessionDescriptorV1;
  bootstrapFilePath: string;
  authorityFilePath: string;
  /** The exact content written to `bootstrapFilePath` (carried to a session host instead of re-read). */
  bootstrap?: AgentRuntimeRunnerBootstrapV1;
}>;

type AgentRuntimeDaemonServiceAuthorityPathInput = Readonly<{
  happyHomeDir: string;
  publicReleaseRing: PublicReleaseRing;
}>;

export type AgentRuntimeDaemonServiceAuthorityExpectedInput =
  AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{
    path: string;
    sessionId: string;
    runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity;
    retainedAgent: AgentSessionRunnerBindingV1;
    /** Host-local selector for a daemon-issued child executable snapshot. */
    executionRunSnapshotId?: string | ((endpoint: AgentRuntimeDaemonServiceAuthorityDocumentV2, signal?: AbortSignal) => Promise<string>);
  }>;

function resolveAgentRuntimeDaemonServiceAuthorityDir(
  input: AgentRuntimeDaemonServiceAuthorityPathInput,
): string {
  return resolve(
    input.happyHomeDir,
    'tmp',
    resolveReleaseRingScopedBasename(
      'agent-runtime-daemon-service-authorities',
      input.publicReleaseRing,
    ),
  );
}

function isExpectedAuthorityPath(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{ path: string }>,
): boolean {
  const expectedDir =
    resolveAgentRuntimeDaemonServiceAuthorityDir(input);
  const path = resolve(input.path);
  return dirname(path) === expectedDir
    && AUTHORITY_FILE_BASENAME_PATTERN.test(basename(path));
}

async function ensurePrivateAuthorityDir(
  input: AgentRuntimeDaemonServiceAuthorityPathInput,
): Promise<string> {
  const authorityDir =
    resolveAgentRuntimeDaemonServiceAuthorityDir(input);
  try {
    const existing = await lstat(authorityDir);
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error('agent_runtime_daemon_service_authority_path_unsafe');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await mkdir(authorityDir, { recursive: true, mode: 0o700 });
  }
  const beforeMode = await lstat(authorityDir);
  if (beforeMode.isSymbolicLink() || !beforeMode.isDirectory()) {
    throw new Error('agent_runtime_daemon_service_authority_path_unsafe');
  }
  try {
    await chmod(authorityDir, 0o700);
  } catch {
    // Windows confinement is supplied by the owning Happier runtime root.
  }
  const afterMode = await lstat(authorityDir);
  const currentUid =
    typeof process.getuid === 'function' ? process.getuid() : null;
  const expectedRealAuthorityDir = join(
    await realpath(resolve(input.happyHomeDir)),
    'tmp',
    resolveReleaseRingScopedBasename(
      'agent-runtime-daemon-service-authorities',
      input.publicReleaseRing,
    ),
  );
  if (
    afterMode.isSymbolicLink()
    || !afterMode.isDirectory()
    || (
      process.platform !== 'win32'
      && (afterMode.mode & 0o777) !== 0o700
    )
    || (currentUid !== null && afterMode.uid !== currentUid)
    || await realpath(authorityDir) !== expectedRealAuthorityDir
  ) {
    throw new Error('agent_runtime_daemon_service_authority_path_unsafe');
  }
  return authorityDir;
}

async function withAuthorityMutationLock<T>(
  path: string,
  operation: () => Promise<T>,
): Promise<T> {
  return await withJsonOwnerFileLock({
    lockPath: `${path}.lock`,
    timeoutMs: AUTHORITY_MUTATION_LOCK_TIMEOUT_MS,
    staleAfterMs: AUTHORITY_MUTATION_LOCK_STALE_AFTER_MS,
    errorCode:
      'agent_runtime_daemon_service_authority_lock_timeout',
  }, operation);
}

export async function createAgentRuntimeDaemonServiceAuthorityPath(
  input: AgentRuntimeDaemonServiceAuthorityPathInput,
): Promise<string> {
  const authorityDir = await ensurePrivateAuthorityDir(input);
  return join(authorityDir, `${process.pid}-${randomUUID()}.json`);
}

function createDaemonServiceCapability(): string {
  return randomBytes(32).toString('base64url');
}

// Capture the revocation revision at claim, after the registry lease was taken.
// Publication on a later listener still checks that claim-time revision.
export async function retainForegroundDaemonServiceAuthority(
  input: AgentRuntimeDaemonServiceAuthorityExpectedInput,
) {
  const expectedPluginHardRevocationRevision = await readCurrentPluginHardRevocationRevision({
    paths: resolvePluginStorePaths({ happyHomeDir: input.happyHomeDir }),
    pluginId: input.retainedAgent.pluginId,
  });
  const capability = createDaemonServiceCapability();
  return Object.freeze({
    capabilityDigest: hashPrivateBearer(capability),
    publish: (httpPort: number) => publishAgentRuntimeDaemonServiceAuthority({
      ...input, httpPort, capability, expectedPluginHardRevocationRevision,
    }),
  });
}

export async function publishAgentRuntimeDaemonServiceAuthority(
  input: AgentRuntimeDaemonServiceAuthorityExpectedInput & Readonly<{
    httpPort: number;
    capability?: string;
    expectedPluginHardRevocationRevision?: number;
    readPluginHardRevocationRevision?: (
      pluginId: string,
    ) => Promise<number>;
  }>,
): Promise<Readonly<{
  path: string;
  capabilityDigest: string;
  document: AgentRuntimeDaemonServiceAuthorityDocumentV2;
}>> {
  await ensurePrivateAuthorityDir(input);
  if (!isExpectedAuthorityPath(input)) {
    throw new Error(
      'agent_runtime_daemon_service_authority_path_unsafe',
    );
  }
  const readPluginHardRevocationRevision =
    input.readPluginHardRevocationRevision
    ?? (async (pluginId: string) =>
      await readCurrentPluginHardRevocationRevision({
        paths: resolvePluginStorePaths({
          happyHomeDir: input.happyHomeDir,
        }),
        pluginId,
      }));
  const pluginId = input.retainedAgent.pluginId;
  const pluginHardRevocationRevision =
    input.expectedPluginHardRevocationRevision
    ?? await readPluginHardRevocationRevision(pluginId);
  if (
    await readPluginHardRevocationRevision(pluginId)
      !== pluginHardRevocationRevision
  ) {
    throw new Error(
      'Runner Agent daemon-service authority is hard-revoked before publication',
    );
  }
  const document =
    AgentRuntimeDaemonServiceAuthorityDocumentV2Schema.parse({
      v: 2,
      sessionId: input.sessionId,
      runner: input.runner,
      pluginHardRevocationRevision,
      retainedAgent: input.retainedAgent,
      httpPort: input.httpPort,
      capability:
        input.capability ?? createDaemonServiceCapability(),
    });
  const { retainedAgentSourceMatchesRunner } = await import('@/plugins/runtime/retainedPluginSourceAttestation');
  if (!retainedAgentSourceMatchesRunner(document.runner.snapshotIdentity, document.retainedAgent)) {
    throw new Error('Runner Agent bundled source custody does not match its runner snapshot');
  }
  await withAuthorityMutationLock(input.path, async () => {
    await replacePrivateBearerFile({
      path: input.path,
      contents: `${JSON.stringify(document)}\n`,
      // Only the exact live runner can use this authority, including after daemon replacement.
      durability: 'cache',
    });
  });
  if (
    await readPluginHardRevocationRevision(pluginId)
      !== pluginHardRevocationRevision
  ) {
    await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
      happyHomeDir: input.happyHomeDir,
      publicReleaseRing: input.publicReleaseRing,
      path: input.path,
      capabilityDigest: hashPrivateBearer(document.capability),
    }).catch(() => false);
    throw new Error(
      'Runner Agent daemon-service authority was hard-revoked during publication',
    );
  }
  return Object.freeze({
    path: input.path,
    capabilityDigest: hashPrivateBearer(document.capability),
    document,
  });
}

export async function readAgentRuntimeDaemonServiceAuthority(
  input: AgentRuntimeDaemonServiceAuthorityExpectedInput,
): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | null> {
  const value = await inspectAgentRuntimeDaemonServiceAuthority(input);
  return value === 'absent' ? null : value;
}

/** Missing publication can wait. A document that failed verification cannot. */
export async function inspectAgentRuntimeDaemonServiceAuthority(
  input: AgentRuntimeDaemonServiceAuthorityExpectedInput,
): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | 'absent' | null> {
  const value = await inspectStrictAgentRuntimeDaemonServiceAuthorityDocument(input);
  if (value === 'absent' || value === null) return value;
  if (
    value.sessionId !== input.sessionId.trim()
    || !processIdentityMatches(input.runner, value.runner)
    || value.runner.snapshotIdentity
      !== input.runner.snapshotIdentity
    || !isDeepStrictEqual(value.retainedAgent, input.retainedAgent)
  ) {
    return null;
  }
  return value;
}

async function readStrictAgentRuntimeDaemonServiceAuthorityDocument(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{
    path: string;
  }>,
): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | null> {
  const value = await inspectStrictAgentRuntimeDaemonServiceAuthorityDocument(input);
  return value === 'absent' ? null : value;
}

async function inspectStrictAgentRuntimeDaemonServiceAuthorityDocument(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{ path: string }>,
): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | 'absent' | null> {
  try {
    const authorityDir = await ensurePrivateAuthorityDir(input);
    if (!isExpectedAuthorityPath(input) || dirname(resolve(input.path)) !== authorityDir) {
      return null;
    }
    let contents: string;
    try {
      contents = await readPrivateBearerFile(input.path, { atomicSnapshot: true });
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : null;
    }
    const document =
      createStoredReadSchema(AgentRuntimeDaemonServiceAuthorityDocumentV2Schema).safeParse(JSON.parse(contents));
    const { retainedAgentSourceMatchesRunner } = await import('@/plugins/runtime/retainedPluginSourceAttestation');
    if (
      !document.success
      || !retainedAgentSourceMatchesRunner(
        document.data.runner.snapshotIdentity,
        document.data.retainedAgent,
      )
    ) return null;
    return document.data;
  } catch {
    return null;
  }
}

async function verifyAuthorityRunnerLiveness(
  runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity,
): Promise<VerifiedProcessLiveness> {
  return await verifyProcessLiveness({
    pid: runner.pid,
    processStartTimeMs: runner.processStartTimeMs,
    verifyIdentity: async (pid, identity) => {
      if (!identity || identity.pid !== pid) return 'unknown';
      if (processGenerationProvesReuse(runner.processStartTimeMs, identity.processStartTimeMs)) {
        return 'proven_reused';
      }
      if (
        !processIdentityMatches(runner, {
          pid: identity.pid,
          processStartTimeMs: identity.processStartTimeMs,
          processCommandHash: hashProcessCommand(identity.command),
        })
      ) {
        return 'unknown';
      }
      const snapshot =
        resolveSessionRunnerEntrypointIdentityFromProcessCommand(
          identity.command,
          identity.executablePath,
        );
      return snapshot.status === 'known'
        && snapshot.comparableId === runner.snapshotIdentity
        ? 'verified'
        : 'unknown';
    },
  });
}

/**
 * The private authority document is the exact-G custody source before its
 * runner has a session marker. It can only retain bytes; public or private
 * effects still require their separate currentness and bearer checks.
 */
export async function readLiveRunnerAgentDaemonServiceAuthorityRetainedGenerationIds(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{
    verifyRunnerLiveness?: (
      runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity,
    ) => Promise<VerifiedProcessLiveness>;
  }>,
): Promise<ReadonlySet<string>> {
  let entries: Dirent[];
  try {
    entries = await readdir(
      await ensurePrivateAuthorityDir(input),
      { withFileTypes: true },
    );
  } catch {
    return new Set();
  }
  const retained = new Set<string>();
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (
      !entry.isFile()
      || !AUTHORITY_FILE_BASENAME_PATTERN.test(entry.name)
    ) {
      continue;
    }
    const document = await readStrictAgentRuntimeDaemonServiceAuthorityDocument({
      ...input,
      path: join(
        resolveAgentRuntimeDaemonServiceAuthorityDir(input),
        entry.name,
      ),
    });
    if (!document) continue;
    let liveness: VerifiedProcessLiveness;
    try {
      liveness = await (
        input.verifyRunnerLiveness
        ?? verifyAuthorityRunnerLiveness
      )(document.runner);
    } catch {
      liveness = {
        status: 'unknown',
        pid: document.runner.pid,
        processStartTimeMs: document.runner.processStartTimeMs,
      };
    }
    if (
      liveness.status === 'verified_stopped'
      && liveness.pid === document.runner.pid
      && liveness.processStartTimeMs
        === document.runner.processStartTimeMs
    ) {
      continue;
    }
    if (document.retainedAgent.sourceCustody.kind === 'managed') {
      retained.add(
        document.retainedAgent.sourceCustody.immutableGenerationId,
      );
    }
  }
  return retained;
}

export async function readCurrentRunnerAgentRuntimeDaemonServiceAuthority(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{
    path: string;
    expectedSessionId?: string;
  }>,
): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | null> {
  const document =
    await readStrictAgentRuntimeDaemonServiceAuthorityDocument(input);
  if (
    !document
    || document.runner.pid !== process.pid
    || (
      input.expectedSessionId !== undefined
      && document.sessionId !== input.expectedSessionId.trim()
    )
  ) {
    return null;
  }
  const processIdentity =
    await readProcessIdentityByPid(process.pid);
  if (
    !processIdentity
    || !processIdentityMatches(document.runner, {
      pid: processIdentity.pid,
      processStartTimeMs: processIdentity.processStartTimeMs,
      processCommandHash: hashProcessCommand(processIdentity.command),
    })
  ) {
    return null;
  }
  const snapshot =
    resolveSessionRunnerEntrypointIdentityFromProcessCommand(
      processIdentity.command,
      processIdentity.executablePath,
    );
  if (
    snapshot.status !== 'known'
    || snapshot.comparableId
      !== document.runner.snapshotIdentity
  ) {
    return null;
  }
  return document;
}

export async function readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{
    path: string;
    sessionId: string;
    runner: Readonly<{
      pid: number;
      processStartTimeMs: number;
      processCommandHash: string;
    }>;
  }>,
): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | null> {
  try {
    const document = await readStrictAgentRuntimeDaemonServiceAuthorityDocument(input);
    if (!document) return null;
    if (
      document.sessionId !== input.sessionId
      || !processIdentityMatches(document.runner, input.runner)
      || !document.retainedAgent
    ) {
      return null;
    }
    return document;
  } catch {
    return null;
  }
}

export async function removeAgentRuntimeDaemonServiceAuthorityIfOwned(
  input: AgentRuntimeDaemonServiceAuthorityPathInput & Readonly<{
    path: string;
    capabilityDigest: string;
  }>,
): Promise<boolean> {
  await ensurePrivateAuthorityDir(input);
  if (!isExpectedAuthorityPath(input)) return false;
  return await withAuthorityMutationLock(input.path, async () => {
    try {
      const document =
        createStoredReadSchema(AgentRuntimeDaemonServiceAuthorityDocumentV2Schema).safeParse(
          JSON.parse(await readPrivateBearerFile(input.path)),
        );
      if (
        !document.success
        || !verifyPrivateBearer({
          provided: document.data.capability,
          expectedHash: input.capabilityDigest,
        })
      ) {
        return false;
      }
      await removePrivateBearerFile(input.path);
      return true;
    } catch {
      return false;
    }
  });
}

export function hashAgentRuntimeSessionBridgeToken(token: string): string {
  return hashPrivateBearer(token);
}

export function verifyAgentRuntimeSessionBridgeToken(params: Readonly<{
  providedToken: string;
  expectedTokenHash: string;
}>): boolean {
  return verifyPrivateBearer({
    provided: params.providedToken,
    expectedHash: params.expectedTokenHash,
  });
}

export async function createRunnerAgentSessionBootstrapAuthorization(
  params: Readonly<{
    happyHomeDir: string;
    publicReleaseRing: PublicReleaseRing;
    descriptor: AgentRuntimeDaemonSessionDescriptorV1;
    launch?: AgentRuntimeRunnerBootstrapLaunchV1;
    requesterCatalogs?: RequesterLaunchCatalogDemand;
    admittedPermission?: AgentRuntimeRunnerBootstrapV1['admittedPermission'];
    transcriptSecretValues?: readonly string[];
  }>,
): Promise<Readonly<{
  authorization: RunnerAgentSessionBootstrapAuthorization;
  childEnv: Readonly<Record<
    | typeof HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY
    | typeof HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
    string
  >> & Readonly<Partial<Record<typeof HAPPIER_SESSION_LAUNCH_SECRET_VALUES_ENV_KEY, string>>>;
  cleanupBootstrapFile(): Promise<void>;
}>> {
  const descriptor =
    AgentRuntimeDaemonSessionDescriptorV1Schema.parse(
      params.descriptor,
    );
  const dir = join(
    params.happyHomeDir,
    'tmp',
    resolveReleaseRingScopedBasename(
      'runner-agent-session-bootstraps',
      params.publicReleaseRing,
    ),
  );
  const bootstrapFilePath = join(
    dir,
    `${process.pid}-${randomUUID()}.bootstrap.json`,
  );
  const authorityFilePath =
    await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: params.happyHomeDir,
      publicReleaseRing: params.publicReleaseRing,
    });
  const { projectRequesterLaunchCatalogs } = await import('./requesterLaunchCatalogs');
  const bootstrap = AgentRuntimeRunnerBootstrapV1Schema.parse({ v: 1, descriptor, ...(params.launch ? { launch: params.launch } : {}),
    requesterCatalogs: projectRequesterLaunchCatalogs(params.requesterCatalogs),
    ...(params.admittedPermission ? { admittedPermission: params.admittedPermission } : {}) });
  await writePrivateBearerFile({
    path: bootstrapFilePath,
    contents: `${JSON.stringify(bootstrap)}\n`,
  });
  return Object.freeze({
    authorization: Object.freeze({
      descriptor,
      bootstrapFilePath,
      authorityFilePath,
      bootstrap,
    }),
    childEnv: Object.freeze({
      [HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]:
        bootstrapFilePath,
      [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]:
        authorityFilePath,
      ...(params.transcriptSecretValues?.length ? {
        [HAPPIER_SESSION_LAUNCH_SECRET_VALUES_ENV_KEY]: encodeSessionLaunchSecretValues(params.transcriptSecretValues),
      } : {}),
    }),
    cleanupBootstrapFile: async () => {
      await removePrivateBearerFile(bootstrapFilePath)
        .catch(() => undefined);
    },
  });
}

export async function createForegroundAgentRuntimeBootstrapAuthorization(params: Readonly<{
  happyHomeDir: string;
  publicReleaseRing: PublicReleaseRing;
  capability: string;
  descriptor: AgentRuntimeDaemonSessionDescriptorV1;
  launch?: AgentRuntimeRunnerBootstrapLaunchV1;
  requesterCatalogs?: RequesterLaunchCatalogDemand;
}>): Promise<Readonly<{
  authorization: ForegroundAgentRuntimeBootstrapAuthorization;
  childEnv: Readonly<Record<
    | typeof HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY
    | typeof HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
    string
  >>;
  cleanupBootstrapFiles(): Promise<void>;
}>> {
  const capability = params.capability.trim();
  if (!capability) {
    throw new Error('Foreground Agent runtime capability is required');
  }
  const descriptor = AgentRuntimeDaemonSessionDescriptorV1Schema.parse(params.descriptor);
  const dir = join(
    params.happyHomeDir,
    'tmp',
    resolveReleaseRingScopedBasename(
      'foreground-agent-runtime-bootstraps',
      params.publicReleaseRing,
    ),
  );
  const bootstrapFilePath = join(
    dir,
    `${process.pid}-${randomUUID()}.bootstrap.json`,
  );
  const foregroundAdmissionFilePath = join(
    dir,
    `${process.pid}-${randomUUID()}.foreground.json`,
  );
  const authorityFilePath =
    await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: params.happyHomeDir,
      publicReleaseRing: params.publicReleaseRing,
    });
  await writePrivateBearerFile({
    path: foregroundAdmissionFilePath,
    contents: `${JSON.stringify({
      v: 1,
      capability,
      descriptor,
    })}\n`,
  });
  const { projectRequesterLaunchCatalogs } = await import('./requesterLaunchCatalogs');
  await writePrivateBearerFile({
    path: bootstrapFilePath,
    contents: `${JSON.stringify(AgentRuntimeRunnerBootstrapV1Schema.parse({ v: 1, descriptor, ...(params.launch ? { launch: params.launch } : {}),
      requesterCatalogs: projectRequesterLaunchCatalogs(params.requesterCatalogs) }))}\n`,
  });
  return Object.freeze({
    authorization: Object.freeze({
      capabilityHash: hashAgentRuntimeSessionBridgeToken(capability),
      descriptor,
      foregroundAdmissionFilePath,
      bootstrapFilePath,
      authorityFilePath,
    }),
    childEnv: Object.freeze({
      [HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]:
        bootstrapFilePath,
      [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]:
        authorityFilePath,
    }),
    cleanupBootstrapFiles: async () => {
      await removePrivateBearerFile(
        foregroundAdmissionFilePath,
      ).catch(() => undefined);
      await removePrivateBearerFile(bootstrapFilePath).catch(() => undefined);
    },
  });
}
