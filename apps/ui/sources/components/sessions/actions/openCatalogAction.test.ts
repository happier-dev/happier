import { beforeEach, expect, it, vi } from 'vitest';
import { getActionSpec, listUiActionSpecsForPlacement } from '@happier-dev/protocol/actions/actionSpecs';
import { executeCatalogActionTargets, openCatalogAction } from './openCatalogAction';
import { Modal } from '@/modal';
import { getPreferredLanguage, getTranslationValue, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { resolveActionTitle } from '@/text/actionTitles';
import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveActionInputValidationError } from '@/sync/domains/actions/resolveActionInputValidationError';
import { describeApprovalRequestFields } from '@/components/approvals/approvalFieldValues';
import { createActionInputForm } from '@/components/plugins/actions/actionInputForm';

// Resolve the real presentation graph during collection, outside the interaction's timeout.
await Promise.all([
    import('@/sync/ops/actions/resolveActionExecutionFailureMessage'),
    import('@/components/plugins/actions/actionInputForm'),
    import('@/components/plugins/actions/presentActionInputForm'),
    import('@/sync/domains/scope/activeServerAccountScope'),
]);

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

beforeEach(() => vi.clearAllMocks());

it('isolates preparation failures per selected row, keeps typed causes and continues without an input form', async () => {
    const seen: string[] = [];
    await executeCatalogActionTargets([
        { label: 'Unreadable file', execute: async () => { seen.push('first'); throw new Error('artifact_content_unavailable'); } },
        { label: 'Refused file', execute: async () => { seen.push('second'); return {
            ok: false, errorCode: 'unsupported_action', error: 'unsupported_action', requestId: 'row-request',
        }; } },
        { label: 'Healthy file', execute: async () => { seen.push('third'); return { ok: true, result: {} }; } },
    ]);
    expect(seen).toEqual(['first', 'second', 'third']);
    // One message names every row that failed; the person closes it once.
    expect(Modal.alert).toHaveBeenCalledTimes(1);
    const message = vi.mocked(Modal.alert).mock.calls[0]?.[1];
    expect(message).toContain('Unreadable file');
    expect(message).toContain('Refused file');
    expect(message).not.toContain('Healthy file');
    const details = vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.quiet === true);
    details?.onPress?.();
    expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain('unsupported_action');
    expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain('row-request');
    expect(Modal.show).not.toHaveBeenCalled();
});

it('says a shared reason once above the rows it stopped, and keeps one failure under its own name', async () => {
    const refused = async () => ({ ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action' });
    await executeCatalogActionTargets(['One', 'Two', 'Three'].map(label => ({ label, execute: refused })));
    expect(Modal.alert).toHaveBeenCalledTimes(1);
    const message = String(vi.mocked(Modal.alert).mock.calls[0]?.[1]);
    expect(message.split('\n')).toEqual([expect.any(String), 'One', 'Two', 'Three']);
    vi.mocked(Modal.alert).mockClear();
    await executeCatalogActionTargets([{ label: 'Alone', execute: refused }]);
    expect(vi.mocked(Modal.alert).mock.calls[0]?.slice(0, 2)).toEqual(['Alone', message.split('\n')[0]]);
});

it('seeds domain input once, rebinds selected identities and leaves canceled targets quiet', async () => {
    const seen: unknown[] = [];
    await openCatalogAction({ spec: getActionSpec('artifact.folder.set'), context: { defaultArtifactId: 'first' },
        initialInput: { folderId: 'destination', expectedRevision: 4 }, execute: async () => ({ ok: true, result: {} }),
        targets: [
            { context: { defaultArtifactId: 'first' }, label: 'First', execute: async input => { seen.push(input); return null; } },
            { context: { defaultArtifactId: 'second' }, label: 'Second', execute: async input => { seen.push(input); return { ok: true, result: {} }; } },
        ] });
    expect(seen).toEqual([{ artifactId: 'first', folderId: 'destination', expectedRevision: 4 },
        { artifactId: 'second', folderId: 'destination', expectedRevision: 4 }]);
    expect(Modal.alert).not.toHaveBeenCalled();
});

it('asks before dispatching complete contextual input and respects the edited target over selected rows', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
    const selectedExecute = vi.fn(async () => ({ ok: true as const, result: {} }));
    await openCatalogAction({ spec: getActionSpec('session.open'), context: { defaultSessionId: 'session-a' },
        targetMode: 'ask', execute,
        targets: [{ context: { defaultSessionId: 'session-a' }, label: 'Session A', execute: selectedExecute }] });
    expect(execute).not.toHaveBeenCalled();
    const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
    const form = (shown as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } }).props.form;
    expect(form.getInput()).toMatchObject({ sessionId: 'session-a' });
    expect(form.getFields().some(field => field.path === 'sessionId')).toBe(true);
    form.replaceInput({ ...form.getInput(), sessionId: 'session-b' });
    await form.submit();
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-b' }));
    expect(selectedExecute).not.toHaveBeenCalled();
});

