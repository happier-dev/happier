import { describe, expect, it } from 'vitest';

import { describeApprovalActionFields, describeApprovalRequestFields, projectApprovalStructuredAnswers, readAcknowledgedActionResult, resolveApprovalRequestApproveAdmission } from './approvalFieldValues';
import { resolveAcknowledgedActionInverse } from './actionResultFacts';
import { presentActionApproval, readApprovalPreviewSummary } from './actionApprovalPresentation';
import { readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { formatHappierDataBytes, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { resolveApprovalRequestTitle } from './approvalRequestTitle';
import { resolveTargetApprovalDisplayStatus } from './approvalStatusLabel';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { resolveActionTitleKey } from '@/text/translations/actionTitleKeys';

it('reads requested Project variable names without showing the setup intent object', () => {
    const actionId = 'projects.setup.set';
    const actionArgs = {
        projectRef: { serverId: 'home', projectKey: 'project' },
        workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/repo' },
        expectedRevision: 'absent',
        intent: { kind: 'addVariableNames', names: ['BUILD_KEY', 'DEPLOY_TOKEN'] },
    };
    expect(presentActionApproval({ actionId, actionArgs }).summary).toContain('BUILD_KEY, DEPLOY_TOKEN');
    const fields = describeApprovalActionFields({ actionId, actionArgs });
    expect(fields.unrepresentable).toBeNull();
    expect(fields.rows).toContainEqual(expect.objectContaining({ path: 'intent', technical: true }));
});

it('localizes a reviewed Project inheritance consequence in App confirmations and saved requests', async () => {
    await preloadTranslations('de');
    const language = getPreferredLanguage();
    setPreferredLanguageFromSettings('de');
    try {
        const actionId = 'projects.setup.set';
        const actionArgs = getActionSpec(actionId).inputSchema.parse({
            projectRef: { serverId: 'home', projectKey: 'project' },
            workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/repo' },
            expectedRevision: 1,
            intent: { kind: 'addVariableNames', names: ['BUILD_KEY'] },
        });
        const base = 'BUILD_KEY.';
        const warning = "If the Project has other keys, they will be used again.";
        const translated = 'Falls das Projekt weitere Schlüssel hat, werden sie wieder verwendet.';
        const preview = { summary: [base, warning].join('\n\n'), actionArgs };
        const direct = presentActionApproval({ actionId, actionArgs, preview, kind: 'confirmation',
            authoredSummary: preview.summary }).summary;
        const saved = readApprovalPreviewSummary(preview, { actionId, actionArgs });
        for (const summary of [direct, saved]) {
            expect(summary).toContain('BUILD_KEY');
            expect(summary?.split(translated)).toHaveLength(2);
            expect(summary).not.toContain(warning);
        }
        expect(readApprovalPreviewSummary({ summary: base, actionArgs }, { actionId, actionArgs })).not.toContain(translated);
    } finally {
        setPreferredLanguageFromSettings(language);
    }
});

it('names the Action, who uses it and the answer when a rule change asks for approval', () => {
    const rows = (actionArgs: Record<string, unknown>) => describeApprovalActionFields({ actionId: 'actions.policy.set', actionArgs }).rows
        .map(row => row.kind === 'value' ? [row.path, row.title, row.value, ...(row.technical ? ['technical'] : [])] : [row.path]);
    expect(rows({ actionId: 'review.start', audience: 'cli', mode: 'ask_first' })).toEqual([
        ['actionId', t('actionPicker.actionId'), t(resolveActionTitleKey('review.start')!)],
        ['actionId.exact', t('actionPicker.actionId'), 'review.start', 'technical'],
        ['audience', 'Used by', t('settingsActions.targets.cli.title')],
        ['mode', 'Rule', t('settingsActions.modes.askFirst')],
    ]);
    // An installed plugin's Action has no host title: its exact id stays.
    expect(rows({ actionId: 'acme.tools/deploy', audience: 'agent', mode: 'allowed' })[0]).toEqual(
        ['actionId', t('actionPicker.actionId'), 'acme.tools/deploy']);
    // Two Actions share a name: the card still tells them apart.
    const [view, workspace] = ['browser.view.open', 'browser.workspace.open'].map(actionId => rows({ actionId, audience: 'agent', mode: 'allowed' }));
    expect(view![0]).toEqual(workspace![0]);
    expect(view![1]![2]).toBe('browser.view.open');
    expect(workspace![1]![2]).toBe('browser.workspace.open');
});

it('uses the App’s German path labels in filesystem and terminal approvals', async () => {
    await preloadTranslations('de');
    const language = getPreferredLanguage();
    setPreferredLanguageFromSettings('de');
    try {
        const rootPath = '/checkout';
        const write = describeApprovalRequestFields({ actionId: 'daemon.filesystem.writeFile',
            actionArgs: { rootPath, path: '/checkout/results.txt', content: 'aGk=' }, status: 'open' });
        expect(write.rows.find(row => row.path === 'rootPath')?.title).toBe(t('sessionsList.workspaceRoot'));
        expect(write.rows.find(row => row.path === 'path')?.title).toBe(t('promptLibrary.supportingFilePathLabel'));
        expect(write.rows.find(row => row.path === 'content')?.title).toBe(t('artifacts.bodyLabel'));
        const remove = describeApprovalRequestFields({ actionId: 'daemon.filesystem.delete',
            actionArgs: { rootPath, path: '/checkout/old', recursive: true }, status: 'open' });
        expect(remove.rows.find(row => row.path === 'path')?.title).toBe(t('common.path'));
        const terminal = describeApprovalRequestFields({ actionId: 'machines.terminal.open',
            actionArgs: { serverId: 'home', machineId: 'machine', terminalKey: 'term', cwd: rootPath,
                launch: { kind: 'shell_command', command: 'pwd' } }, status: 'open' });
        expect(terminal.rows.find(row => row.path === 'cwd')?.title).toBe(t('newSession.recipeComposerDirectory'));
    } finally {
        setPreferredLanguageFromSettings(language);
    }
});

it('uses the App’s German working directory label in Git approval details', async () => {
    await preloadTranslations('de');
    const language = getPreferredLanguage();
    setPreferredLanguageFromSettings('de');
    try {
        const actionId = 'scm.remote.push';
        const actionArgs = getActionSpec(actionId).inputSchema.parse({
            cwd: '/checkout', remote: 'origin', branch: 'main',
        });
        expect(describeApprovalRequestFields({ actionId, actionArgs, status: 'open' })
            .rows.find(row => row.path === 'cwd')?.title).toBe(t('newSession.recipeComposerDirectory'));
    } finally {
        setPreferredLanguageFromSettings(language);
    }
});

it('uses the localized described value in settings approval details', async () => {
    await preloadTranslations('de');
    const language = getPreferredLanguage();
    setPreferredLanguageFromSettings('de');
    try {
        const presentation = describeApprovalRequestFields({
            actionId: 'settings.set',
            actionArgs: { anchor: 'appearance.themeMode', value: 'dark' },
            status: 'open',
        });
        expect(presentation.rows.find(row => row.path === 'value')).toMatchObject({
            kind: 'value',
            value: 'In den dunklen Modus wechseln',
        });
    } finally {
        setPreferredLanguageFromSettings(language);
    }
});

it('uses the localized size label in widget approval details', async () => {
    await preloadTranslations('de');
    const language = getPreferredLanguage();
    setPreferredLanguageFromSettings('de');
    try {
        const actionId = 'widgets.item.add';
        const actionArgs = getActionSpec(actionId).inputSchema.parse({
            surface: { serverId: 'home', accountId: 'account', owner: { kind: 'sessionBoard', sessionId: 'session' } },
            instance: { v: 1, id: 'travel-widget', definition: { kind: 'artifact', artifactId: 'travel-widget' },
                bindings: {}, displayName: 'Reiseplan' },
            size: 'small',
        });
        expect(describeApprovalRequestFields({ actionId, actionArgs, status: 'open' })
            .rows.find(row => row.path === 'size')).toMatchObject({
            kind: 'value',
            value: t('widgetAdd.sizes.small'),
        });
    } finally {
        setPreferredLanguageFromSettings(language);
    }
});

it('names each backup credential and its saved secret, not the way they are stored', () => {
    const binding = (role: string, ref: string) => ({ purpose: 'backupDestination', configKey: 'destination', role,
        source: { kind: 'secret', ref, resourceRevision: 1 } });
    const rows = describeApprovalActionFields({ actionId: 'deployments.backups.configure', actionArgs: {
        serverId: 'home', environmentId: 'environment', expectedRevision: 1, intent: 'initializeAndSave',
        backupBindings: [binding('repositoryPassword', 'happier:shared-secret:v1:one'), binding('sshPrivateKey', 'happier:shared-secret:v1:two')],
    } }).rows.filter(row => row.path.startsWith('backupBindings'));
    expect(rows.map(row => [row.title, row.kind === 'value' ? row.reference : null])).toEqual([
        [t('projects.deployments.settingsSections.credentialRepositoryPassword'), { kind: 'savedSecret', id: 'happier:shared-secret:v1:one' }],
        [t('projects.deployments.settingsSections.credentialSshPrivateKey'), { kind: 'savedSecret', id: 'happier:shared-secret:v1:two' }],
    ]);
});

it('names the App a contributed Action runs in, and reads as Not run when nothing started', () => {
    const request = { kind: 'plugin_target_action' as const, input: {}, secretInputPaths: [] };
    const app = (deviceLabel: string | null) => describeApprovalRequestFields({ ...request, answeringApp: { id: 'socket-1', deviceLabel } }).rows
        .find(row => row.path === 'answeringApp');
    expect(app('Studio Mac')).toEqual({ kind: 'value', path: 'answeringApp', title: t('settingsKeyboard.groupApp'), value: 'Studio Mac' });
    expect(app(null)).toMatchObject({ value: t('common.unknown') });
    expect(describeApprovalRequestFields(request).rows.some(row => row.path === 'answeringApp')).toBe(false);
    const failed = { executedAtMs: 1, ok: false, errorCode: 'client_not_available', error: 'client_not_available' };
    expect(resolveTargetApprovalDisplayStatus({ status: 'failed', execution: { ...failed, effectAttempted: false } })).toBe('not_run');
    expect(resolveTargetApprovalDisplayStatus({ status: 'failed', execution: failed })).toBe('failed');
});

it('names the app\'s own audience, and what the default is only where the request can tell', () => {
    const read = (actionArgs: Record<string, unknown>, path: string) => {
        const row = describeApprovalActionFields({ actionId: 'actions.policy.set', actionArgs }).rows.find(entry => entry.path === path);
        return row?.kind === 'value' ? row.value : null;
    };
    const useDefault = t('settingsActions.modes.useDefault');
    expect(read({ actionId: 'review.start', audience: 'ui', mode: 'allowed' }, 'audience')).toBe('In the app');
    // A read is allowed; changing an Action rule asks when an Agent wants it, while a typed command is the person's own yes.
    expect(read({ actionId: 'actions.policy.get', audience: 'cli', mode: 'default' }, 'mode')).toBe(joinHappierFacts(useDefault, t('settingsActions.modes.allowed')));
    expect(read({ actionId: 'actions.policy.set', audience: 'cli', mode: 'default' }, 'mode')).toBe(joinHappierFacts(useDefault, t('settingsActions.modes.allowed')));
    expect(read({ actionId: 'actions.policy.set', audience: 'mcp', mode: 'default' }, 'mode')).toBe(joinHappierFacts(useDefault, t('settingsActions.modes.askFirst')));
    // A Session rule inherits the Account's answer, and a plugin's Action or an unnamed audience has none here.
    expect(read({ actionId: 'actions.policy.get', audience: 'cli', mode: 'default', session: { sessionId: 's1' } }, 'mode')).toBe(useDefault);
    expect(read({ actionId: 'acme.tools/deploy', audience: 'cli', mode: 'default' }, 'mode')).toBe(useDefault);
    expect(read({ actionId: 'review.start', audience: 'rpc', mode: 'default' }, 'mode')).toBe(useDefault);
});

it('names the plugin Event and its check in approval details and the generated Inbox title', () => {
    const actionId = WORKFLOW_TRIGGER_ADD_ACTION_ID;
    const actionArgs = { observationOnly: { kind: 'observationOnly' },
        trigger: { kind: 'pluginEvent', enabled: true, eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
            sourceInstanceId: 'check-source', sourceContractVersion: 1, displayLabel: 'Saved health checks', filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'eedc2422-b42b-478d-97b1-af9b530d5f08', pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, materializationId: 'check-install',
            } },
            sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: 'qa-environment' },
                checks: [{ checkId: 'http', kind: { pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, localId: 'http' },
                    binding: { kind: 'healthCheck' }, config: { endpoint: 'http://127.0.0.1:8080/health', expectStatus: 200 },
                    periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }], investigation: { mode: 'inbox' } } },
    };
    const summary = describeApprovalRequestFields({ actionId, actionArgs }, 'QA environment').rows;
    expect(summary.find(row => row.path === 'trigger.summary')).toMatchObject({
        value: expect.stringMatching(/health check changes status.*QA environment/i),
    });
    expect(summary.find(row => row.path === 'observationOnly')).toBeUndefined();
    const title = resolveApprovalRequestTitle({ actionId, actionArgs, storedTitle: getActionSpec(actionId).title,
        triggerEnvironmentName: 'QA environment' }).title;
    expect(title).toContain('Add workflow trigger');
    const when = summary.find(row => row.path === 'trigger.summary');
    if (when?.kind !== 'value') throw new Error('Expected the When row');
    expect(title).toContain(when.value);
});

