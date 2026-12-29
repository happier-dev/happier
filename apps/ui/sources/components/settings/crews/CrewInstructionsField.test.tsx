import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import { BUILT_IN_ROLE_IDS_V1, BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { CodeEditorHandle, CodeEditorProps } from '@/components/ui/code/editor/codeEditorTypes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { buildRoleCatalog, parseRolesListOutput } from '@/sync/domains/roles/roleCatalog';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { Modal } from '@/modal';
import { getAppliedActiveServerId } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { CrewEditor } from './CrewEditor';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The browser's own text editor; everything between it and the save is real.
vi.mock('@/components/ui/code/editor/CodeEditor', () => ({
    CodeEditor: React.forwardRef<CodeEditorHandle, CodeEditorProps>(function SourceEditor(props, ref) {
        React.useImperativeHandle(ref, () => ({ flushPendingChange: async () => {}, getValue: () => props.value, focus: () => {}, revealLine: () => {},
            runCommand: () => {}, subscribeHistory: () => () => {}, setDecorations: () => {}, removeDecoration: () => {}, onDecorationPress: () => () => {} }) as never, [props.value]);
        return React.createElement('SourceEditor', props);
    }),
}));

beforeEach(() => { storage.setState(state => ({ settings: { ...state.settings, markdownDefaultEditMode: 'raw' } })); });
afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const ROLES = buildRoleCatalog({ overrides: {}, items: parseRolesListOutput({ items: BUILT_IN_ROLE_IDS_V1.map(roleId => ({
    roleId, role: BUILT_IN_ROLES_V1[roleId], shared: false, viewOnly: false, migratedFromV0_2: false,
})) })!.items });
const withInstructions = (instructions: string): CrewArtifactV1 => ({ name: 'Release', lead: { rowId: 'lead', as: 'session', label: 'Lead', job: '' },
    members: [{ rowId: 'writer', as: 'session', roleId: 'reviewer', label: 'Writer', job: '', instructions }] });

async function openWriter(access: 'owner' | 'view' = 'owner', scoped = false) {
    let bodyVersion = 1;
    const update = vi.fn(async (_id: string, _revision: unknown, _crew: CrewArtifactV1) => ({
        ok: true as const, value: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: ++bodyVersion } } }));
    const api = { create: vi.fn(), remove: vi.fn(), get: vi.fn(), update };
    const onOpenRole = vi.fn();
    const scope = scoped ? { serverId: getAppliedActiveServerId(), accountId: 'owner' } : undefined;
    const page = (crew: CrewArtifactV1, version: number) => <CrewEditor api={api} scope={scope} roleEntries={ROLES} rolesStatus="ready" depthLimit={4} onCreated={() => {}}
        onClose={() => {}} resolveOpenRole={roleId => () => onOpenRole(roleId)}
        initial={{ crew, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: version }, access } }} />;
    const view = await renderScreen(page(withInstructions('Keep it short.'), 1));
    await view.pressByTestIdAsync('crew.row.writer');
    const field = () => view.findAll(node => String(node.type) === 'SourceEditor')[0];
    return {
        view, onOpenRole, field,
        saves: () => update.mock.calls.map(([, , crew]) => crew.members[0]?.instructions),
        savedElsewhere: (text: string) => view.update(page(withInstructions(text), 9)),
        type: (text: string) => act(async () => { field()!.props.onChange(text); }),
        /** Focus goes from the text to `to`: a control of the editor itself, or anything else on the page. */
        leaveTo: (to: 'toolbar' | 'page') => act(async () => {
            const toolbar = {};
            const boundary = view.findAll(node => typeof node.type === 'string' && typeof node.props.onBlur === 'function'
                && node.findAll(child => String(child.type) === 'SourceEditor').length > 0)[0]!;
            boundary.props.onBlur({ currentTarget: { contains: (target: unknown) => target === toolbar }, relatedTarget: to === 'toolbar' ? toolbar : null });
        }),
    };
}

it('writes a row\u2019s instructions in the Markdown editor and saves them once, when focus leaves it', async () => {
    const row = await openWriter();
    expect(row.field()!.props).toMatchObject({ language: 'markdown', value: 'Keep it short.' });
    for (const text of ['Keep it short. #', 'Keep it short. ## T', 'Keep it short. ## Tone']) await row.type(text);
    await row.leaveTo('toolbar');
    expect(row.saves()).toEqual([]);
    await row.leaveTo('page');
    expect(row.saves()).toEqual(['Keep it short. ## Tone']);
    await row.leaveTo('page');
    expect(row.saves()).toHaveLength(1);
});

it('saves what was typed when the row closes with the caret still in it', async () => {
    const row = await openWriter();
    await row.type('Name every change.');
    await row.view.pressByTestIdAsync('crew.row.writer.close');
    expect(row.field()).toBeUndefined();
    expect(row.saves()).toEqual(['Name every change.']);
});

