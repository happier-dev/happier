import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { HOME_RUNTIME_ACTION_IDS_V1, HOME_RUNTIME_ACTION_INPUT_SCHEMAS_V1 as inputs,
  HOME_RUNTIME_ACTION_OUTPUT_SCHEMAS_V1 as outputs, HomeRuntimeSystemTaskOutputV1Schema, HomeRuntimeRestartOutputV1Schema } from '../../home/runtime/actionsV1.js';
import { isHomeRuntimePathPresentationActionId } from '../../home/runtime/actionIdsV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { projectSessionAllowedSystemTaskOutcome } from '../executor/sessionAllowedOutcome.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { stripBrowserDiagnosticUrlValues } from '../../browser/diagnostics/egress/url.js';
import { projectRelayAccessConfigV1 } from '../../system/tasks/relayAccessConfigV1.js';

const homeRuntimeActionCopy = {
  'relay.access.status': ['Get relay access status', 'See the relay access method and its current status for this Home.'],
  'relay.access.configure': ['Configure relay access', 'Set how this Home can be reached through a relay.'],
  'relay.access.disable': ['Disable relay access', 'Turn off relay access for this Home.', { titleKey: 'settings.relayAccess.disableAction' }],
  'relay.runtime.status': ['Get local runtime status', 'See whether this device’s local Home runtime is installed and running.'],
  'relay.runtime.install_or_update': ['Install or update local runtime', 'Install or update the local Home runtime on this device. With goBackToPreviousVersion, an unfinished update is undone instead: the previous version and its data return, and everything saved since that update began is lost.'],
  'relay.runtime.start': ['Start local runtime', 'Start the local Home runtime on this device.'],
  'relay.runtime.stop': ['Stop local runtime', 'Stop the local Home runtime. This Home may become temporarily unavailable.'],
  'relay.runtime.restart': ['Restart local runtime', 'Restart the local Home runtime on this device.'],
  'relay.runtime.uninstall': ['Uninstall local runtime', 'Remove the local Home runtime installation from this device.'],
  'relay.runtime.personal_home.inspect': ['Inspect Personal Home', 'See the Personal Home hosted on this device and its current state.'],
  'relay.runtime.personal_home.backup': ['Back up Personal Home', 'Create a backup archive of this Personal Home at the chosen destination.'],
  'relay.runtime.personal_home.verify_backup': ['Verify Personal Home backup', 'Check whether the selected Personal Home backup archive is valid.'],
  'relay.runtime.personal_home.restore': ['Restore Personal Home', 'Restore a Personal Home from the selected backup archive.'],
  'relay.runtime.personal_home.recover_restore': ['Recover interrupted Personal Home restore', 'Recover an interrupted Personal Home restore.'],
  'relay.runtime.personal_home.erase': ['Erase Personal Home', 'Permanently erase the Personal Home stored on this device.'],
  'relay.runtime.personal_home.claim': ['Claim Personal Home from its hosting desktop', 'Make this device’s Personal Home accessible to the selected Account.'],
  'relay.runtime.personal_home.relocate': ['Move Personal Home', 'Move the selected Personal Home to a different hosting device.'],
  'relay.runtime.personal_home.choose_archive': ['Choose Personal Home backup archive', 'Choose a Personal Home backup archive using this device’s file picker.'],
  'relay.runtime.personal_home.choose_backup_destination': ['Choose Personal Home backup destination', 'Choose where this device should write the Personal Home backup.'],
  'relay.runtime.open_path': ['Open runtime data or logs', 'Open the selected local runtime data or log location.'],
  'relay.runtime.reveal_output': ['Reveal runtime output', 'Show the local output for a Home runtime operation.'],
  'relay.runtime.task.cancel': ['Cancel local runtime task', 'Request cancellation of a local Home runtime task.'],
  'home.runtime.get': ['Get Home runtime information', 'See where this Home’s runtime is hosted and its current status.'],
  'home.runtime.restart': ['Restart Home on connected Machine', 'Restart this Home through the selected connected Machine.'],
} as const;
const reads: ReadonlySet<string> = new Set(['relay.access.status', 'relay.runtime.status',
  'relay.runtime.personal_home.inspect', 'relay.runtime.personal_home.verify_backup', 'home.runtime.get']);
const presentation: ReadonlySet<string> = new Set(['relay.runtime.personal_home.choose_archive',
  'relay.runtime.personal_home.choose_backup_destination', 'relay.runtime.reveal_output']);