it.each([WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID] as const)('reads %s as its trigger summary', actionId => {
    const trigger = { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1795166538066 } } as const;
    const actionArgs = actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
        ? { workflow: 'builtin:review-and-converge', project: { machineId: 'raw-machine-id', directory: '/workspace' },
            trigger: { ...trigger, enabled: true } }
        : { automationId: 'raw-automation-id', triggerId: 'raw-trigger-id', expectedRevision: 1, patch: { trigger } };
    const request = { v: 1 as const, status: 'open' as const, createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' as const, agentId: 'codex' }, summary: 'Review trigger change', actionId, actionArgs };
    const admission = resolveApprovalRequestApproveAdmission(request);
    expect(admission).toMatchObject({ status: 'unavailable', reason: 'legacy_request' });
    for (const presentation of [describeApprovalActionFields(request), describeApprovalRequestFields(request), admission.presentation]) {
        const rows = presentation.rows.filter(row => row.kind === 'value' && !row.technical);
        expect(rows).toContainEqual(expect.objectContaining({ value: formatTriggerSummary(trigger) }));
        // The place it runs is a reference that the card reads by name; its id is never the drawn text.
        const runsOn = rows.find(row => row.path === 'project.runsOn');
        expect(runsOn).toEqual(actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID ? expect.objectContaining({
            title: t('workflows.triggers.editor.runsOn'), valueFormat: 'unavailable', reference: expect.objectContaining({ kind: 'machine', id: 'raw-machine-id' }) }) : undefined);
        expect(JSON.stringify(rows.filter(row => row !== runsOn))).not.toMatch(/raw-machine-id|raw-automation-id|raw-trigger-id|"label":"Kind"|"label":"Enabled"/);
    }
});

