import type { ActionId } from './actionIds.js';
import type { ActionSpec } from './actionSpecs.js';
import { MACHINE_ACCESS_GRANT_REMOVE_ACTION_ID_V1, MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1, MACHINE_ACCESS_LEAVE_ACTION_ID_V1 } from './specs/machine/accessActionIdsV1.js';

/**
 * A command that a person types at their own command line is their yes. These Actions still ask there, and so does every
 * Action whose spec says it can't be undone.
 */

/**
 * Lets others in or opens the Account. The question is a pause to read who gets what. It is no barrier: whoever uses the
 * person's sign-in can answer it too.
 */
const LETS_OTHERS_IN: readonly ActionId[] = [
  MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1, 'localServices.publicPreview.create',
  'session.access.grant.set', 'session.access.context.set', 'session.public_link.create',
  'discussion.invite', 'discussion.second_opinion.start', 'discussion.access.grants.set',
  'artifact.access.grants.set', 'artifact.folders.shared.grants.set', 'artifact.folders.shared.placement.set', 'artifact.folders.shared.reparent',
  'artifact.public_link.create', 'artifact.public_link.update',
  'plugins.collections.shared.grants.set', 'projects.sources.moveToTeam',
  'secrets.shared.create', 'secrets.shared.promote', 'secrets.shared.grants.set',
  'teams.credentials.create', 'teams.credentials.update', 'teams.credentials.audience.set', 'teams.credentials.externalKeys.create',
  'teams.credentials.externalKeys.authorize',
  'teams.members.add', 'teams.members.role.set', 'teams.members.reactivate', 'teams.groups.members.add',
  'teams.invitations.create', 'teams.invitations.reissue', 'teams.seatRequests.decide',
  'teams.externalGroupBindings.set', 'teams.directory.sources.create', 'teams.directory.sources.resume',
  'teams.identity.connections.enable', 'teams.identity.workos.adminPortalLink.create',
  'teams.policy.set', 'teams.restore', 'teams.groups.restore',
  'home.accounts.role.set', 'home.accounts.enable', 'home.compute.access.set', 'home.policy.set', 'home.settings.set',
  'home.identity.connections.enable', 'home.identity.workos.adminPortalLink.create',
  'identity.providers.create', 'identity.providers.update', 'identity.providers.enable',
  'account.apiTokens.create', 'account.apiTokens.update', 'account.apiTokens.approvalProfile.bind',
  'machines.pairing.create',
];

/** The Home takes these only from the App's sign-in. Without a request the command could only be refused. */
const TAKEN_FROM_APP_ONLY: readonly ActionId[] = [
  MACHINE_ACCESS_GRANT_REMOVE_ACTION_ID_V1, MACHINE_ACCESS_LEAVE_ACTION_ID_V1, 'machines.replacement.set', 'machines.replacement.clear',
  'account.password.enroll', 'account.password.change',
  'account.apiTokens.approvalProfile.retry',
];

/** The host finds out first what is lost or allowed, and only the question shows it to the person. */
const SHOWS_WHAT_THE_HOST_FOUND: readonly ActionId[] = [
  'deployments.rollback', 'scm.change.discard', // data that is replaced or dropped
  'teams.members.suspend', 'home.accounts.disable', // Team items that nobody can open afterwards
  'plugins.dev.install', // the packages it fetches
  'projects.prepare', // the repository's setup commands, also when a typed Run or Session start meets them
  'localServices.launcher.start', // the command and the Project's setup; this yes also allows a setup nobody allowed yet
];

const ASKS_DESPITE_TYPED_COMMAND: ReadonlySet<string> = new Set([...LETS_OTHERS_IN, ...TAKEN_FROM_APP_ONLY, ...SHOWS_WHAT_THE_HOST_FOUND]);

export function asksDespiteTypedCommandV1(actionId: string): boolean {
  return ASKS_DESPITE_TYPED_COMMAND.has(actionId);
}

/**
 * A person's own press in the App is their yes. Of the Actions that declare `uiConfirmation: 'policy'`, only these and the
 * ones that can't be undone still ask once. The list adds no question to an Action without that declaration.
 */
const ASKS_DESPITE_APP_PRESS: ReadonlySet<string> = new Set<ActionId>([
  ...LETS_OTHERS_IN, ...SHOWS_WHAT_THE_HOST_FOUND,
  // Destruction, withdrawal, interrupted work or removal of a recovery path.
  'deployments.broker.credentials.withdraw', 'registries.sources.delete', 'projects.worker.copy.retire',
  'widgets.area.layout.delete', 'widgets.definition.delete', 'widgets.fragment.delete',
  'launch_profiles.delete', 'launch_profiles.legacy.convert', 'launch_profiles.legacy.resolve_conflict',
  'mcp.servers.delete', 'skills.machine.uninstall', 'providers.connections.delete',
  'remote_hosts.daemon.stop', 'remote_hosts.relay.stop', 'remote_hosts.tunnel.stop',
  'account.signOut', 'notifications.push.tokens.remove', 'machines.agents.uninstall',
  'homes.clientCertificate.remove', 'machines.terminal.close', 'machines.terminal.restart', 'machines.processes.kill',
  'machines.reboot', 'workspace.sync.relationship.terminate', 'memory.clear_index', 'agents.acp.backends.delete',
  'plugins.uninstall', 'plugins.sessionHooks.uninstall', 'plugins.settings.reset', 'plugin.webhook.delivery.discard',
  'account.identity.disconnect', 'machines.managed.cancel', 'machines.setup.remove',
  'machines.managed.rebuild', 'machines.managed.retire', 'teams.archive', 'teams.groups.members.remove',
  // Changes to spend or running capacity.
  'billing.plan.change', 'billing.plan.cancel', 'deployments.services.copies', 'machines.managed.resize',
  // Changes to access or the audience for content.
  'deployments.broker.credentials.set', 'providers.connections.endpoint.set', 'widgets.item.network.set', 'widgets.snapshot.post',
  'remote_hosts.relay.configure', 'machines.homeClientCertificate.set', 'machines.access.prepareKeys',
  'machines.agentIsolation.set', 'machines.setup.adminAccess.set', 'machines.reachability.configure',
  'plugin.webhook.endpoint.credential.private.write', 'machines.managed.credentials.install',
  'store.publish', 'store.listing.publish_version', 'store.listing.update_metadata', 'store.withdraw',
  // A prepared review shows the work or code the host will run.
  'deployments.promote', 'notifications.test', 'agents.acp.backends.installFromRegistry', 'plugins.install', 'plugins.sessionHooks.install',
  'machines.setup.apply', 'machines.setup.updates.apply', 'machines.setup.updates.rollout', 'teams.setup.run',
]);

export function asksDespiteAppPressV1(actionId: string): boolean {
  return ASKS_DESPITE_APP_PRESS.has(actionId);
}

/** Whether a person is asked by default after typing this command. Small enough for a help page, unlike the approval policy. */
export function asksAfterTypedCommandV1(spec: Pick<ActionSpec, 'id' | 'approvalPolicy' | 'irreversible' | 'safety'>): boolean {
  const { approvalPolicy: policy } = spec;
  return policy?.pluginCaptureWaiver === true || policy?.requiredSurfaces?.includes('cli') === true
    || spec.safety === 'danger' && policy?.directSurfaces?.includes('cli') !== true
      && (spec.irreversible === true || asksDespiteTypedCommandV1(spec.id));
}
