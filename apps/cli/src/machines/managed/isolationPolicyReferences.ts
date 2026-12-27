import { readMachineProvisionerSessionPlacementV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { ManagedMachinePresetGetResultV1Schema, type ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { openManagedMachinePresetContentV1, type ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { MachineIsolationConfiguredSandboxV1, MachineIsolationReferenceValidationV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import type { MachineTerminalOwnSessionReadRuntime } from '@/api/machine/rpcHandlers.terminal';
import { readRequesterAccountEncryptionMaterialSnapshot } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { createManagedPresetHydrator } from './presetHydration';
import { ManagedMachineControllerError } from './controllerErrors';
import { qualifyManagedOpaquePresetProvisionerV1 } from '@happier-dev/cli-common/machines/managed';

type IsolationTarget = Readonly<{ homeId: string; machineId: string; installationId: string }>;
type PresetReference = Pick<ManagedMachinePresetV1, 'id' | 'homeId' | 'controller' | 'archivedAt'>;

/** Placement belongs to the admitted declaration, evaluated against the opened saved launch. */
export function isMachineIsolationPresetReference(input: Readonly<{
  entry: MachineIsolationConfiguredSandboxV1; target: IsolationTarget; preset: PresetReference;
  launch: NonNullable<ManagedMachinePresetContentV1['launch']>; descriptor: MachineProvisionerContributionV1 | null;
}>): boolean {
  const { entry, target, preset, launch, descriptor } = input;
  const qualification = descriptor && qualifyManagedOpaquePresetProvisionerV1({ launch,
    provisioners: [{ contribution: entry.provisioner, descriptor }] });
  return preset.id === entry.presetId && preset.homeId === target.homeId && preset.archivedAt === undefined
    && (!preset.controller || preset.controller.machineId === target.machineId && preset.controller.installationId === target.installationId)
    && launch.provider.pluginId === entry.provisioner.pluginId && launch.provider.localId === entry.provisioner.localId
    && qualification?.kind === 'qualified' && qualification.provisioner.id === entry.provisioner.localId
    && readMachineProvisionerSessionPlacementV1(qualification.provisioner, launch.choices)?.kind === 'controller-local';
}

/** One save uses its admitted requester's Account and one captured admitted contribution catalog. */
export async function validateMachineIsolationConfiguredSandboxes(input: Readonly<{
  entries: MachineIsolationPolicyV1['configuredSandboxes']; target: IsolationTarget & Readonly<{ custodianAccountId: string }>;
  runtime: MachineTerminalOwnSessionReadRuntime;
  provisioners: readonly Readonly<{ identity: MachineIsolationConfiguredSandboxV1['provisioner']; definition: MachineProvisionerContributionV1 }>[];
  signal: AbortSignal;
}>): Promise<MachineIsolationReferenceValidationV1> {
  const { runtime, target, signal } = input;
  if (signal.aborted || !await runtime.isCurrent?.()) return 'unavailable';
  const catalog = new Map(input.provisioners.map(entry => [buildQualifiedPluginContributionKey(entry.identity), entry.definition]));
  const authorization = runtime.accountAuthorization;
  const http = authorization?.requesterHttpProjection;
  if (authorization && !http || !authorization && !runtime.credentials) return 'unavailable';
  const hydrator = runtime.credentials
    ? createManagedPresetHydrator({ credentials: runtime.credentials, serverUrl: runtime.serverHttpBaseUrl }) : null;
  const path = machinePresetActionEndpointPathV1('machines.presets.get');
  const url = `${runtime.serverHttpBaseUrl.replace(/\/+$/, '')}${path}`;
  async function fetchPreset(presetId: string) {
    const body = { homeId: target.homeId, id: presetId };
    const headers = authorization && http ? await http.createRequestHeaders({ effectActionId: authorization.binding.actionId,
      method: 'POST', path, body, signal }) : runtime.credentials ? { Authorization: `Bearer ${runtime.credentials.token}` } : null;
    if (!headers) return { kind: 'unavailable' } as const;
    const response = await axios.post<unknown>(url, body, {
      headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers }, validateStatus: () => true, signal,
    }).catch(() => null);
    if (!response) return { kind: 'unavailable' } as const;
    const result = ManagedMachinePresetGetResultV1Schema.safeParse(response.data);
    if (!result.success) return { kind: 'unavailable' } as const;
    if (result.data.kind !== 'found') return { kind: 'invalid' } as const;
    if (response.status < 200 || response.status >= 300) return { kind: 'unavailable' } as const;
    return { kind: 'found', preset: result.data.preset } as const;
  }
  // Start one Home read per preset, then consume results in entry order so
  // a faster later request cannot change which refusal is returned.
  const entries = Object.values(input.entries);
  const lookups = new Map<string, Promise<Awaited<ReturnType<typeof fetchPreset>> | { kind: 'error'; error: unknown }>>();
  const reads = await Promise.all(entries.map(async entry => {
    const descriptor = catalog.get(buildQualifiedPluginContributionKey(entry.provisioner));
    if (!descriptor || !descriptor.platforms.some(platform => platform === process.platform)) return null;
    let lookup = lookups.get(entry.presetId);
    if (!lookup) {
      lookup = fetchPreset(entry.presetId).catch((error: unknown) => ({ kind: 'error', error } as const));
      lookups.set(entry.presetId, lookup);
    }
    return { entry, descriptor, result: await lookup };
  }));
  for (const read of reads) {
    if (!read) return 'invalid';
    const { entry, descriptor, result } = read;
    if (result.kind === 'error') throw result.error;
    if (result.kind !== 'found') return result.kind;
    const { preset } = result;
    if (preset.owner.kind !== 'account' || preset.owner.accountId !== target.custodianAccountId) return 'presetNotOwnedByMachineOwner';
    const accept = (opened: ManagedMachinePresetContentV1) => opened.launch
      && isMachineIsolationPresetReference({ entry, target, preset, launch: opened.launch, descriptor }) ? 'valid' as const : 'invalid' as const;
    if (hydrator) {
      const status = await hydrator.withPresetDefinition(preset, async opened => accept(opened), signal).catch(error => {
        if (error instanceof ManagedMachineControllerError && error.code === 'credential_unavailable') return 'locked' as const;
        throw error;
      });
      if (status !== 'valid') return status;
      continue;
    }
    if (preset.contentEncryptionMode === 'plain') {
      const opened = openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'plain', content: preset.content });
      if (!opened) return 'locked';
      if (accept(opened) !== 'valid') return 'invalid';
      continue;
    }
    const snapshot = readRequesterAccountEncryptionMaterialSnapshot(authorization);
    if (!snapshot || !authorization || snapshot.material.type === 'contentRoot') return 'unavailable';
    const accountKey = resolveAccountContentSecretKey(snapshot.material);
    try {
      const opened = openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'e2ee', content: preset.content,
        recipients: preset.recipients, accountId: runtime.accountId,
        accountKey });
      if (!opened) return 'locked';
      if (accept(opened) !== 'valid') return 'invalid';
    } finally { accountKey.fill(0); }
  }
  return 'valid';
}
