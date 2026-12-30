import { randomUUID } from 'node:crypto';
import { formatSessionOrganizationOpaqueIdV1, prepareSessionOrganizationTagCreateV1, CreateOrUpdateSessionOrganizationTagRequestSchema, CreateOrUpdateSessionOrganizationTagResponseSchema, type SessionOrganizationFolderWriteRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { createSessionOrganizationDisplayReaderV1, prepareSessionOrganizationDisplayEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/organization/content';
import type { SessionOrganizationFolder } from '@happier-dev/protocol/sessions/organization/folders';
import type { SessionSectionFolderV1 } from '@happier-dev/protocol/actions/sessionFolders';
import type { HomeDomainActionIdV1, SessionOrganizationContentEnvelope } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { getRandomBytes } from '@/api/encryption';
import { resolveCliAccountContentStorageWithPredecessorHome } from '@/api/client/accountKvJsonTransport';
import { configuration } from '@/configuration';

/** Host transport/key custody only. Organization display policy lives in protocol. */
export async function captureSessionOrganizationDisplayHost(params: Readonly<{
  token: string;
  credentials?: StoredCredentials;
  serverHttpBaseUrl: string;
  isCurrent?: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
  authorizationHeaders?: Readonly<Record<string, string>>;
  admittedCurrentness?: Parameters<typeof resolveCliAccountContentStorageWithPredecessorHome>[0]['admittedCurrentness'];
}>) {
  const assertCurrent = async () => {
    if (params.signal?.aborted || (params.isCurrent && !await params.isCurrent())) {
      throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
  };
  await assertCurrent();
  const storage = await resolveCliAccountContentStorageWithPredecessorHome({
    token: params.token, credentials: params.credentials, serverBaseUrl: params.serverHttpBaseUrl,
    signal: params.signal, authorizationHeaders: params.authorizationHeaders, admittedCurrentness: params.admittedCurrentness,
    timeoutMs: configuration.sessionControlHttpTimeoutMs,
  });
  await assertCurrent();
  const prepare = (envelope: SessionOrganizationContentEnvelope | null) =>
    prepareSessionOrganizationDisplayEnvelopeForAccountModeV1({ envelope, accountMode: storage.mode,
      material: storage.material, writePolicy: storage.admittedWritePolicy, randomBytes: getRandomBytes });
  const envelopeMatchesMode = (envelope: SessionOrganizationContentEnvelope | null) => !envelope
    || envelope.t === (storage.mode === 'e2ee' ? 'encrypted' : 'plain');
  const openFolders = async (folders: readonly SessionOrganizationFolder[]): Promise<SessionSectionFolderV1[]> => {
    const reader = createSessionOrganizationDisplayReaderV1(storage);
    try {
      const opened = await Promise.all(folders.map(async folder => {
        const displayState = folder.displayState ? { status: 'locked' as const, reason: folder.displayState.reason }
          : !envelopeMatchesMode(folder.display) ? { status: 'locked' as const, reason: 'storage_mode_mismatch' as const }
          : await reader.open(folder.display);
        return { ...folder, displayState };
      }));
      await assertCurrent();
      return opened;
    } finally {
      reader.dispose();
    }
  };
  return {
    assertCurrent,
    accountEncryptionMode: storage.mode,
    credentials: params.credentials ?? { token: params.token, encryption: null },
    prepareFolderInput: (request: SessionOrganizationFolderWriteRequest): SessionOrganizationFolderWriteRequest =>
      ({ ...request, display: prepare(request.display) }),
    openFolders,
    openFolder: async (folder: SessionOrganizationFolder): Promise<SessionSectionFolderV1> => (await openFolders([folder]))[0]!,
    prepareTagCreate: async (input: unknown, readTags: Parameters<typeof prepareSessionOrganizationTagCreateV1>[0]['readTags']) => {
      const result = await prepareSessionOrganizationTagCreateV1({ input, mode: storage.mode,
        allocateTagId: () => formatSessionOrganizationOpaqueIdV1('tag', randomUUID()), readTags });
      return result.kind === 'existing' ? result : { kind: 'write' as const, request: {
        ...result.request, display: prepare(result.request.display),
      } };
    },
    prepareInput: (actionId: HomeDomainActionIdV1, input: unknown): unknown => {
      if (actionId === 'session.tags.rename') {
        const parsed = CreateOrUpdateSessionOrganizationTagRequestSchema.parse(input);
        return { ...parsed, display: prepare(parsed.display) };
      }
      return input;
    },
    projectOutput: async (actionId: HomeDomainActionIdV1, output: unknown): Promise<unknown> => {
      const reader = createSessionOrganizationDisplayReaderV1(storage);
      const project = async <T extends Readonly<{ display: SessionOrganizationContentEnvelope | null; displayState?: unknown }>>(row: T) => {
        if (row.displayState) return row;
        if (!envelopeMatchesMode(row.display)) throw Object.assign(new Error('storage_mode_mismatch'), { code: 'storage_mode_mismatch' });
        return { ...row, display: await reader.project(row.display) };
      };
      try {
        if (actionId === 'session.tags.create' || actionId === 'session.tags.rename') {
          const { tag } = CreateOrUpdateSessionOrganizationTagResponseSchema.parse(output);
          const opened = await project(tag);
          await assertCurrent();
          return { tag: opened };
        }
        const { snapshot } = SessionOrganizationSnapshotResponseSchema.parse(output);
        const [folders, tags, labels] = await Promise.all([
          Promise.all(snapshot.folders.map(project)), Promise.all(snapshot.tags.map(project)), Promise.all(snapshot.labels.map(project)),
        ]);
        await assertCurrent();
        return { snapshot: { ...snapshot, folders, tags, labels } };
      } finally {
        reader.dispose();
      }
    },
  };
}
