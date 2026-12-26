import * as React from 'react';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { afterEach, expect, it, vi } from 'vitest';
import { expandDisclosureAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { describeApprovalActionFields } = await import('./approvalFieldValues');
const { readApprovalPreviewSummary } = await import('./actionApprovalPresentation');
const { resolveActionSummary } = await import('@/text/actionTitles');
const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
afterEach(() => { standardCleanup(); setPreferredLanguageFromSettings('en'); });
it('translates a branch merge and preserves braces in the branch name', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const preview = { summary: 'Merge feature/{source} into your current branch.' };
    const request = { actionId: 'scm.branch.merge', actionArgs: { cwd: '.', sourceRef: 'feature/{source}' } };
    expect(readApprovalPreviewSummary(preview, request)).toBe('feature/{source} in deinen aktuellen Branch zusammenführen.');
    expect(readApprovalPreviewSummary(preview, { ...request, actionArgs: { cwd: '.' } })).toBe(preview.summary);
});

it('uses the localized widget size in the retained approval sentence', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const actionId = 'widgets.item.add';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        surface: { serverId: 'home', accountId: 'account', owner: { kind: 'sessionBoard', sessionId: 'session' } },
        instance: { v: 1, id: 'travel-widget', definition: { kind: 'artifact', artifactId: 'travel-widget' },
            bindings: {}, displayName: 'Reiseplan' },
        size: 'small',
    });
    const preview = { summary: 'Add “Reiseplan” (small) to Session board.' };
    expect(readApprovalPreviewSummary(preview, { actionId, actionArgs, status: 'open' }))
        .toBe(`„Reiseplan“ (${t('widgetAdd.sizes.small')}) hinzufügen: Session-Board.`);
});

it('localizes technical widget and setting labels while retaining exact operands', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const actionId = 'widgets.item.add';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        surface: { serverId: 'travel-home', accountId: 'travel-account', owner: { kind: 'sessionBoard', sessionId: 'session' } },
        instance: { v: 1, id: 'travel-widget', definition: { kind: 'artifact', artifactId: 'travel-widget' },
            bindings: {}, displayName: 'Reiseplan' },
        size: 'small',
    });
    const requests = [{ actionId, actionArgs, expected: ['Widget-Bereich › Home-ID', 'travel-home', 'travel-account'] },
        { actionId: 'settings.set', actionArgs: { anchor: 'appearance.themeMode', value: 'dark' },
            expected: ['Einstellung', 'appearance.themeMode'] }];
    for (const { expected, ...request } of requests) {
        const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" presentation={describeApprovalActionFields(request)} />);
        try {
            await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
            const text = screen.getTextContent();
            for (const value of expected) expect(text).toContain(value);
            expect(text).not.toContain('Widget surface');
            expect(text).not.toContain('Setting');
        } finally {
            await screen.unmount();
        }
    }
});

it('reads the Workflow schedule approval mode in the App language', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const actionId = WORKFLOW_TRIGGER_ADD_ACTION_ID;
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        workflow: '00000000-0000-4000-8000-000000000274', project: { machineId: 'machine-1', directory: '/repo' },
        actionApproval: 'automatic', trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 3 * * *', everyMs: null, timezone: 'UTC' } },
    });
    const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" presentation={describeApprovalActionFields({ actionId, actionArgs })} />);
    try {
        expect(screen.getTextContent()).toContain(t('approvals.title'));
        expect(screen.getTextContent()).toContain(t('settingsApiTokens.grant.deployApproval.automatic'));
        expect(screen.getTextContent()).not.toContain('Action approval');
        expect(screen.getTextContent()).not.toContain('automatic');
    } finally {
        await screen.unmount();
    }
});

it('explains document creation in German on an approval card', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const actionId = 'artifact.create';
    const actionArgs = { title: 'Reiseplanung', body: 'Fahrkarten buchen' };
    const summary = readApprovalPreviewSummary({ summary: 'Save a new document to your account.' },
        { actionId, actionArgs, status: 'open' });
    expect(summary).toBe('Neues Dokument in deinem Konto speichern.');
});