/** User-supplied URLs may contain credentials, even with reference-only provider credentials. */
function projectRelayAccessInput(value: unknown): unknown {
  const input = readRecord(value);
  return {
    config: projectRelayAccessConfigV1(input.config),
    ...(typeof input.upstreamUrl === 'string' ? { upstreamUrl: stripBrowserDiagnosticUrlValues(input.upstreamUrl) } : {}),
  };
}

function createHomeRuntimeActionSpecsV1() {
  return HOME_RUNTIME_ACTION_IDS_V1.map((id): PreNormalizedActionSpec => {
  const read = reads.has(id);
  const danger = !read && !presentation.has(id);
  const outputSchema = outputs[id];
  return {
    id, approval: { result: 'required' }, title: homeRuntimeActionCopy[id][0], ...homeRuntimeActionCopy[id][2], description: 'Use the addressed Home or answering client’s existing runtime and SystemTask owner.',
    ...(id === 'home.runtime.restart' || id === 'relay.runtime.restart'
      ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    ...(id === 'relay.runtime.personal_home.claim' ? { irreversible: true as const } : {}),
    returnsContent: 'none',
    safety: danger ? 'danger' : 'safe', sideEffectClass: read ? 'read' : danger ? 'danger' : 'write', changesAccount: !read,
    requiredAuthority: 'account_automation', executionPlacement: id === 'home.runtime.restart' ? 'machine' : 'client',
    placements: [], surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: id === 'home.runtime.restart', rpc: false },
    bindings: { mcpToolName: id.replaceAll('.', '_') },
    ...(id === 'home.runtime.restart' ? {
      cli: { commands: [{ path: id.split('.').map(segment => segment.replaceAll('_', '-')), visibility: 'canonical' as const }], acceptsServerId: true },
    } : {}),
    inputSchema: inputs[id], outputSchema,
    ...(isHomeRuntimePathPresentationActionId(id) ? { sessionAllowedOutcome: false }
      : outputSchema === HomeRuntimeSystemTaskOutputV1Schema || outputSchema === HomeRuntimeRestartOutputV1Schema
        ? { sessionAllowedOutcome: result => projectSessionAllowedSystemTaskOutcome(outputSchema, result) } : {}),
    inputHints: { description: homeRuntimeActionCopy[id][1], fields: [
      ...(id === 'home.runtime.restart' ? [{ path: 'machineId', title: 'Machine', widget: 'text' as const, required: true }] : []),
      ...(id === 'relay.runtime.personal_home.relocate' ? [
        { path: 'hostId', title: 'Destination host', widget: 'text' as const, required: true },
        { path: 'sourceServerId', title: 'Source Home', widget: 'text' as const, required: true },
      ] : []),
      ...(id.startsWith('relay.runtime.personal_home.') && !presentation.has(id) && id !== 'relay.runtime.personal_home.relocate'
        ? [{ path: 'purpose.canonicalServerUrl', title: 'Personal Home', widget: 'url' as const, required: true }] : []),
      ...(id === 'relay.runtime.personal_home.restore' || id === 'relay.runtime.personal_home.verify_backup'
        ? [{ path: 'personalHomeOperation.archivePath', title: 'Backup archive', widget: 'text' as const, required: true }] : []),
      ...(id === 'relay.runtime.personal_home.backup' ? [{ path: 'personalHomeOperation.outputPath', title: 'Backup output', widget: 'text' as const }] : []),
      ...(id === 'relay.runtime.personal_home.claim' ? [{ path: 'personalHomeOperation.accountId', title: 'Account', widget: 'text' as const, required: true }] : []),
      ...(id === 'relay.access.configure' ? [
        { path: 'config', title: 'Access selection', widget: 'json' as const, required: true },
        { path: 'upstreamUrl', title: 'Upstream URL', widget: 'url' as const },
      ] : []),
      ...(isHomeRuntimePathPresentationActionId(id) ? [{ path: 'path', title: 'Path', widget: 'text' as const, required: true }] : []),
      ...(id === 'relay.runtime.task.cancel' ? [{ path: 'taskId', title: 'Local task', widget: 'text' as const, required: true }] : []),
    ] },
    ...(id === 'relay.access.configure' ? { approvalInputCustody: 'live_only', projectObservationInput: projectRelayAccessInput } : {}),
  };
});
}

export const HOME_RUNTIME_ACTION_SPECS_V1: ReturnType<typeof createHomeRuntimeActionSpecsV1> = lazyActionSpecArray(createHomeRuntimeActionSpecsV1);
