import { showProcessConfirmDialog } from '@/components/machines/processes/ProcessConfirmDialog';
import { t } from '@/text';

import type { LocalServiceActionInvocationOptions } from './localServiceActionAdmission';

export type ServiceTerminalClosure = Readonly<{ id: string; name: string; port: number }>;

export async function confirmServiceTerminalClosures(terminals: readonly ServiceTerminalClosure[], batch = false): Promise<boolean> {
    if (terminals.length === 0) return true;
    const distinct = new Map(terminals.map(terminal => [terminal.id, terminal]));
    const decision = await showProcessConfirmDialog({
        testID: batch ? 'session-running-programs-close-terminals' : 'machine-processes-port-close-terminal',
        title: batch ? t('localServices.runningPrograms.stopAll') : t('machineProcesses.portMenu.closeTerminalTitle', { port: terminals[0]!.port }),
        paragraphs: [
            ...[...distinct.values()].map(({ name }) => t('machineProcesses.portMenu.closesTerminal', { name })),
            t('machineProcesses.portMenu.closeTerminalBody'),
        ],
        facts: [],
        confirmLabel: batch ? t('localServices.runningPrograms.stopAll') : t('machineProcesses.portMenu.confirmCloseTerminal'),
    });
    return decision === 'confirm';
}

export function serviceTerminalCloseConfirmation(terminal: ServiceTerminalClosure | undefined): LocalServiceActionInvocationOptions | undefined {
    return terminal ? { confirmation: () => confirmServiceTerminalClosures([terminal]), defaultUiConfirmation: true } : undefined;
}
