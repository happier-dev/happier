import { canonicalSessionDraftAddressV2, isAccountOwnedDraftAddressV2, type SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { AccountEncryptionMigrateRequest, AccountEncryptionMigrateSuccessResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { equalFollowRuleReceiverV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';

type Params = Readonly<{
  request: AccountEncryptionMigrateRequest;
  migrate(request: AccountEncryptionMigrateRequest): Promise<AccountEncryptionMigrateSuccessResponse>;
  /** Runs first after the commit: this device's own record of the mode, which its later reads need. */
  settleCommitted?(): Promise<void>;
  activateTargetMode(): void | Promise<void>;
  isCurrent?(): boolean;
  /** Default: the developer log. */
  reportLocalFailure?(error: unknown): void;
}>;

/**
 * The Home's answer decides. Only an answer in the requested mode counts as committed; after it, no local step
 * or difference in the returned rows may undo or hide the change. They are reported, and the next read repairs them.
 */
export async function runAccountEncryptionModeMigration(
  params: Params,
): Promise<AccountEncryptionMigrateSuccessResponse> {
  const result = await params.migrate(params.request);
  if (result.mode !== params.request.toMode) {
    throw new Error('Invalid Account mode migration response');
  }
  await params.settleCommitted?.();
  // A Home switch retires local projection, never the committed change.
  if (params.isCurrent && !params.isCurrent()) return result;
  const report = params.reportLocalFailure
    ?? (error => console.info('[accountEncryption] local step after a committed change', error));
  try { assertReturnedRowsMatch(params.request, result); } catch (error) { report(error); }
  try { await params.activateTargetMode(); } catch (error) { report(error); }
  return result;
}

function assertReturnedRowsMatch(request: AccountEncryptionMigrateRequest, result: AccountEncryptionMigrateSuccessResponse): void {
  if (request.sessionFollowRules || result.sessionFollowRules) {
    const expected = request.sessionFollowRules?.items;
    const rules = result.sessionFollowRules?.rules;
    const byId = new Map(expected?.map(item => [item.ruleId, item]));
    const seen = new Set<string>();
    if (!expected || !rules || rules.length !== expected.length || !rules.every(rule => {
      const item = byId.get(rule.ruleId);
      if (!item || seen.has(rule.ruleId)) return false;
      seen.add(rule.ruleId);
      return rule.version === item.expectedVersion + 1 && equalFollowRuleReceiverV1(rule.receiver, item.receiver)
        && pluginJsonValuesEqual(rule.content, item.content);
    })) throw new Error('Invalid Follow rule migration response');
  }
  for (const field of ['remoteHosts', 'notificationChannels', 'connectedPresentation', 'connectedAcknowledgements'] as const) {
    const expected = request[field];
    const row = result[field];
    if (expected === undefined ? row !== undefined : row === undefined
      || row.revision !== expected.expectedRevision + (expected.content === null ? 0 : 1)
      || !pluginJsonValuesEqual(row.content, expected.content)) {
      throw new Error('Account catalog migration response is incomplete or invalid');
    }
  }
  if (request.mcpServerCatalog) {
    const expected = request.mcpServerCatalog;
    const row = result.mcpServerCatalog;
    if (!row || row.revision !== expected.expectedRevision + (expected.content === null ? 0 : 1)
      || !pluginJsonValuesEqual(row.content, expected.content)) {
      throw new Error('MCP catalog migration response is incomplete or invalid');
    }
  }
  const expectedItems = request.sessionDrafts?.items ?? [];

  if (request.sessionDrafts && "v" in request.sessionDrafts
    && (!result.sessionDrafts || !("v" in result.sessionDrafts)
      || result.sessionDrafts.v !== request.sessionDrafts.v)) {
    throw new Error('Invalid session draft migration response');
  }

  if (expectedItems.length > 0) {
    const migratedRecords: readonly SessionDraftRecordV2[] = result.sessionDrafts?.records ?? [];
    const expectedByAddress = new Map(expectedItems.map((item) => [
      canonicalSessionDraftAddressV2(item.address),
      item,
    ]));
    const responseAddresses = new Set<string>();
    const coverageIsExact = migratedRecords.length === expectedItems.length
      && migratedRecords.every((record) => {
        const canonicalAddress = canonicalSessionDraftAddressV2(record.address);
        const expected = expectedByAddress.get(canonicalAddress);
        if (!expected || responseAddresses.has(canonicalAddress)) return false;
        responseAddresses.add(canonicalAddress);
        return isAccountOwnedDraftAddressV2(record.address)
          && record.revision === expected.expectedRevision + 1
          && record.content !== null
          && pluginJsonValuesEqual(record.content, expected.content);
      });
    if (!coverageIsExact) {
      throw new Error('Invalid session draft migration response');
    }
  }

  const expectedMemory = request.authoringMemory?.items ?? [];
  if (request.acpCatalog) {
    const expected = request.acpCatalog;
    const row = result.acpCatalog?.row;
    if (!row || row.revision !== expected.expectedRevision + (expected.content === null ? 0 : 1)
      || !pluginJsonValuesEqual(row.content, expected.content)) {
      throw new Error('ACP catalog migration response is incomplete or invalid');
    }
  }
  if (request.providerConnections) {
    const expected = request.providerConnections;
    const row = result.providerConnections?.row;
    if (!row || row.revision !== expected.expectedRevision + (expected.content === null ? 0 : 1)
      || !pluginJsonValuesEqual(row.content, expected.content)) {
      throw new Error('Provider catalog migration response is incomplete or invalid');
    }
  }
  for (const key of ['connectedConfigurations', 'connectedPurposes'] as const) {
    const expected = request[key];
    if (!expected) continue;
    const row = result[key]?.row;
    if (!row || row.revision !== expected.expectedRevision + (expected.content === null ? 0 : 1)
      || !pluginJsonValuesEqual(row.content, expected.content)) {
      throw new Error('Connected catalog migration response is incomplete or invalid');
    }
  }
  if (request.promptLibrary) {
    const expected = request.promptLibrary.items;
    const rows = result.promptLibrary?.rows ?? [];
    const byKey = new Map(expected.map(item => [item.key, item]));
    const seen = new Set<string>();
    if (!result.promptLibrary || rows.length !== expected.length || !rows.every(row => {
      const item = byKey.get(row.key);
      if (!item || seen.has(row.key)) return false;
      seen.add(row.key);
      return row.revision === item.expectedRevision + 1 && row.content !== null
        && pluginJsonValuesEqual(row.content, item.content);
    })) throw new Error('Prompt catalog migration response is incomplete or invalid');
  }
  const expectedTrust = request.projectTrust?.items ?? [];
  if (expectedTrust.length > 0) {
    const rows = result.projectTrust?.rows ?? [];
    const identity = (project: Readonly<{ serverId: string; projectId: string }>) => JSON.stringify([project.serverId, project.projectId]);
    const expectedByProject = new Map(expectedTrust.map(item => [identity(item.project), item]));
    const seen = new Set<string>();
    if (rows.length !== expectedTrust.length || !rows.every(row => {
      const key = identity(row.project);
      const expected = expectedByProject.get(key);
      if (!expected || seen.has(key)) return false;
      seen.add(key);
      return row.revision === expected.expectedRevision + 1 && row.content !== null && pluginJsonValuesEqual(row.content, expected.content);
    })) throw new Error('Invalid Project Trust migration response');
  }
  if (expectedMemory.length > 0) {
    const rows = result.authoringMemory?.rows ?? [];
    const expectedByKey = new Map(expectedMemory.map((item) => [item.key, item]));
    const seen = new Set<string>();
    if (rows.length !== expectedMemory.length || !rows.every((row) => {
      const expected = expectedByKey.get(row.key);
      if (!expected || seen.has(row.key)) return false;
      seen.add(row.key);
      return row.revision === expected.expectedRevision + 1 && row.content !== null
        && pluginJsonValuesEqual(row.content, expected.content);
    })) throw new Error('Invalid authoring memory migration response');
  }

  if (request.profileRows) {
    const expectedItems = request.profileRows.items;
    const rows = result.profileRows?.rows ?? [];
    const expectedById = new Map(expectedItems.map((item) => [item.id, item]));
    const seen = new Set<string>();
    if (!result.profileRows
      || result.profileRows.referenceGuardRevision !== request.profileRows.expectedReferenceGuardRevision
      || rows.length !== expectedItems.length
      || !rows.every((row) => {
        const expected = expectedById.get(row.id);
        if (!expected || seen.has(row.id)) return false;
        seen.add(row.id);
        return row.revision === expected.expectedRevision + 1 && row.content !== null
          && pluginJsonValuesEqual(row.content, expected.content);
      })) throw new Error('Invalid Profile row migration response');
    const expectedControl = request.profileRows.transferControl;
    const returnedControl = result.profileRows.transferControl;
    const controlMatches = expectedControl.content !== null
      ? returnedControl.status === 'present'
        && expectedControl.expectedRevision !== 'absent'
        && returnedControl.revision === expectedControl.expectedRevision + 1
        && pluginJsonValuesEqual(returnedControl.content, expectedControl.content)
      : expectedControl.expectedRevision === 'absent'
        ? returnedControl.status === 'absent'
        : returnedControl.status === 'deleted' && returnedControl.revision === expectedControl.expectedRevision;
    if (!controlMatches) throw new Error('Invalid Profile transfer migration response');
  }

  const expectedExecutionConfig = request.workspaceExecutionConfig?.items ?? [];
  if (expectedExecutionConfig.length > 0) {
    const rows = result.workspaceExecutionConfig?.rows ?? [];
    const expectedByRowId = new Map(expectedExecutionConfig.map((item) => [item.rowId, item]));
    const seen = new Set<string>();
    if (rows.length !== expectedExecutionConfig.length || !rows.every((row) => {
      const expected = expectedByRowId.get(row.rowId);
      if (!expected || seen.has(row.rowId)) return false;
      seen.add(row.rowId);
      return row.revision === expected.expectedRevision + 1 && row.content !== null
        && pluginJsonValuesEqual(row.content, expected.content);
    })) throw new Error('Invalid workspace execution config migration response');
  }

  const expectedProjects = request.projectRows?.items ?? [];
  if (expectedProjects.length > 0) {
    const rows = result.projectRows?.rows ?? [];
    const expectedByKey = new Map(expectedProjects.map(item => [buildProjectAccountRowPhysicalKeyV1(item.key), item]));
    const seen = new Set<string>();
    if (rows.length !== expectedProjects.length || !rows.every(row => {
      const identity = buildProjectAccountRowPhysicalKeyV1(row.key);
      const expected = expectedByKey.get(identity);
      if (!expected || seen.has(identity)) return false;
      seen.add(identity);
      return row.revision === expected.expectedRevision + 1 && row.content !== null
        && pluginJsonValuesEqual(row.content, expected.content);
    })) throw new Error('Invalid Project row migration response');
  }
}
