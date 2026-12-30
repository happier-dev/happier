import { describe, expect, it } from 'vitest';

import { isActionAllowedByProfileDefaultV1, isBuiltInReadOnlyProfileActionDefinitionV1 } from './actionReadOnlyProfile.js';
import { isBuiltInReadOnlyProfileActionId } from './actionReadOnlyProfileIds.generated.js';
import { listActionSpecs } from './actionSpecs.js';
import { TEST_INBOX_CODE_READ_ACTION_ID_V1 } from './projectActionIdsV1.js';
import {
  getBuiltInApprovalProfileV1, READ_ONLY_APPROVAL_PROFILE_ID, resolveApprovalProfileActionDefaultV1,
  type ApprovalProfileV1,
} from './approvalProfiles.js';

/**
 * Built-in reads that do not yet say what their result hands back. Read only still admits
 * them, so this list may only shrink: declare `returnsContent` on the Action and delete its
 * entry here. Never add an id.
 */
const UNDECLARED_READ_ACTION_IDS: readonly string[] = Object.freeze([
  'account.apiTokens.list', 'account.machineDriveReach.get', 'account.plan.get', 'account.profile.get',
  'account.public_profile.embed.get', 'account.public_profile.get', 'account.public_profile.report.get',
  'account.security.get', 'account.signIns.list', 'account.username.check',
  'agents.backends.list', 'agents.models.list', 'app.icon.list', 'app.updates.get', 'artifact.access.grants.list',
  'artifact.folders.list', 'artifact.folders.read', 'artifact.folders.shared.grants.list',
  'artifact.folders.shared.list', 'artifact.folders.shared.placement.preview',
  'artifact.folders.shared.placement.read', 'artifact.get', 'artifact.list', 'artifact.public_link.audit',
  'artifact.public_link.comments.list', 'artifact.revisions.list', 'automation.conversation.target.verify',
  'automation.conversation.targets.list', 'automation.schedule.preferred_slot', 'browser.bridge.status',
  'browser.profile.list', 'browser.recording.listForView', 'browser.recording.status', 'capture.view',
  'computer.control.status', 'computer.recording.listForTarget', 'computer.recording.status',
  'connectedServices.accounts.list', 'connectedServices.accounts.testConnection', 'connectedServices.billing.open',
  'connectedServices.catalog.list', 'connectedServices.configuration.get', 'connectedServices.pools.get',
  'connectedServices.pools.selection.get', 'dataViews.hosted.delivery.prepare', 'deployments.backups.inventory',
  'deployments.backups.verify', 'deployments.data.page', 'deployments.data.size', 'deployments.domains.dns.verify',
  'deployments.domains.get', 'deployments.domains.list', 'deployments.domains.page', 'deployments.drift.read',
  'deployments.environments.analytics.query', 'deployments.environments.list', 'deployments.health.current',
  'deployments.health.read', 'deployments.observation.get', 'deployments.receipts.get', 'deployments.receipts.list',
  'deployments.suggestions.catalog', 'deployments.suggestions.check', 'deployments.targets.check',
  'desktop.displays.list', 'diagnostics.daemons.check', 'diagnostics.diagnosis.run', 'diagnostics.status.get',
  'discussion.access.grants.list', 'discussion.list.view.get', 'discussion.settings.get', 'file.view.get',
  'follow.preferences.get', 'follow.preview', 'github.star.status', 'growth.social.post.get',
  'growth.social.post.list', 'home.accounts.list', 'home.accounts.search', 'home.billing.bulk.preview',
  'home.billing.people.get', 'home.billing.people.list', 'home.billing.queue.list', 'home.compute.get', 'home.compute.machines.list', 'home.economics.analysis.read',
  'home.economics.fixedCosts.read', 'home.economics.overview.read', 'home.economics.period.read',
  'home.economics.rates.read', 'home.emptiness.get', 'home.governance.eligibility.get', 'home.governance.get',
  'home.identity.connections.list', 'home.identity.connections.remove.preview', 'home.mailDelivery.get',
  'home.mtls.test', 'home.plans.editor.preview', 'home.plans.editor.read', 'home.reachability.get',
  'home.retention.dryRun', 'identity.githubApps.cloneSources.list', 'identity.githubApps.list',
  'identity.providers.list', 'identity.providers.remove.preview', 'inbox.get', 'localServices.launcher.snapshot',
  'machines.access.grants.list', 'machines.add.command', 'machines.add.ssh.status', 'machines.agentIsolation.status',
  'machines.agents.install.list', 'machines.agents.install.status', 'machines.agents.list',
  'machines.agents.signIn.status', 'machines.capabilities.detect', 'machines.detail', 'machines.driveReach.get',
  'machines.isolation.get', 'machines.maintenance.get', 'machines.pools.get', 'machines.pools.list',
  'machines.pools.resolve', 'machines.presence.read', 'machines.processes.check', 'machines.processes.get',
  'machines.processes.list', 'machines.resources.outcomes.read', 'machines.resources.policy.get',
  'machines.roles.get', 'machines.roles.list', 'machines.runs.list', 'machines.scheduled.list',
  'machines.scheduled.watch', 'machines.security.inspect', 'machines.services.detail', 'machines.services.discovery',
  'machines.services.list', 'machines.setup.adminAccess.inspect', 'machines.storage.category.list',
  'machines.storage.path.capacity.get', 'machines.storage.summary.get', 'machines.vitals.get',
  'machines.vitals.history.get', 'machines.vitals.summaries.list', 'machines.work.summary.get',
  'machines.worker.policy.get', 'mcp.apps.resource.read', 'mcp.servers.list', 'mcp.servers.tools.list',
  'media.pexels.search', 'media.pixabay.search', 'media.unsplash.search', 'memory.status',
  'notifications.desktop.permission.read', 'notifications.push.permission.read', 'notifications.push.tokens.list',
  'notifications.webhooks.list', 'operator.community_index.reports.list', 'peerMediation.observability.unsubscribe',
  'plugin.webhook.endpoint.checkCorrespondence', 'plugin.webhook.endpoint.read', 'plugin.webhook.status.read',
  'plugins.execution_origin.list', 'plugins.npm_registry_profiles.list', 'plugins.permissions.grants.list',
  'plugins.sessionHooks.status.get', 'policy.check', 'policy.show', 'policy.templates',
  'projects.deploymentDefaults.read', 'projects.list', 'projects.pages.list', 'projects.service.placement.get',
  'projects.sources.list', 'projects.sources.read', 'projects.sources.setupRequirements', 'projects.trust.list',
  'projects.worker.copy.inspect', 'projects.worker.preferences.get', 'projects.worker.status',
  'registries.sources.detect', 'registries.sources.list', 'review.history.list', 'review.human.get', 'reviews.list',
  'scm.backend.describe', 'scm.branch.list', 'scm.commit.resolveOutcome',
  'scm.hostingRepository.describePublishTargets', 'scm.hostingRepository.get', 'scm.hostingRepository.resolveAddress',
  'scm.pullRequest.get', 'scm.pullRequest.list', 'scm.pullRequest.openCompose', 'scm.repository.discover',
  'scm.stash.list', 'scm.worktrees.enrichment', 'screenCapture.permissions.read', 'screenCapture.recording.status',
  'screenCapture.targets.list', 'search.settings.get', 'secrets.list', 'secrets.shared.disclosures.list',
  'secrets.shared.hostedCredentials.list', 'secrets.shared.list', 'secrets.shared.recipients.list',
  'secrets.sources.verify', 'secrets.usedBy', 'session.access.accounts.search', 'session.access.candidates.inspect',
  'session.access.principals.resolve', 'session.capabilities.get', 'session.continuation.inspect',
  'session.delivery.mute.list', 'session.folders.list', 'session.list.view.get',
  'session.permission.remote.grants.list', 'session.public_link.get', 'session.responsibility.candidates.list',
  'session.retention.leaving.list', 'session.retention.summary.get', 'session.skill_catalog.list',
  'session.tags.list', 'session.targets.resolve', 'session.terminals.list', 'session.vendor_plugin_catalog.list',
  'session.wait.idle', 'session.wake.list', 'session.work.get', 'sessions.external.operation.status.get',
  'sessions.external.status.get', 'sessions.runner.activation.get', 'sessions.spawn.capabilities.preview',
  'sessions.subagents.list', 'settings.column.filter.get', 'shell.column.get', 'skills.found.list', 'skills.list',
  'storage.inventory.read', 'store.listing.engagement.read', 'store.listing.mine', 'store.listing.publisher_preview',
  'supporter.profile.get', 'tasks.internal.grants', 'tasks.internal.list', 'tasks.internal.read',
  'teams.credentials.activity.list', 'teams.credentials.entitled.list', 'teams.credentials.externalKeys.list',
  'teams.credentials.get', 'teams.credentials.limits.list', 'teams.credentials.list',
  'teams.credentials.preparation.get', 'teams.credentials.requestPolicySupport.get',
  'teams.credentials.sourceResources.list', 'teams.credentials.sources.list', 'teams.credentials.usage.query',
  'teams.directory.groups.list', 'teams.directory.people.list', 'teams.directory.sourceSetup.list',
  'teams.directory.sources.get', 'teams.directory.sources.list', 'teams.directory.sources.remove.preview',
  'teams.externalGroupBindings.list', 'teams.get', 'teams.groups.get', 'teams.groups.list',
  'teams.groups.members.list', 'teams.identity.connections.list', 'teams.identity.connections.remove.preview',
  'teams.invitations.list', 'teams.invitations.preview', 'teams.list', 'teams.members.get',
  'teams.members.groups.list', 'teams.members.history.preparation.get', 'teams.members.list', 'teams.seats.get',
  'teams.sharedResources.summary', 'teams.usage.get', 'tools.call', 'tools.describe', 'tools.search',
  'ui.command_palette.list', 'ui.current_context.read', 'ui.side_chat.list', 'updates.get', 'usage.prices.get',
  'usage.recap.compose', 'usage.recap.private.compose', 'usage.sources.importCoverage', 'workflow.library.view.get',
  'workflow.run.view.get', 'workflow.trigger.test', 'workspace.files.link.get', 'workspace.sync.relationships.list',
  'workspace.tabs.closed.list', 'workspace.tabs.list',
]);

