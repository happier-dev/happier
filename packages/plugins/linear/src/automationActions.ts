import { computeCanonicalDomainSeparatedDigest, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginEventAutomationSetupResultV1Schema, type PluginEventAutomationSetupResultV1 } from '@happier-dev/plugin-sdk/events';

import { requestLinearGraphql, record } from './api.js';
import { LINEAR_PLUGIN_ID, LINEAR_SERVICE_ID } from './contracts.js';
import { LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION, LinearAutomationSetupInputSchema,
  LinearAutomationSourceConfigSchema, LinearWebhookIssueReadInputSchema, LinearWebhookIssueSchema } from './automationEvents.js';

function requireLinearAccount(ref: Readonly<{ service: Readonly<{ pluginId: string; localId: string }> }>): void {
  if (ref.service.pluginId !== LINEAR_PLUGIN_ID || ref.service.localId !== LINEAR_SERVICE_ID) {
    throw new PluginError({ code: 'linear_automation_account_invalid', message: 'Select a Linear account.' });
  }
}

/** Resolves the selected team through the exact user-selected Linear account. */
export async function setupLinearAutomationSource(raw: unknown,
  context: PluginInvocationContext): Promise<PluginEventAutomationSetupResultV1> {
  const input = LinearAutomationSetupInputSchema.parse(raw);
  requireLinearAccount(input.credentialRef);
  const result = await requestLinearGraphql({ context, account: input.credentialRef,
    operationName: 'LinearAutomationTeam',
    query: 'query LinearAutomationTeam($id: String!) { team(id: $id) { id name key } }',
    variables: { id: input.teamId } });
  const team = record(result.team);
  if (team.id !== input.teamId || typeof team.name !== 'string' || typeof team.key !== 'string') {
    throw new PluginError({ code: 'linear_automation_team_invalid', message: 'The selected Linear team is unavailable.' });
  }
  const allowedActorIds = [...new Set(input.allowedActorIds)].sort();
  const mentionHandle = input.mentionHandle ?? '@happier';
  const sourceConfig = LinearAutomationSourceConfigSchema.parse({ v: 1, teamId: input.teamId,
    teamName: team.name, teamKey: team.key, credentialRef: input.credentialRef,
    mentionHandle, ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
    webhookRoutingPolicy: { kind: 'linearActorAllowListV1', allowedSenderIds: allowedActorIds } });
  const digest = computeCanonicalDomainSeparatedDigest('happier.linear.automation-source.v1', [
    input.credentialRef.service.pluginId, input.credentialRef.service.localId, input.credentialRef.accountId,
    input.teamId, mentionHandle, input.assigneeId ?? '', ...allowedActorIds,
  ]);
  return PluginEventAutomationSetupResultV1Schema.parse({
    v: 1, sourceInstanceId: `linear:team:${input.teamId}:${digest}`,
    sourceContractVersion: LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
    sourceConfig, displayLabel: `${team.key} · ${team.name}`,
    webhookDelivery: 'required',
  });
}

/** The handler delegates credential acquisition to this Action's exact Account binding. */
export async function readLinearWebhookIssue(raw: unknown, context: PluginInvocationContext) {
  const input = LinearWebhookIssueReadInputSchema.parse(raw);
  requireLinearAccount(input.credentialRef);
  const result = await requestLinearGraphql({ context, account: input.credentialRef,
    operationName: 'LinearAutomationIssue',
    query: 'query LinearAutomationIssue($id: String!) { issue(id: $id) { id identifier title url team { id name key } } }',
    variables: { id: input.issueId } });
  return LinearWebhookIssueSchema.parse(record(result.issue));
}
