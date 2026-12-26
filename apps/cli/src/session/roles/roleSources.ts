import { createRoleSourceReaderV1, type RoleSourceReaderV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { roleSourcesUnavailableV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { projectRequesterRolesV1, type RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { resolveRoleSelectionV1, type ResolveRoleSelectionV1Result } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { PluginRoleContributionV1 } from '@happier-dev/protocol';
import { createCredentialedAccountArtifactStore, type createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { logger } from '@/ui/logger';

export type RoleSourceReaderParams = Readonly<{
  /** The protected Session runner receives Account entries from the daemon. */
  readAdmittedAccountSources?: RoleSourceReaderV1;
  artifactStore?: Pick<ReturnType<typeof createAccountArtifactStore>, 'read' | 'list'>;
  readPluginRoles?: () => readonly PluginRoleContributionV1[];
  accountId?: string;
  readRawAccountSettings?: () => Promise<Readonly<Record<string, unknown>>>;
}>;
export type RoleSourceReader = RoleSourceReaderV1;

/** Collect the Roles a start can carry when its computer cannot open the person's library. */
export async function readCliRequesterRoles(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  readOperation(): Promise<SavedSecretOperationContextV1>;
  roleIds?: ReadonlySet<string> | string;
  signal?: AbortSignal;
}>): Promise<RequesterRolesV1> {
  const { credentials, serverHttpBaseUrl, readOperation, roleIds, signal } = input;
  const [overrides, inventory] = await Promise.allSettled([
    runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => prepareActiveAccountRoleOverrides({ operationContext: await readOperation(), signal })),
    runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      const operation = await readOperation();
      return createRoleSourceReader({
        artifactStore: createCredentialedAccountArtifactStore(credentials),
        accountId: readAccountIdFromToken(credentials.token) ?? undefined,
        readRawAccountSettings: async () => {
          const settings = operation.readSnapshot()?.rawSettings;
          if (!settings) throw new Error('account_settings_content_unavailable');
          return settings;
        },
      })(signal, roleIds === undefined ? undefined : { roleIds: typeof roleIds === 'string' ? [roleIds] : [...roleIds] });
    }),
  ]);
  signal?.throwIfAborted();
  return projectRequesterRolesV1({ roleIds, ...(overrides.status === 'fulfilled' ? { overrides: overrides.value } : {}),
    ...(inventory.status === 'fulfilled' ? { inventory: inventory.value } : {}) });
}

/** Open the selected Role and its override under one start request's Account scope. */
export async function readAccountStartRoleSources(input: Readonly<{
  roleId: string;
  credentials: StoredCredentials;
  scopeKey: string;
  rawSettings?: Readonly<Record<string, unknown>>;
  operationContext?: SavedSecretOperationContextV1;
  serverUrl: string;
  signal?: AbortSignal;
}>) {
  return await runWithServerHttpBaseUrl(input.serverUrl, async () => {
    const overrides = await prepareActiveAccountRoleOverrides({ credentials: input.credentials,
      scopeKey: input.scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      operationContext: input.operationContext, signal: input.signal });
    if (overrides.status !== 'ready') return { ok: false as const, reason: 'role_overrides_unavailable' as const };
    const source = await createRoleSourceReader({ artifactStore: createCredentialedAccountArtifactStore(input.credentials),
      accountId: readAccountIdFromToken(input.credentials.token) ?? undefined,
      readRawAccountSettings: async () => input.rawSettings ?? {},
    })(input.signal, { roleIds: [input.roleId] });
    if (roleSourcesUnavailableV1(source)) return { ok: false as const, reason: 'role_source_incomplete' as const };
    return { ok: true as const, roleSourceInventory: source, settingsOverrides: overrides.overrides };
  });
}

export async function readAccountStartRoleSelection(
  input: Omit<Parameters<typeof readAccountStartRoleSources>[0], 'scopeKey'> & Readonly<{ scopeKey?: string }>,
): Promise<ResolveRoleSelectionV1Result> {
  const { scopeKey, roleId } = input;
  if (scopeKey) {
    const sources = await readAccountStartRoleSources({ ...input, scopeKey });
    if (sources.ok) return resolveRoleSelectionV1({ roleId, ...sources });
  }
  return { ok: false, refusal: { code: 'role_source_incomplete', roleId } };
}

/** One source reader for Action, prompt and permission role resolution. */
export function createRoleSourceReader(params: RoleSourceReaderParams): RoleSourceReader {
  const readPluginRoles = params.readPluginRoles ?? (async () => {
    const [{ readPluginRoleSources }, { readCurrentContributionRegistry }] = await Promise.all([
      import('@/plugins/projection/registry/roles'),
      import('@/agent/catalog/snapshot'),
    ]);
    return readPluginRoleSources(readCurrentContributionRegistry());
  });
  const { readAdmittedAccountSources, ...local } = params;
  const readLocal = createRoleSourceReaderV1({ ...local, readPluginRoles,
    ...(params.readRawAccountSettings ? { readRawAccountSettings: async () => {
      const startedAt = performance.now();
      try { return await params.readRawAccountSettings!(); }
      finally { logger.infoFile('[Session] Role source legacy settings timing', { durationMs: Math.round(performance.now() - startedAt) }); }
    } } : {}),
  });
  const read: RoleSourceReader = readAdmittedAccountSources ? async (signal, options) => {
    const [localInventory, accountInventory] = await Promise.all([
      readLocal(signal, options),
      readAdmittedAccountSources(signal, options),
    ]);
    return {
      status: localInventory.status === 'ready' && accountInventory.status === 'ready' ? 'ready' : 'partial',
      entries: [...localInventory.entries, ...accountInventory.entries],
      diagnostics: [...localInventory.diagnostics, ...accountInventory.diagnostics],
      ...(accountInventory.leftOut ? { leftOut: accountInventory.leftOut } : {}),
    };
  } : readLocal;
  const pending = new Map<AbortSignal | undefined, ReturnType<RoleSourceReader>>();
  return async (signal, options) => {
    signal?.throwIfAborted();
    // Selected reads are fresh and must never borrow a concurrent full catalog.
    if (options?.roleIds !== undefined) return read(signal, options);
    let current = pending.get(signal);
    if (!current) { current = read(signal); pending.set(signal, current); }
    try { return await current; }
    finally { if (pending.get(signal) === current) pending.delete(signal); }
  };
}