it('shows every step and command of a Workflow written in the request', () => {
    const { rows } = describeApprovalRequestFields({ actionId: 'workflow.run.start', actionArgs: { source: { kind: 'inline', definition: { version: 1, defaults: { profileId: 'private-preset-id' }, blocks: [
        { kind: 'step', id: 'look', name: 'Look', document: { text: 'Look at the files', references: [], attachments: [] } },
        { kind: 'loop', id: 'again', body: [
            { kind: 'step', id: 'build', name: 'Build', action: { id: 'machines.command.run', input: { command: 'make clean build' } } }] },
    ] } } } });
    const definition = rows.find(row => row.path === 'source.definition');
    expect(definition).toMatchObject({ lead: true });
    const shown = definition?.kind === 'value' ? definition.entries?.filter(entry => !entry.technical).map(entry => entry.value) : [];
    expect(shown).not.toContain('private-preset-id');
    expect(shown).not.toContain('look');
    expect(shown).not.toContain('again');
    expect(shown).not.toContain('build');
    expect(rows.find(row => row.path === 'source.kind')).toMatchObject({ technical: true });
    expect(shown).toEqual(expect.arrayContaining(['Look at the files', 'make clean build']));
});

it('names the Automation in a trigger Update without disclosing its id in the main rows', () => {
    const actionArgs = { automationId: 'raw-automation-id', triggerId: 'trigger', expectedRevision: 1,
        patch: { trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1795166538066 } } } };
    const { rows } = describeApprovalRequestFields({ actionId: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, actionArgs },
        undefined, 'Nightly workflow');
    const mainRows = rows.filter(row => row.kind === 'value' && !row.technical);
    expect(mainRows).toContainEqual(expect.objectContaining({ value: 'Nightly workflow' }));
    expect(JSON.stringify(mainRows)).not.toContain('raw-automation-id');
});

