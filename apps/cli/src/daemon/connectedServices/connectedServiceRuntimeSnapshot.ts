import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { ConnectedServiceMaterializationIdentityV1Schema } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import type { ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol';

export type ConnectedServiceRuntimeSnapshot = Readonly<{
  connectedServices?: ConnectedServiceBindingsV2;
  connectedServicesUpdatedAt?: number;
  connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1;
}>;

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readConnectedServices(value: unknown): ConnectedServiceBindingsV2 | undefined {
  const parsed = createStoredReadSchema(ConnectedServiceBindingsV2IngressSchema).safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function readConnectedServicesUpdatedAt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function readMaterializationIdentity(value: unknown): ConnectedServiceMaterializationIdentityV1 | undefined {
  const parsed = ConnectedServiceMaterializationIdentityV1Schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function hasConnectedServiceBindings(
  snapshot: ConnectedServiceRuntimeSnapshot,
): snapshot is ConnectedServiceRuntimeSnapshot & Readonly<{ connectedServices: ConnectedServiceBindingsV2 }> {
  return Boolean(snapshot.connectedServices && Object.keys(snapshot.connectedServices.bindingsByServiceId).length > 0);
}

export function readConnectedServiceRuntimeSnapshot(value: unknown): ConnectedServiceRuntimeSnapshot {
  const record = readRecord(value);
  if (!record) return {};
  const connectedServices = readConnectedServices(record.connectedServices);
  const connectedServicesUpdatedAt = readConnectedServicesUpdatedAt(record.connectedServicesUpdatedAt);
  const connectedServiceMaterializationIdentityV1 = readMaterializationIdentity(
    record.connectedServiceMaterializationIdentityV1,
  );
  return {
    ...(connectedServices ? { connectedServices } : {}),
    ...(connectedServices && connectedServicesUpdatedAt !== undefined ? { connectedServicesUpdatedAt } : {}),
    ...(connectedServiceMaterializationIdentityV1 ? { connectedServiceMaterializationIdentityV1 } : {}),
  };
}

/** Prefer a newer accepted binding, then the first source in launch precedence order. */
export function resolveLatestConnectedServiceBindings(...sources: readonly unknown[]): Readonly<{
  connectedServices: ConnectedServiceBindingsV2;
  connectedServicesUpdatedAt?: number;
}> | null {
  const candidates = sources.map(readConnectedServiceRuntimeSnapshot).filter(
    (candidate): candidate is ConnectedServiceRuntimeSnapshot & { connectedServices: ConnectedServiceBindingsV2 } =>
      candidate.connectedServices !== undefined,
  );
  const newest = candidates.filter(candidate => candidate.connectedServicesUpdatedAt !== undefined)
    .sort((left, right) => (right.connectedServicesUpdatedAt ?? 0) - (left.connectedServicesUpdatedAt ?? 0))[0];
  const selected = newest ?? candidates.find(hasConnectedServiceBindings) ?? candidates[0];
  if (!selected) return null;
  return {
    connectedServices: selected.connectedServices,
    connectedServicesUpdatedAt: selected.connectedServicesUpdatedAt,
  };
}

export function mergeConnectedServiceRuntimeSnapshots(
  primary: ConnectedServiceRuntimeSnapshot,
  fallback: ConnectedServiceRuntimeSnapshot,
): ConnectedServiceRuntimeSnapshot {
  const connectedServices = primary.connectedServices ?? fallback.connectedServices;
  return {
    ...(connectedServices ? { connectedServices } : {}),
    ...(connectedServices
      ? { connectedServicesUpdatedAt: primary.connectedServicesUpdatedAt ?? fallback.connectedServicesUpdatedAt }
      : {}),
    ...(primary.connectedServiceMaterializationIdentityV1 ?? fallback.connectedServiceMaterializationIdentityV1
      ? {
        connectedServiceMaterializationIdentityV1:
          primary.connectedServiceMaterializationIdentityV1 ?? fallback.connectedServiceMaterializationIdentityV1,
      }
      : {}),
  };
}