it('presents a direct Action refusal with its original code through the shared failure disclosure', async () => {
    const failure = { ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action', requestId: 'request-1' };
    await expect(openCatalogAction({ spec: getActionSpec('session.pending.next'), context: {},
        execute: async () => failure })).resolves.toBeUndefined();
    const alert = vi.mocked(Modal.alert).mock.calls.at(-1);
    expect(alert).toBeDefined();
    const details = alert?.[2]?.find(button => button.quiet === true);
    expect(details).toBeDefined();
    details?.onPress?.();
    expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain(failure.errorCode);
    expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain(failure.requestId);
});

it('tells a person where the request stands while the new member waits for a seat', async () => {
    await openCatalogAction({ spec: getActionSpec('teams.members.add'), context: {},
        initialInput: { v: 1, teamId: 'team', accountId: 'account', role: 'member', historyAccess: 'from_membership' },
        execute: async () => ({ ok: true, result: { outcome: 'seat_pending', requestId: 'seat-1' } }) });
    expect(Modal.alert).toHaveBeenCalledWith(t('teams.billing.requestedTitle'), t('teams.billing.waitsOnSeats'));
});

it.each(['direct', 'form'] as const)('discloses a Before-check approval receipt on the %s path', async path => {
    const actionId = path === 'direct' ? 'session.pending.next' : 'session.open';
    const result = { ok: true as const, result: { kind: 'approval_request_created' as const,
        actionId, artifactId: 'before-check-approval' } };
    await openCatalogAction({ spec: getActionSpec(actionId), context: {}, execute: async () => result });
    if (path === 'form') {
        const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        const form = (shown as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } }).props.form;
        form.replaceInput({ ...form.getInput(), sessionId: 'session-a' });
        await form.submit();
    }
    expect(Modal.alert).toHaveBeenCalledWith(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description'));
});

it('asks for the Machine a Machine-placed form cannot route without, and refuses by field, never in schema text', async () => {
    await openCatalogAction({ spec: getActionSpec('review.import'), context: {}, targetMode: 'ask',
        execute: async () => ({ ok: true, result: {} }) });
    const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as unknown as { props: {
        form: import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        validateInput: (input: Record<string, unknown>) => Readonly<{ message?: string; path?: string }> | undefined;
    } };
    // A form has no session or CLI routing to supply the Machine, so the shown field is required.
    expect(shown.props.form.getFields().find(field => field.path === 'machine')?.required).toBe(true);
    const refusal = shown.props.validateInput({});
    expect(refusal?.path).toBe('engineId');
    expect(refusal).not.toHaveProperty('message');
    expect(shown.props.validateInput({ engineId: 'codex', document: '{}' })).toBeUndefined();
});

it('introduces a palette form in words for a person and leaves the text agents read alone', async () => {
    const spec = getActionSpec('ui.voice_global.say.start');
    await openCatalogAction({ spec, context: {}, execute: async () => ({ ok: true, result: {} }) });
    const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
    const form = (shown as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } }).props.form;
    expect(form.presentation.inputHints.description).toBe(t('actionPresentation.descriptions.ui_voice_global_say_start'));
    expect(shown?.chrome).toMatchObject({ subtitle: t('actionPresentation.descriptions.ui_voice_global_say_start') });
    expect(form.presentation.inputHints.description).not.toBe(spec.description);
});