it.each(['open', 'rejected', 'executed'] as const)('does not repeat an installation title on a %s card', status => {
    const spec = getActionSpec('machines.managed.bootstrap.respond');
    const actionArgs = spec.approvalPresentation?.projectInput?.(spec.inputSchema.parse({
        serverId: 'profile', homeId: 'home', managedId: 'managed', operationId: 'operation', taskId: 'task',
        purpose: 'approve', approved: true, prompt: { kind: 'ssh.trustHost', message: 'Trust this machine?',
            host: 'guest.example', keyType: 'ssh-ed25519', fingerprint: 'SHA256:guest', existingFingerprint: null },
    }));
    expect(readApprovalPreviewSummary({ summary: 'Answer the installation question for this machine.' },
        { actionId: spec.id, actionArgs, status })).toBeNull();
});

it('reads a ceiling request as binary memory, available room and the consequence, keeping raw bytes technical', () => {
    const input = { actionId: 'machines.guard.sessionCeiling.set' as const,
        actionArgs: { machineId: 'machine', sessionId: 'session', bytes: 1073741824 },
        context: { formatDataBytes: formatHappierDataBytes,
            machineMemory: { machineId: 'machine', availableBytes: 2 ** 31, totalBytes: 2 ** 33 } } };
    const presentation = describeApprovalActionFields(input);
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'ceiling', value: '1\u00A0GiB' }));
    expect(describeApprovalRequestFields(input).rows).toContainEqual(expect.objectContaining({ path: 'ceiling', value: '1\u00A0GiB' }));
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'room', value: '2\u00A0GiB free of 8\u00A0GiB' }));
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'ifReached', value: expect.stringMatching(/stop.*resume/i) }));
    expect(presentation.rows.find(row => row.path === 'bytes')).toMatchObject({ technical: true });
    const withoutRoom = describeApprovalActionFields({ ...input, context: { formatDataBytes: formatHappierDataBytes } });
    expect(withoutRoom.rows.find(row => row.path === 'room')).toMatchObject({ value: 'Not reported' });
    const unlimited = describeApprovalActionFields({ ...input, actionArgs: { ...input.actionArgs, bytes: null } });
    expect(unlimited.rows.find(row => row.path === 'ceiling')).toMatchObject({ value: 'No ceiling' });
    expect(unlimited.rows.find(row => row.path === 'ifReached')).toMatchObject({ value: expect.stringMatching(/no.*ceiling/i) });
});

