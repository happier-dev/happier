import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type { RestrictedStartSkillRulesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { readPromptLibraryCatalogProjectionInContext } from '@/sync/api/account/apiPromptLibraryCatalog';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import type { LazyActionAccountContext } from './actionAccountContext';

export async function readUiStartProjectKey(account: LazyActionAccountContext, machineId: string, directory: string, signal?: AbortSignal) {
  const { workspaceRefs } = await createUiProjectAccountRowsClient(account).read(signal);
  account.assertCurrent();
  const project = resolveSessionProjectKeyV1({ machineId, path: directory }, account.serverId, workspaceRefs);
  return project.kind === 'resolved' ? project.projectKey.projectKey : project.kind === 'none' ? null : undefined;
}

/** This person's own Skill rules for a start on another person's Machine, which can't read them. */
export async function readUiStartSkillRules(account: LazyActionAccountContext, machineId: string, signal?: AbortSignal): Promise<RestrictedStartSkillRulesV1 | null> {
  const [projection, snapshot, settings] = await Promise.all([readPromptLibraryCatalogProjectionInContext(account, signal),
    getServerFeaturesSnapshot({ serverId: account.serverId, signal }), account.readSettings()]);
  account.assertCurrent();
  const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'skill-rules' });
  if (read.status !== 'ready' || read.record.key !== 'skill-rules') return null;
  return { rules: read.record.value.rules, machineId,
    isFeatureEnabled: featureId => resolveRuntimeFeatureDecisionFromSnapshot({ featureId, settings, snapshot })?.state === 'enabled',
    readProjectKey: directory => readUiStartProjectKey(account, machineId, directory, signal) };
}