function allows(profile: ApprovalProfileV1, actionId: string): boolean {
  return isActionAllowedByProfileDefaultV1(resolveApprovalProfileActionDefaultV1(profile), actionId);
}

describe('Read only and what an Action hands back', () => {
  it('projects exactly the normalized built-in reads that the preset allows', () => {
    for (const spec of listActionSpecs()) {
      expect(isBuiltInReadOnlyProfileActionId(spec.id), spec.id).toBe(isBuiltInReadOnlyProfileActionDefinitionV1(spec));
    }
  });

  it('requires every built-in read to declare what it hands back, except the shrinking list', () => {
    const undeclared = listActionSpecs()
      .filter(spec => spec.safety === 'safe' && (spec.sideEffectClass === 'read' || spec.sideEffectClass === 'none')
        && spec.returnsContent === undefined)
      .map(spec => spec.id as string);
    const listed = new Set(UNDECLARED_READ_ACTION_IDS);
    expect(undeclared.filter(id => !listed.has(id)), 'declare returnsContent on these Actions').toEqual([]);
    const current = new Set(undeclared);
    expect(UNDECLARED_READ_ACTION_IDS.filter(id => !current.has(id)), 'delete these ids from the list').toEqual([]);
  });

  it('requires an opt-in to read test inbox message codes', () => {
    const readOnly = getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID);
    if (!readOnly) throw new Error('Missing built-in Read only profile');
    expect(allows(readOnly, TEST_INBOX_CODE_READ_ACTION_ID_V1)).toBe(false);
    expect(allows({
      ...readOnly,
      id: 'test-inbox',
      name: 'Test inbox',
      actions: { [TEST_INBOX_CODE_READ_ACTION_ID_V1]: {} },
    }, TEST_INBOX_CODE_READ_ACTION_ID_V1)).toBe(true);
  });

  it('keeps browser page content outside Read only while retaining Team compute inventory', () => {
    const readOnly = getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID);
    if (!readOnly) throw new Error('Missing built-in Read only profile');
    expect(allows(readOnly, 'browser.automation.semanticSnapshot')).toBe(false);
    expect(allows(readOnly, 'teams.compute.get')).toBe(true);
    expect(allows(readOnly, 'teams.compute.machines.list')).toBe(true);
  });

  it.each([
    'launch_profiles.read', 'roles.list', 'roles.get', 'mcp.servers.read', 'agents.acp.backends.get',
    'session.handoff.prepare_target_result.get',
  ])(
    'keeps environment values from %s outside Read only and leaves wider profiles unchanged', actionId => {
      const readOnly = getBuiltInApprovalProfileV1(READ_ONLY_APPROVAL_PROFILE_ID);
      if (!readOnly) throw new Error('Missing built-in Read only profile');
      expect(allows(readOnly, actionId)).toBe(false);
      expect(allows(readOnly, 'launch_profiles.search')).toBe(true);
      expect(allows({ id: 'account-default', name: 'Account default' }, actionId)).toBe(true);
      expect(allows({ ...readOnly, id: 'custom', actions: { [actionId]: {} } }, actionId)).toBe(true);
    },
  );
});