describe('acknowledged Action result facts', () => {
    it('offers the exact captured inverse only for a committed section assignment', () => {
        expect(readAcknowledgedActionResult({ actionId: 'session.folder.set', result: { results: [{ ok: true,
            sessionId: 'session-a', folderId: 'launch', previousFolderId: 'planning',
        }] } })).toEqual({
            kind: 'session_section_changed', sessionId: 'session-a', folderId: 'launch', previousFolderId: 'planning',
            inverse: { actionId: 'session.folder.set', input: { sessionIds: ['session-a'], folderId: 'planning' } },
        });
        expect(readAcknowledgedActionResult({ actionId: 'session.folder.set', result: { results: [{ ok: true,
            sessionId: 'session-a', folderId: null, previousFolderId: 'planning',
        }] } })).toMatchObject({ inverse: { input: { folderId: 'planning' } } });
    });

    it('offers no inverse for unknown, failed, malformed or tool-supplied instructions', () => {
        for (const result of [
            { ok: false, errorCode: 'outcome_unknown' },
            { entityKind: 'workflow', entityId: 'workflow-a', folderId: 'launch', previousFolderId: null },
            { status: 'unknown', sessionId: 'session-a', folderId: 'launch', previousFolderId: null },
            { sessionId: 'session-a', folderId: 'launch' },
            { sessionId: 'session-a', folderId: 'launch', previousFolderId: null, inverse: { command: 'arbitrary' } },
        ]) expect(readAcknowledgedActionResult({ actionId: 'session.folder.set', result })).toBeNull();
        expect(readAcknowledgedActionResult({ actionId: 'other.tool', result: {
            sessionId: 'session-a', folderId: 'launch', previousFolderId: null,
        } })).toBeNull();
    });

    it('does not undo an intervening membership change, including a return to the Project', () => {
        const fact = readAcknowledgedActionResult({ actionId: 'session.folder.set', result: { results: [{ ok: true,
            sessionId: 'session-a', folderId: 'launch', previousFolderId: null,
        }] } })!;
        expect(resolveAcknowledgedActionInverse(fact, 'launch')).toEqual({
            actionId: 'session.folder.set', input: { sessionIds: ['session-a'], folderId: null },
        });
        expect(resolveAcknowledgedActionInverse(fact, 'another-section')).toBeNull();
        expect(resolveAcknowledgedActionInverse(fact, null)).toBeNull();
    });
});

it.each(['open', 'rejected', 'executed'] as const)('reads the declared request effect on a %s card', status => {
    const anchor = 'delegation.workDepthLimit';
    const declaration = readBuiltInSettingDeclarationV1(anchor)!;
    const generic = { summary: 'Discover declared settings, read or change bound preferences' };
    expect(readApprovalPreviewSummary(generic, { actionId: 'settings.set', actionArgs: { anchor, value: 3 }, status }))
        .toBe(`Change “${declaration.title}” to 3.`);
    expect(readApprovalPreviewSummary({ summary: 'Requested effect' }, { actionId: 'session.title.set', actionArgs: {} }))
        .toBe('Requested effect');
    expect(readApprovalPreviewSummary(undefined, { actionId: 'settings.set', actionArgs: { anchor, value: 3 }, status }))
        .toBeNull();
});

