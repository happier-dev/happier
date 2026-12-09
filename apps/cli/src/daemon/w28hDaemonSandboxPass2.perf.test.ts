import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CLI_SRC = join(__dirname, '..');

function listStaticValueImports(relPath: string): string[] {
  const source = readFileSync(join(CLI_SRC, relPath), 'utf8');
  const specifiers: string[] = [];
  // Match top-level static `import ... from '...'` excluding `import type ...`.
  const regex = /^\s*import\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]\s*;/gmu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

describe('W28-H daemon & cloud sandbox Pass 2 boot-graph lightness contracts', () => {
  it.each([
    {
      file: 'daemon/workflows/workflowSessionStartup.ts',
      forbidden: [
        './coordinator',
        './invocationRecoveryObserver',
        '@/session/creation/prepareSessionCreationTarget',
        '@/daemon/sessionEncryption/requesterSessionCredentials',
        '@/settings/accountSettings/bootstrapAccountSettingsContext',
        '@/session/actions/enrichCliActionApprovalContext',
      ],
    },
    {
      file: 'daemon/connectedServices/refresh/ConnectedServiceRefreshCoordinator.ts',
      forbidden: [
        '../materialize/materializeConnectedServicesForSpawn',
      ],
    },
    {
      file: 'daemon/startup/createInstalledProjectFiniteRuntime.ts',
      forbidden: [
        '@/workspaces/projectSetup/projectFiniteAction',
        '@/workspaces/sync/workspaceSyncPreparation',
        '@/api/workspaces/workspaceWorkerPreferences',
      ],
    },
    {
      file: 'machines/reachability/prepareReachabilityJoinCredential.ts',
      forbidden: [
        '@/plugins/runtime/context/accountPluginSecretCustody',
        '@/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost',
      ],
    },
    {
      file: 'daemon/providers/sessionTeamCredentialProviderBindingComposition.ts',
      forbidden: [
        '@/providers/broker/sessionTeamCredentialProviderBinding',
        '@/session/services/sessionTeamCredentialLaunch',
        '../peer/iroh/providerBrokerMachineCarrierTunnelOpen',
      ],
    },
    {
      file: 'capabilities/systemTasks/liveSystemTasksRunner.ts',
      forbidden: [
        './ssh/liveRemoteSshBootstrap',
        './relayRuntime/liveRelayRuntime',
        './ssh/discoverConfiguredSshHosts/task',
        './kinds/cliUpdateRemote',
      ],
    },
    {
      file: 'capabilities/installJobs/agentInstallJobOwner.ts',
      forbidden: [
        './executeAgentInstall',
        '@happier-dev/cli-common/agents',
      ],
    },
    {
      file: 'daemon/agentRuntime/sessionBridgeAuthorization.ts',
      forbidden: [
        './requesterLaunchCatalogs',
        '@/plugins/runtime/retainedPluginSourceAttestation',
      ],
    },
    {
      file: 'daemon/externalActions/managedReviewedChild.ts',
      forbidden: [
        '@/daemon/local/services/actions/projectServiceMoveChildren',
        '@/session/creation/prepareEnrolledSessionProjectFiles',
        '@/session/creation/managedSessionDirectories',
        '@happier-dev/protocol/actions/actionSpecs',
      ],
    },
    {
      file: 'scm/scmBackendCatalog.ts',
      forbidden: [
        './pluginBackends/runtimeRegistry',
      ],
    },
  ])('$file keeps on-demand heavy subtrees off the static boot import graph', ({ file, forbidden }) => {
    const imports = listStaticValueImports(file);
    for (const specifier of forbidden) {
      expect(imports, `${file} should lazily import ${specifier}`).not.toContain(specifier);
    }
  });
});
