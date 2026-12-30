import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  createPlainSessionOwnerMetadataEnvelopeV1,
  createSessionOwnerMetadataV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  projectSessionSharedMetadataV1,
  SESSION_METADATA_LAYOUT_VERSION_V1,
} from '@happier-dev/protocol';

import {
  SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
  type SessionOrganizationBatchResponseV1,
} from '@happier-dev/protocol/sessions/organization/batch';

import { fetchJson } from '../http';
import { gotoDomContentLoadedWithRetries } from './pageNavigation';
import {
  buildSessionOrganizationImportRequestFromFolderSettings,
  fetchSessionOrganizationSnapshot,
  importSessionOrganization,
  readSessionOrganizationFolderSettingsSnapshot,
  type SessionFolderSettingsSnapshot,
  type SessionFoldersSetting,
} from './sessionOrganization';

export {
  dragFolderToTarget,
  dragSessionToTarget,
  dragSessionWithGeometryProbe,
  dragSessionWithLongTaskProbe,
  readVisibleSessionRowOrder,
  type CapturedRect,
  type DragDispatchResult,
  type DragGeometryProbe,
  type LongTaskSummary,
} from './sessionFoldersPointerDrag';

export type { SessionFolderSettingsSnapshot, SessionFoldersSetting } from './sessionOrganization';

type SessionCreateResponse = {
  session?: {
    id?: string;
  };
};

type ServerFeaturesIdentityResponse = {
  capabilities?: {
    serverIdentity?: {
      serverIdentityId?: unknown;
    };
  };
};

type SessionFolderDragSettingsRouteParams = Readonly<{
  baseUrl: string;
  token: string;
  serverId: string;
}>;

export function deriveServerIdFromUrl(url: string): string {
  const normalized = url.trim();
  const parsed = new URL(normalized);
  const port = parsed.port ? `-${parsed.port}` : '';
  const base = `${parsed.hostname.toLowerCase()}${port}`;
  return base.replace(/[^a-z0-9._-]/g, '_').replace(/_+/g, '_') || 'custom';
}

export async function resolveCanonicalServerIdForUi(baseUrl: string): Promise<string> {
  const fallback = deriveServerIdFromUrl(baseUrl);
  try {
    const response = await fetchJson<ServerFeaturesIdentityResponse>(`${baseUrl}/v1/features`, {
      timeoutMs: 15_000,
    });
    const serverIdentityId = response.data?.capabilities?.serverIdentity?.serverIdentityId;
    return typeof serverIdentityId === 'string' && serverIdentityId.trim()
      ? serverIdentityId.trim()
      : fallback;
  } catch {
    return fallback;
  }
}

export function sessionOrderKey(serverId: string, sessionId: string): string {
  return `${serverId}:${sessionId}`;
}

function readOrderIndex(
  order: Readonly<Record<string, readonly string[] | undefined>>,
  firstKey: string,
  secondKey: string,
): Readonly<{ first: number; second: number }> | null {
  for (const keys of Object.values(order)) {
    if (!Array.isArray(keys)) continue;
    const first = keys.indexOf(firstKey);
    const second = keys.indexOf(secondKey);
    if (first >= 0 && second >= 0) return { first, second };
  }
  return null;
}

export async function setSessionFolderDragSettings(params: Readonly<{
  page: Page;
  baseUrl: string;
  apiBaseUrl: string;
  token: string;
  serverId: string;
  sessionFoldersV1: SessionFoldersSetting;
  sessionListGroupOrderV1?: Record<string, string[]>;
}>): Promise<void> {
  await importSessionOrganization({
    baseUrl: params.apiBaseUrl,
    token: params.token,
    request: buildSessionOrganizationImportRequestFromFolderSettings({
      serverId: params.serverId,
      sessionFoldersV1: params.sessionFoldersV1,
      sessionListGroupOrderV1: params.sessionListGroupOrderV1,
    }),
  });

  await gotoDomContentLoadedWithRetries(params.page, `${params.baseUrl}/?happier_hmr=0`, 120_000);
}

export async function readSessionFolderDragSettings(
  params: SessionFolderDragSettingsRouteParams,
): Promise<SessionFolderSettingsSnapshot> {
  return readSessionOrganizationFolderSettingsSnapshot(params);
}