it.each(['open', 'rejected', 'executed'] as const)('keeps captured widget names on a %s removal card', status => {
    const actionArgs = { ref: { surface: { serverId: 'home', accountId: 'account', owner: {
        kind: 'pluginArea', pluginId: 'examples.widget-areas', pageId: 'overview', area: 'pinned',
    } }, instanceId: 'removed-copy' } };
    expect(readApprovalPreviewSummary({ summary: 'Remove the widget from Plugin page · Pinned area.',
        widgetPresentation: { widgetName: 'Directory count', pageName: 'Widget areas', areaName: 'Pinned' } },
        { actionId: 'widgets.item.remove', actionArgs, status })).toBe('Remove “Directory count” from Widget areas · Pinned.');
});

describe('projectApprovalStructuredAnswers', () => {
    it('preserves the exact released scalar question and answer content', () => {
        expect(projectApprovalStructuredAnswers([
            { question: '  Use the compatibility path?  ', answer: '  Yes, once  ' },
        ])).toEqual({
            kind: 'valid',
            answers: [{ question: '  Use the compatibility path?  ', values: ['  Yes, once  '] }],
        });
    });

    it('reports a malformed entry instead of silently dropping it beside valid content', () => {
        expect(projectApprovalStructuredAnswers([
            { question: 'Shown question', values: ['Yes'] },
            { question: 'Malformed', values: [{ secret: 'must-not-render' }] },
        ])).toEqual({ kind: 'unrepresentable', reason: 'malformed_entry' });
    });

    it('reports an entry that carries no answer at all', () => {
        expect(projectApprovalStructuredAnswers([{ question: 'Empty', values: [] }]))
            .toEqual({ kind: 'unrepresentable', reason: 'malformed_entry' });
    });

    it('reports a duplicated question rather than an indistinguishable empty projection', () => {
        expect(projectApprovalStructuredAnswers([
            { question: 'Same question', values: ['A'] },
            { question: 'Same question', values: ['B'] },
        ])).toEqual({ kind: 'unrepresentable', reason: 'duplicate_question' });
    });

    it('reports an aggregate payload above the canonical protocol bound', () => {
        expect(projectApprovalStructuredAnswers(Array.from({ length: 16 }, (_, index) => ({
            question: `Question ${index}`,
            values: [`oversized-answer-${index}-${'x'.repeat(16_360)}`],
        })))).toEqual({ kind: 'unrepresentable', reason: 'exceeds_protocol_bounds' });
    });

    it('treats an absent answers field as carrying nothing rather than as malformed', () => {
        expect(projectApprovalStructuredAnswers([undefined]))
            .toEqual({ kind: 'valid', answers: [] });
    });
});