it('shows instructions saved elsewhere, and never over text that is being typed', async () => {
    const row = await openWriter();
    const opened = row.field()!.props.resetKey;
    await row.savedElsewhere('Write for customers.');
    expect(row.field()!.props.value).toBe('Write for customers.');
    // The editor keeps its own text, so another one has to start it anew.
    expect(row.field()!.props.resetKey).not.toBe(opened);

    const typing = await openWriter();
    await typing.type('Mine');
    await typing.savedElsewhere('Theirs');
    expect(typing.field()!.props.value).toBe('Mine');
    await typing.leaveTo('page');
    expect(typing.saves()).toEqual([]);
    expect(typing.view.getTextContent()).toContain(t('crews.conflict'));
});

it('names the Role its first instructions come from, and only that name opens the Role', async () => {
    const row = await openWriter();
    const reviewer = ROLES.find(entry => entry.roleId === 'reviewer')!;
    expect(row.view.getTextContent()).toContain(t('crews.instructionsFrom', { name: reviewer.role.name }));
    expect(row.view.getTextContent()).toContain(readRoleInlineInstructionsV1(reviewer.role.instructions));
    const link = row.view.findAll(node => node.props.testID === 'crew.row.writer.roleInstructions.role')[0]!;
    const words = link.findAll(() => true).flatMap(node => node.children.filter(child => typeof child === 'string'));
    expect([...new Set(words)]).toEqual([reviewer.role.name]);
    await row.view.pressByTestIdAsync('crew.row.writer.roleInstructions.role');
    expect(row.onOpenRole).toHaveBeenCalledExactlyOnceWith('reviewer');
});

it('lets someone who may only view read the instructions without an editor', async () => {
    const row = await openWriter('view');
    expect(row.view.getTextContent()).toContain('Keep it short.');
    expect(row.field()).toBeUndefined();
});

it('warns on browser unload for typed instructions until they are saved', async () => {
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    const row = await openWriter();
    const wouldWarn = () => {
        const event = new Event('beforeunload', { cancelable: true });
        Object.defineProperty(event, 'returnValue', { writable: true });
        return !browser.dispatchEvent(event);
    };
    expect(wouldWarn()).toBe(false);
    await act(async () => {
        row.field()!.props.onChange('Include the migration notes.');
        expect(wouldWarn()).toBe(true);
    });
    expect(row.saves()).toEqual([]);
    await row.leaveTo('page');
    expect(row.saves()).toEqual(['Include the migration notes.']);
    expect(wouldWarn()).toBe(false);
});

it('keeps typed instructions offline, guards Previous, and saves when the Home reconnects', async () => {
    const previousConnectivity = storage.getState();
    const connect = (status: 'online' | 'offline') => act(async () => {
        storage.getState().setEndpointConnectivity({
            status, reason: null, attempt: 0, nextRetryAt: null, lastConnectedAt: null,
            lastDisconnectedAt: null, lastErrorMessage: null,
        });
    });
    try {
        await connect('online');
        const row = await openWriter('owner', true);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const previous = vi.fn();
        const text = 'Keep these words through the interruption.';
        await row.type(text);
        await connect('offline');
        expect(row.field()?.props).toMatchObject({ value: text, readOnly: true });
        expect(row.saves()).toEqual([]);

        let departure: true | Promise<boolean> = true;
        await act(async () => { departure = runGuardedNavigation(previous, 'history'); });
        const buttons = alert.mock.calls[0]?.[2];
        expect(previous).not.toHaveBeenCalled();
        const keepEditing = buttons?.find(button => button.style === 'cancel');
        expect(keepEditing).toBeDefined();
        await act(async () => { keepEditing?.onPress?.(); });
        expect(await departure).toBe(false);
        expect(row.saves()).toEqual([]);

        await connect('online');
        expect(row.field()?.props.value).toBe(text);
        expect(row.saves()).toEqual([text]);

        const next = 'End with the rollout steps.';
        await row.type(next);
        await act(async () => { await runGuardedNavigation(previous, 'history'); });
        expect(previous).toHaveBeenCalledOnce();
        expect(row.saves()).toEqual([text, next]);
        expect(alert).toHaveBeenCalledOnce();
    } finally {
        await act(async () => storage.setState({
            endpointStatus: previousConnectivity.endpointStatus,
            endpointOnlineRetained: previousConnectivity.endpointOnlineRetained,
            endpointReason: previousConnectivity.endpointReason,
            endpointAttempt: previousConnectivity.endpointAttempt,
            endpointNextRetryAt: previousConnectivity.endpointNextRetryAt,
            endpointLastConnectedAt: previousConnectivity.endpointLastConnectedAt,
            endpointLastDisconnectedAt: previousConnectivity.endpointLastDisconnectedAt,
            endpointLastErrorMessage: previousConnectivity.endpointLastErrorMessage,
        }));
    }
});