export async function createPlainSession(params: Readonly<{
  baseUrl: string;
  token: string;
  title: string;
  rootPath: string;
  machineId: string;
  tagPrefix: string;
}>): Promise<string> {
  const tag = `${params.tagPrefix}-${randomUUID()}`;
  const metadata = {
    name: params.title,
    path: params.rootPath,
    homeDir: params.rootPath.split('/').slice(0, -1).join('/') || '/',
    host: params.machineId,
    machineId: params.machineId,
    version: '0.0.0',
    flavor: 'claude',
  };
  const owner = createSessionOwnerMetadataV1({ metadata });
  if (!owner.ok) throw new Error('Invalid seeded Session metadata');
  const res = await fetchJson<SessionCreateResponse>(`${params.baseUrl}/v1/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
    },
    body: JSON.stringify({
      tag,
      metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
      sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState: null })) },
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
      agentState: null,
      dataEncryptionKey: null,
      encryptionMode: 'plain',
    }),
    timeoutMs: 20_000,
  });

  const sessionId = res.data?.session?.id;
  if (res.status !== 200 || typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error(`Failed to create seeded session (status=${res.status})`);
  }
  return sessionId;
}

export async function setSessionFolderAssignment(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  folderId: string | null;
}>): Promise<void> {
  const res = await fetchJson<SessionOrganizationBatchResponseV1>(
    `${params.baseUrl}${SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sessionIds: [params.sessionId], op: { kind: 'folder', request: { folderId: params.folderId } } }),
      timeoutMs: 20_000,
    },
  );
  const entry = res.data?.results?.[0];
  if (res.status !== 200 || entry?.sessionId !== params.sessionId || entry.ok !== true) {
    throw new Error(`Failed to set folder assignment for ${params.sessionId} (status=${res.status})`);
  }
}

async function fetchFolderAssignment(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
}>): Promise<string | null> {
  const snapshot = await fetchSessionOrganizationSnapshot({
    baseUrl: params.baseUrl,
    token: params.token,
    request: {
      includeFolders: false,
      includeTags: false,
      includeLabels: false,
      assignmentSessionIds: [params.sessionId],
    },
  });
  const assignment = snapshot.folderAssignments.find((candidate) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
    const record = candidate as Record<string, unknown>;
    return record.sessionId === params.sessionId
      && (typeof record.folderId === 'string' || record.folderId === null);
  });
  if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment)) return null;
  const folderId = (assignment as Record<string, unknown>).folderId;
  return typeof folderId === 'string' ? folderId : null;
}

export async function expectFolderAssignment(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  folderId: string | null;
}>): Promise<void> {
  await expect.poll(
    () => fetchFolderAssignment(params),
    { timeout: 60_000 },
  ).toBe(params.folderId);
}

export async function expectFolderParent(params: Readonly<{
  baseUrl: string;
  token: string;
  serverId: string;
  folderId: string;
  parentId: string | null;
}>): Promise<void> {
  await expect.poll(async () => {
    const snapshot = await readSessionFolderDragSettings(params);
    return snapshot.sessionFoldersV1.folders.find((folder) => folder.id === params.folderId)?.parentId ?? null;
  }, { timeout: 60_000 }).toBe(params.parentId);
}

export async function expectOrderMapContainsBefore(params: Readonly<{
  baseUrl: string;
  token: string;
  serverId: string;
  firstKey: string;
  secondKey: string;
}>): Promise<void> {
  let lastSnapshot: SessionFolderSettingsSnapshot | null = null;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const snapshot = await readSessionFolderDragSettings(params);
    lastSnapshot = snapshot;
    const indexes = readOrderIndex(snapshot.sessionListGroupOrderV1, params.firstKey, params.secondKey);
    if (indexes ? indexes.first < indexes.second : false) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
  }
  throw new Error(`Expected ${params.firstKey} before ${params.secondKey}; last order map=${JSON.stringify(lastSnapshot?.sessionListGroupOrderV1 ?? null)}`);
}

/** Folders keep their order in their own records, never in the Session order. */
export async function expectFolderBeforeSibling(params: Readonly<{
  baseUrl: string;
  token: string;
  serverId: string;
  firstFolderId: string;
  secondFolderId: string;
}>): Promise<void> {
  await expect.poll(async () => {
    const { folders } = (await readSessionFolderDragSettings(params)).sessionFoldersV1;
    const first = folders.find((folder) => folder.id === params.firstFolderId);
    const second = folders.find((folder) => folder.id === params.secondFolderId);
    return Boolean(first?.sortKey && second?.sortKey && first.parentId === second.parentId && first.sortKey < second.sortKey);
  }, { timeout: 60_000 }).toBe(true);
}