it('translates a saved approval consequence whose source omits the final period', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const request = { actionId: 'session.bot.set', actionArgs: { sessionId: 'session', bot: null }, status: 'open' as const };
    const summary = readApprovalPreviewSummary({ summary: 'Make this Bot a regular Session and clear its pause' }, request);
    expect(summary).toBe('Diesen Bot in eine normale Session umwandeln und die Pause aufheben.');
});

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
it('names the copy an agent\'s restore removes, from the reviewed input', async () => {
    const actionArgs = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId: 'installation', targetLinkId: 'runtime',
        expectedRevision: 1, source: { kind: 'repository', snapshotId: 'b'.repeat(64) }, mode: 'confirm', prepareOperationId: 'prepared',
        earlierCopies: [{ name: 'happier_1_old', restoredAt: '2026-12-01T10:00:00.000Z' }] };
    const summary = readApprovalPreviewSummary({ summary: 'Stored by the host.' }, { actionId: 'deployments.backups.restore', actionArgs, status: 'open' });
    expect(summary).toContain('this removes happier_1_old, the copy kept by the restore of 2026-12-01T10:00:00.000Z. It holds what the app saved up to that restore.');
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const request = { actionId: 'deployments.backups.restore', actionArgs, status: 'open' as const };
    expect(readApprovalPreviewSummary({ summary: 'Stored by the host.' }, request))
        .toContain('Sobald die App wieder läuft, wird happier_1_old gelöscht. Diese Kopie stammt von der Wiederherstellung am 2026-12-01T10:00:00.000Z.');
    expect(readApprovalPreviewSummary({ summary: 'Stored by the host.' },
        { ...request, actionArgs: { ...actionArgs, earlierCopies: undefined } })).toBe('Stored by the host.');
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
const domainRequest = (content: unknown) => ({ actionId: DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, status: 'open' as const, actionArgs: { serverId: 'home',
    environmentId: 'environment', expectedRevision: 1, domainId: 'domain', targetLinkId: 'runtime', expectedTargetLinkRevision: 1, requestKey: 'request', content } });
const domainTarget = { service: 'app', containerPort: 8080 };
const temporaryAddress = (id: string) => ({ hostname: null, target: domainTarget,
    ingress: { provider: { kind: 'builtin', id }, config: { machineId: 'machine' }, credentialRefs: [] } });
it.each([
    [temporaryAddress('tailscaleServe'), 'app bekommt eine Adresse, die nur Geräte in deinem Tailscale-Netzwerk öffnen können.'],
    [temporaryAddress('cloudflareQuick'), 'app bekommt eine vorübergehende Adresse, die jeder mit dem Link öffnen kann.'],
    [{ hostname: 'app.example.com', target: domainTarget }, 'app.example.com öffnet app für alle, die diesen Server erreichen.'],
    [{ hostname: 'app.example.com', target: { kind: 'provider' } }, 'app.example.com öffnet die App für alle im Internet.'],
])('says in German which address an agent asks for and who can reach it (%o)', async (content, german) => {
    await preloadTranslations('de');
    const request = domainRequest(content);
    const english = getActionSpec(request.actionId).approvalPresentation?.summary?.(request.actionArgs);
    if (!english) throw new Error('Missing English sentence');
    expect(resolveActionSummary(request.actionId, english, request.actionArgs)).toBe(english);
    // Requests saved before carry the old sentence; the reader says what this input does.
    expect(readApprovalPreviewSummary({ summary: 'Configure this Domain.' }, request)).toBe(english);
    setPreferredLanguageFromSettings('de');
    expect(readApprovalPreviewSummary({ summary: 'Configure this Domain.' }, request)).toBe(german);
});

it('translates a Browser approval without changing the host', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const request = { actionId: 'browser.navigate', actionArgs: { kind: 'navigate', browserSessionId: 'browser-session-1',
        viewId: 'view-1', commandId: 'command-3', url: 'https://shop.example.com/cart?draft=1' } };
    expect(readApprovalPreviewSummary({ summary: 'Go to shop.example.com in the Browser.' }, request))
        .toBe('Im Browser zu shop.example.com wechseln.');
});

it('translates an approval to scaffold a plugin without interpreting the directory', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const request = { actionId: 'plugins.scaffold',
        actionArgs: { targetDir: '/projects/sketch-{subject}', id: 'local.sketch', name: 'Sketch' } };
    expect(readApprovalPreviewSummary({ summary: 'Create a new plugin in /projects/sketch-{subject}.' }, request))
        .toBe('Ein neues Plugin in /projects/sketch-{subject} erstellen.');
});

it('translates the captured Crew changes and preserves a legacy preview', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const request = { actionId: 'crews.update', actionArgs: {} };
    const summary = 'Update “Morning”. Remove Sam. Add Rose.';
    expect(readApprovalPreviewSummary({ summary, crewUpdate: { name: 'Morning',
        changes: [{ kind: 'removed', name: 'Sam' }, { kind: 'new', name: 'Rose' }] } }, request))
        .toBe('„Morning“ aktualisieren. Sam entfernen. Rose hinzufügen.');
    expect(readApprovalPreviewSummary({ summary }, request)).toBe(summary);
});

it('translates the captured name of a saved widget group', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const request = { actionId: 'widgets.fragment.delete',
        actionArgs: { account: { serverId: 'home', accountId: 'account' }, artifactId: 'saved-group' } };
    const summary = 'Delete “Old checks” from Your widgets.';
    expect(readApprovalPreviewSummary({ summary, widgetLibraryName: 'Old checks' }, request))
        .toBe('„Old checks“ aus „Deine Widgets“ löschen.');
    expect(readApprovalPreviewSummary({ summary }, request)).toBe(summary);
});

it('names the command although an older computer stored a sentence without it', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const actionId = 'machines.terminal.open';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        serverId: 'home', machineId: 'machine', terminalKey: 'terminal', cwd: '/work/project', cols: 80, rows: 24,
        launch: { kind: 'shell_command', command: 'npm test' },
    });
    expect(readApprovalPreviewSummary({ summary: 'Open a terminal in “project”.' }, { actionId, actionArgs, status: 'open' }))
        .toBe('Ein Terminal in „project“ öffnen und „npm test“ ausführen.');
});
