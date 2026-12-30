import { sanitizeBugReportArtifactPath } from '@happier-dev/protocol/bugs/reports/sanitize';

import type {
  SupportInstallationEntry,
  SupportRuntimeInventory,
  SupportRuntimeTargetEntry,
  SupportServiceEntry,
} from '../types.js';

/** Local IDs contain whole folder paths. The upload numbers them, so links between entries still match. */
function numberIds(kind: string, entries: readonly Readonly<{ id: string }>[]): ReadonlyMap<string, string> {
  return new Map(entries.map((entry, index) => [entry.id, `${kind}-${index + 1}`]));
}

function sanitizeInstallationEntry(entry: SupportInstallationEntry, ids: ReadonlyMap<string, string>): SupportInstallationEntry {
  return {
    ...entry,
    id: ids.get(entry.id) ?? 'installation',
    path: sanitizeBugReportArtifactPath(entry.path) ?? entry.path,
    realPath: sanitizeBugReportArtifactPath(entry.realPath) ?? entry.realPath,
  };
}

function sanitizeServiceEntry(
  entry: SupportServiceEntry,
  installationIds: ReadonlyMap<string, string>,
  runtimeTargetIds: ReadonlyMap<string, string>,
): SupportServiceEntry {
  return {
    ...entry,
    linkedInstallationId: installationIds.get(entry.linkedInstallationId ?? '') ?? null,
    linkedRuntimeTargetId: runtimeTargetIds.get(entry.linkedRuntimeTargetId ?? '') ?? null,
    path: sanitizeBugReportArtifactPath(entry.path) ?? entry.path,
    executablePath: sanitizeBugReportArtifactPath(entry.executablePath) ?? entry.executablePath,
    linkedInstallationPath: sanitizeBugReportArtifactPath(entry.linkedInstallationPath) ?? entry.linkedInstallationPath,
    linkedRuntimeTargetPath: sanitizeBugReportArtifactPath(entry.linkedRuntimeTargetPath) ?? entry.linkedRuntimeTargetPath,
  };
}

function sanitizeRuntimeTargetEntry(entry: SupportRuntimeTargetEntry, ids: ReadonlyMap<string, string>): SupportRuntimeTargetEntry {
  return {
    ...entry,
    id: ids.get(entry.id) ?? 'runtime-target',
    path: sanitizeBugReportArtifactPath(entry.path) ?? entry.path,
    executablePath: sanitizeBugReportArtifactPath(entry.executablePath) ?? entry.executablePath,
  };
}

export function sanitizeSupportInventoryForArtifactUpload(inventory: SupportRuntimeInventory): SupportRuntimeInventory {
  const installationIds = numberIds('installation', inventory.installations);
  const runtimeTargetIds = numberIds('runtime-target', inventory.runtimeTargets);
  return {
    ...inventory,
    invokedBinaryPath: sanitizeBugReportArtifactPath(inventory.invokedBinaryPath) ?? inventory.invokedBinaryPath,
    installations: inventory.installations.map((entry) => sanitizeInstallationEntry(entry, installationIds)),
    services: inventory.services.map((entry) => sanitizeServiceEntry(entry, installationIds, runtimeTargetIds)),
    runtimeTargets: inventory.runtimeTargets.map((entry) => sanitizeRuntimeTargetEntry(entry, runtimeTargetIds)),
  };
}
