import { t } from '@/text';

export async function selectSessionWorkspaceForResume(machineId: string, serverId?: string | null): Promise<string | null> {
    const { openMachinePathBrowserModal } = await import('@/components/ui/pathBrowser/openMachinePathBrowserModal');
    return await openMachinePathBrowserModal({
        machineId,
        serverId,
        title: t('newSession.selectWorkingDirectoryTitle'),
        selectionMode: 'directory',
    });
}