describe('describeApprovalActionFields', () => {
    it('presents a valid structured payload without withholding the decision', () => {
        const presentation = describeApprovalActionFields({
            actionId: 'session.user_action.answer',
            actionArgs: {
                sessionId: 'session-1',
                requestId: 'ask-1',
                answers: [{ question: 'Continue?', values: ['Yes'] }],
            },
        });

        expect(presentation.unrepresentable).toBeNull();
        expect(presentation.rows).toContainEqual(expect.objectContaining({
            kind: 'structuredAnswers',
            path: 'answers',
            answers: [{ question: 'Continue?', values: ['Yes'] }],
        }));
    });

    it('withholds the whole structured field and every value once one entry is unrepresentable', () => {
        const presentation = describeApprovalActionFields({
            actionId: 'session.user_action.answer',
            actionArgs: {
                sessionId: 'session-1',
                requestId: 'ask-1',
                answers: [
                    { question: 'Shown question', values: ['Yes'] },
                    { question: 'Malformed', values: [{ secret: 'must-not-render' }] },
                ],
            },
        });

        expect(presentation.unrepresentable).toEqual({ path: 'answers', reason: 'malformed_entry' });
        expect(presentation.rows).toContainEqual(expect.objectContaining({
            kind: 'unrepresentable',
            path: 'answers',
            reason: 'malformed_entry',
        }));
        // Nothing from the payload survives into the presentation: an approval must
        // never stringify an arbitrary JSON leaf, and partial content would imply the
        // reader saw everything they are consenting to.
        const serialized = JSON.stringify(presentation);
        expect(serialized).not.toContain('must-not-render');
        expect(serialized).not.toContain('Shown question');
    });

    it('withholds an over-bound structured field instead of dropping the row silently', () => {
        const presentation = describeApprovalActionFields({
            actionId: 'session.user_action.answer',
            actionArgs: {
                sessionId: 'session-1',
                requestId: 'ask-oversized',
                answers: Array.from({ length: 16 }, (_, index) => ({
                    question: `Question ${index}`,
                    values: [`oversized-answer-${index}-${'x'.repeat(16_360)}`],
                })),
            },
        });

        expect(presentation.unrepresentable).toEqual({ path: 'answers', reason: 'exceeds_protocol_bounds' });
        expect(JSON.stringify(presentation)).not.toContain('oversized-answer-0');
    });

    it('leaves ordinary scalar fields fully visible and approvable', () => {
        const presentation = describeApprovalActionFields({
            actionId: 'session.title.set',
            actionArgs: { sessionId: 'session-1', title: 'New title from MCP' },
        });

        expect(presentation.unrepresentable).toBeNull();
        expect(presentation.rows).toContainEqual(expect.objectContaining({
            kind: 'value',
            value: 'New title from MCP',
        }));
    });

    it('admits a required field whose schema declares null, and still withholds one that is absent or not nullable', () => {
        const item = {
            v: 1,
            title: 'Release checklist',
            frame: 'card',
            height: { mode: 'auto', fallback: 'regular' },
            source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: '# Release checklist' } } },
        };
        const creation = {
            actionId: 'session.board.item.upsert',
            actionArgs: {
                sessionId: 'session-1',
                itemId: 'release-checklist',
                expectedItemRevision: null,
                item,
                placement: { tabId: 'overview', width: 'wide' },
            },
        } as const;
        const createPresentation = describeApprovalActionFields(creation);
        expect(createPresentation.unrepresentable).toBeNull();
        expect(createPresentation.rows).toContainEqual(
            expect.objectContaining({ kind: 'value', path: 'itemId', value: 'release-checklist' }),
        );

        // The same field, absent: the observation-safe context really is missing.
        const { expectedItemRevision: _omitted, ...withoutRevision } = creation.actionArgs;
        expect(describeApprovalActionFields({ actionId: 'session.board.item.upsert', actionArgs: withoutRevision }).unrepresentable)
            .toEqual({ path: 'expectedItemRevision', reason: 'missing_required_context' });

        // A layout edit against a Board that has no layout yet also declares null.
        expect(describeApprovalActionFields({
            actionId: 'session.board.layout.update',
            actionArgs: { sessionId: 'session-1', expectedLayoutRevision: null, operation: { op: 'tab.create', tabId: 'overview', title: 'Overview' } },
        }).unrepresentable).toBeNull();

        // Removal's revisions are not nullable, so a null there is not admitted context.
        expect(describeApprovalActionFields({
            actionId: 'session.board.item.remove',
            actionArgs: { sessionId: 'session-1', itemId: 'release-checklist', expectedItemRevision: null, expectedLayoutRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
        }).unrepresentable).toEqual({ path: 'expectedItemRevision', reason: 'missing_required_context' });
    });

    it('keeps managed-resource responsibility visible in an Account deletion review', () => {
        const presentation = describeApprovalActionFields({
            actionId: 'home.accounts.delete',
            actionArgs: { accountId: 'account', managedResourceDispositions: [{
                managedId: 'retained', expectedIntentRevision: 2,
                expectedAllocation: 'may-exist', responsibility: 'manual',
            }] },
        });
        expect(presentation.unrepresentable).toBeNull();
        expect(presentation.rows).toContainEqual(expect.objectContaining({
            kind: 'value', path: 'managedResourceDispositions',
            value: expect.stringContaining('retained'),
        }));
        expect(presentation.rows.find(row => row.path === 'managedResourceDispositions'))
            .toMatchObject({ value: expect.stringContaining('manual') });
    });

    it('shows the exact Team and member targets for deferred governance approvals', () => {
        expect(describeApprovalActionFields({
            actionId: 'teams.members.remove',
            actionArgs: { v: 1, teamId: 'team-acme', membershipId: 'membership-alice' },
        })).toEqual({
            rows: [
                { kind: 'value', path: 'teamId', title: 'Team ID', value: 'team-acme', reference: { kind: 'team', id: 'team-acme' } },
                { kind: 'value', path: 'membershipId', title: 'Membership ID', value: 'membership-alice',
                    reference: { kind: 'teamMembership', id: 'membership-alice', teamId: 'team-acme' } },
            ],
            unrepresentable: null,
        });

        expect(describeApprovalActionFields({
            actionId: 'teams.archive',
            actionArgs: { v: 1, teamId: 'team-acme' },
        })).toEqual({
            rows: [
                { kind: 'value', path: 'teamId', title: 'Team ID', value: 'team-acme', reference: { kind: 'team', id: 'team-acme' } },
            ],
            unrepresentable: null,
        });
    });

    it('presents canonical invitation context without exposing the bearer or continuation reference', () => {
        const bearer = 'a'.repeat(43);
        const bearerPresentation = describeApprovalActionFields({
            actionId: 'teams.invitations.accept',
            actionArgs: { v: 1, token: bearer },
            preview: {
                actionId: 'teams.invitations.accept',
                actionArgs: {
                    homeServerId: 'srv-home-acme',
                    continuation: { teamId: 'team-acme' },
                    homeName: 'Acme Home',
                    teamName: 'Acme Platform',
                    role: 'member',
                    historyAccess: 'from_membership',
                    state: 'active',
                    expiresAt: 1234,
                    recipientEmailMask: 'a•••@example.com',
                },
            },
        });
        expect(bearerPresentation).toEqual({
            rows: [
                { kind: 'value', path: 'homeName', title: 'Home name', value: 'Acme Home' },
                { kind: 'unrepresentable', path: 'continuation.teamId', title: 'Team ID', reason: 'missing_required_context' },
                { kind: 'value', path: 'continuation.teamId', title: 'Team ID', value: 'team-acme', reference: { kind: 'team', id: 'team-acme' }, technical: true },
                { kind: 'value', path: 'teamName', title: 'Team name', value: 'Acme Platform' },
                { kind: 'value', path: 'role', title: 'Team role', value: 'member' },
                { kind: 'value', path: 'historyAccess', title: 'History access', value: 'from_membership' },
                { kind: 'value', path: 'state', title: 'Invitation state', value: 'active' },
                { kind: 'value', path: 'expiresAt', title: 'Expires at', value: '1234' },
                { kind: 'value', path: 'recipientEmailMask', title: 'Recipient', value: 'a•••@example.com' },
                { kind: 'value', path: 'homeServerId', title: 'Home ID', value: 'srv-home-acme', technical: true },
            ],
            unrepresentable: { path: 'continuation.teamId', reason: 'missing_required_context' },
        });
        expect(JSON.stringify(bearerPresentation)).not.toContain(bearer);

        const continuationPresentation = describeApprovalActionFields({
            actionId: 'teams.invitations.accept',
            actionArgs: {
                v: 1,
                continuation: {
                    v: 1,
                    kind: 'post_auth_invitation',
                    reference: 'opaque-continuation-reference',
                    teamId: 'team-acme',
                },
            },
            preview: {
                actionId: 'teams.invitations.accept',
                actionArgs: { continuation: { teamId: 'team-acme' } },
            },
        });
        expect(continuationPresentation).toEqual({
            rows: [
                { kind: 'value', path: 'continuation.teamId', title: 'Team ID', value: 'team-acme', reference: { kind: 'team', id: 'team-acme' }, technical: true },
            ],
            unrepresentable: null,
        });
        expect(JSON.stringify(continuationPresentation)).not.toContain('opaque-continuation-reference');
    });

    it('shows safe invitation intent without exposing request or result bearers', () => {
        const createPresentation = describeApprovalActionFields({
            actionId: 'teams.invitations.create',
            actionArgs: {
                v: 1,
                teamId: 'team-acme',
                recipientEmail: 'alice@example.com',
                role: 'member',
                historyAccess: 'from_membership',
                requestKey: 'private-retry-key',
            },
        });
        expect(createPresentation).toEqual({
            rows: [
                { kind: 'value', path: 'teamId', title: 'Team ID', value: 'team-acme', reference: { kind: 'team', id: 'team-acme' } },
                { kind: 'value', path: 'recipientEmail', title: 'Recipient email', value: 'alice@example.com' },
                { kind: 'value', path: 'role', title: 'Team role', value: 'member' },
                { kind: 'value', path: 'historyAccess', title: 'History access', value: 'from_membership' },
            ],
            unrepresentable: null,
        });
        expect(JSON.stringify(createPresentation)).not.toContain('private-retry-key');

        const reissuePresentation = describeApprovalActionFields({
            actionId: 'teams.invitations.reissue',
            actionArgs: {
                v: 1,
                teamId: 'team-acme',
                invitationId: 'invitation-alice',
                recipientEmail: 'replacement@example.com',
                requestKey: 'another-private-retry-key',
            },
        });
        expect(reissuePresentation.rows).toEqual([
            { kind: 'value', path: 'teamId', title: 'Team ID', value: 'team-acme', reference: { kind: 'team', id: 'team-acme' } },
            { kind: 'value', path: 'invitationId', title: 'Invitation ID', value: 'invitation-alice',
                reference: { kind: 'teamInvitation', id: 'invitation-alice', teamId: 'team-acme' } },
            { kind: 'value', path: 'recipientEmail', title: 'Recipient email', value: 'replacement@example.com' },
        ]);
        expect(JSON.stringify(reissuePresentation)).not.toContain('another-private-retry-key');
        expect(JSON.stringify(reissuePresentation)).not.toContain('joinUrl');
    });
});