it('has a line for every Action the command palette can open, in every language', async () => {
    await Promise.all(SUPPORTED_LANGUAGE_CODES.map(language => preloadTranslations(language)));
    const missing = listUiActionSpecsForPlacement('command_palette').flatMap(spec => SUPPORTED_LANGUAGE_CODES
        .filter(language => typeof getTranslationValue(`actionPresentation.descriptions.${spec.id.replaceAll('.', '_')}`, language) !== 'string')
        .map(language => `${language} ${spec.id}`));
    expect(missing).toEqual([]);
});

it('uses the same German field label when opening, validating and reviewing a host Action', async () => {
    const before = getPreferredLanguage();
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    try {
        const spec = getActionSpec(REVIEW_IMPORT_ACTION_ID_V1);
        const source = spec.inputHints!.fields.find(field => field.path === 'engineId')!;
        await openCatalogAction({ spec, context: {}, targetMode: 'ask', execute: async () => null });
        const shown = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        const form = (shown as unknown as { props: { form: import('@/components/plugins/actions/actionInputForm').ActionInputForm } }).props.form;
        const request = describeApprovalRequestFields({ actionId: spec.id, actionArgs: { engineId: 'codex' }, preview: null });
        expect.soft(form.getFields().find(field => field.path === source.path)?.title).toBe('Prüfer');
        expect.soft(resolveActionInputValidationError({ spec, fields: [source], input: {}, sessionId: null }))
            .toBe(t('session.actionsDraft.validation.requiredField', { field: 'Prüfer' }));
        expect.soft(request.rows.find(row => row.path === source.path)?.title).toBe('Prüfer');
        expect(source.title).toBe('Reviewer');
        const contributedForm = createActionInputForm({
            presentation: { title: 'Review', description: null, inputHints: { fields: [source] } },
            submit: async () => ({ ok: true }),
        });
        expect(contributedForm.getFields()[0]?.title).toBe('Reviewer');
        contributedForm.retire();
        form.retire();
    } finally { setPreferredLanguageFromSettings(before); }
});

it('names the form and its line in the language the person chose, for palette and selection Actions', async () => {
    const before = getPreferredLanguage();
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    try {
        for (const actionId of ['ui.voice_global.say.start', 'artifact.folder.set', 'workflow.run.cancel'] as const) {
            const spec = getActionSpec(actionId);
            await openCatalogAction({ spec, context: {}, targetMode: 'ask', execute: async () => ({ ok: true, result: {} }) });
            const key = actionId.replaceAll('.', '_');
            expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0].chrome).toMatchObject({
                title: getTranslationValue(`actionPresentation.titles.${key}`, 'de'),
                subtitle: getTranslationValue(`actionPresentation.descriptions.${key}`, 'de'),
            });
        }
    } finally { setPreferredLanguageFromSettings(before); }
});

it.each([
    ['widgets.area.layout.select', 'Switch dashboard'],
    ['projects.organization.update', 'Update project organization'],
    ['prompts.invocation.update', 'Edit a prompt shortcut'],
    ['prompts.invocation.delete', 'Delete a prompt shortcut'],
] as const)('names %s for what it does, not after the text of another screen', (actionId, title) => {
    expect(resolveActionTitle(actionId, getActionSpec(actionId))).toBe(title);
});

it('has a translated name for every Action the command palette can open', () => {
    const unnamed = listUiActionSpecsForPlacement('command_palette')
        .filter(spec => resolveActionTitle(spec.id, null) === t('workflows.page.blocks.menuAction')).map(spec => spec.id);
    expect(unnamed).toEqual([]);
});

it('shows the name alone when no line is written for people', async () => {
    const spec = getActionSpec('session.title.set');
    expect(spec.inputHints?.description ?? spec.description).toBeTruthy();
    await openCatalogAction({ spec, context: {}, targetMode: 'ask', execute: async () => ({ ok: true, result: {} }) });
    const chrome = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].chrome as { title?: string; subtitle?: string };
    expect(chrome.title).toBe(resolveActionTitle(spec.id, spec));
    expect(chrome.subtitle ?? null).toBeNull();
});
