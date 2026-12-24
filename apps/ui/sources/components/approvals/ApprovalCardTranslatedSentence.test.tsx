import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { describeApprovalActionFields } = await import('./approvalFieldValues');
const { readApprovalPreviewSummary } = await import('./actionApprovalPresentation');
const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
afterEach(() => { standardCleanup(); setPreferredLanguageFromSettings('en'); });
it('translates a generated consequence sentence in the existing ordinary row', async () => {
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');
    const presentation = describeApprovalActionFields({ actionId: 'artifact.folder.set',
        actionArgs: getActionSpec('artifact.folder.set').inputSchema.parse({ artifactId: 'notes', folderId: null, expectedRevision: 1 }) });
    const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" presentation={presentation} />);
    expect(screen.getTextContent()).toContain(t('approvals.clearsField', { field: 'Dossier' }));
    expect(screen.getTextContent()).not.toContain('Clears');
    await screen.unmount();
});
it('names the copy an agent\'s restore removes, from the reviewed input', () => {
    const actionArgs = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId: 'installation', targetLinkId: 'runtime',
        expectedRevision: 1, source: { kind: 'repository', snapshotId: 'b'.repeat(64) }, mode: 'confirm', prepareOperationId: 'prepared',
        earlierCopies: [{ name: 'happier_1_old', restoredAt: '2026-12-01T10:00:00.000Z' }] };
    const summary = readApprovalPreviewSummary({ summary: 'Stored by the host.' }, { actionId: 'deployments.backups.restore', actionArgs, status: 'open' });
    expect(summary).toContain('this removes happier_1_old, the copy kept by the restore of 2026-12-01T10:00:00.000Z. It holds what the app saved up to that restore.');
});
it.each([
    [{}, 'Remove uisf.timer from this machine. Its data and connections are kept', 'uisf.timer wird von diesem Rechner entfernt. Daten und Verbindungen bleiben erhalten'],
    [{ deleteData: true }, "Remove uisf.timer and delete its data on this machine. This can't be undone", 'uisf.timer und seine Daten werden auf diesem Rechner gelöscht. Das lässt sich nicht rückgängig machen'],
])('says in German what uninstalling a plugin does to its data (%o)', async (options, stored, german) => {
    await preloadTranslations('de');
    const request = { actionId: 'plugins.uninstall', actionArgs: { pluginId: 'uisf.timer', ...options }, status: 'open' as const };
    expect(readApprovalPreviewSummary({ summary: stored }, request)).toBe(stored);
    setPreferredLanguageFromSettings('de');
    expect(readApprovalPreviewSummary({ summary: stored }, request)).toBe(german);
});
