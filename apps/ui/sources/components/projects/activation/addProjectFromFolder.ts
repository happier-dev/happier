import type { WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';

import { seedAndOpenProjectDraft } from './projectOpenDraftSeed';
import { showProjectOpenDialog } from './projectOpenPresentation';

/**
 * Adds a folder as a Project over the current page, for a form that needs one and must keep what it holds: the folder
 * is picked, the Open dialog confirms it, and the form gets the checkout. Without a computer to browse, the Open
 * dialog asks for everything itself.
 */
export async function addProjectFromFolder(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    machineId: string | null;
    title: string;
    onAdded: (workspace: WorkspaceAddressV2) => void;
}>): Promise<void> {
    const { lifetime } = params;
    const serverId = lifetime.scope.serverId;
    const machineId = params.machineId ?? resolveUiAccountActionFallbackMachineId(lifetime.scope);
    const folder = machineId === null ? null : await openMachinePathBrowserModal({ machineId, serverId, title: params.title,
        selectionMode: 'directory', allowMachineChange: true });
    if (machineId !== null && !folder) return;
    await seedAndOpenProjectDraft({ lifetime,
        selection: { serverId, ...(folder ? { machineId: folder.machineId, source: { kind: 'folder', path: folder.path } } : {}),
            materialization: { kind: 'attach' } },
        navigate: route => showProjectOpenDialog(route, result => {
            if (lifetime.isCurrent()) params.onAdded(result.workspace);
        }) });
}
