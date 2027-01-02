// @vitest-environment jsdom
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const opened = vi.hoisted(() => ({ urls: [] as string[], routes: [] as unknown[] }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ View: 'View' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: (route: unknown) => { opened.routes.push(route); } } }).module);
// Leaving the App for a web page is the browser's part.
vi.mock('@/utils/url/requestOpenExternalUrl', () => ({ requestOpenExternalUrl: async (url: string) => { opened.urls.push(url); return true; } }));

import { RESTRICTED_MACHINE_MESSAGE, RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { ConnectedEditorNewsLine } from './ConnectedEditorNewsLine';
import { resolveConnectedEditorView } from './connectedEditorView';

beforeEach(() => { opened.urls.length = 0; opened.routes.length = 0; });

async function lineFor(code: string, cause?: ActionFailureCauseV1) {
    const view = resolveConnectedEditorView({ kind: 'ended', neverOpened: true, cause, review: { title: 'Office', destination: 'https://office.example/' }, outcome: { kind: 'refused', code } });
    if (view.kind !== 'viewer' || !view.news) throw new Error('Expected a line over the viewer');
    return renderScreen(<ConnectedEditorNewsLine news={view.news} onTryAgain={() => {}} onDownload={() => {}} />);
}

it('leads whoever runs the editor server to the missing key step', async () => {
    const screen = await lineFor('office_editor_discovery_proof_missing');
    expect(screen.findHostByTestId('connected-editor-noKey')).toBeTruthy();
    await act(async () => { screen.pressByTestId('connected-editor-how-to-fix'); });
    expect(opened.urls).toEqual(['https://docs.happier.dev/code/files-and-editor#add-a-proof-key']);
    expect(screen.findHostByTestId('connected-editor-try-again')).toBeTruthy();
});

it.each([
    ['office_editor_account_not_connected', 'signedOut'],
    ['office_editor_account_reconnect_required', 'signedOut'],
    ['office_editor_account_ambiguous', 'twice'],
    ['office_editor_discovery_unavailable', 'notEditor'],
    ['office_editor_discovery_http_error', 'notEditor'],
])('leads %s to the connection in Settings', async (code, why) => {
    const screen = await lineFor(code);
    expect(screen.findHostByTestId(`connected-editor-${why}`)).toBeTruthy();
    await act(async () => { screen.pressByTestId('connected-editor-settings'); });
    expect(opened.routes).toHaveLength(1);
});

it.each([
    ['office_editor_discovery_unreachable', 'noAnswer'],
    ['office_editor_discovery_host_mismatch', 'otherAddress'],
    ['office_editor_discovery_format_unavailable', 'format'],
    ['machine_manage_required', 'needsManage'],
])('does not hide %s behind a general refusal', async (code, why) => {
    expect((await lineFor(code)).findHostByTestId(`connected-editor-${why}`)).toBeTruthy();
});

it.each([
    ['access_denied', 'restricted_machine', 'errors.restrictedMachineOperationUnsupported'],
    ['requester_account_material_unavailable', 'restricted_machine', 'errors.restrictedMachineOperationUnsupported'],
    ['requester_account_material_unavailable', 'session_runs_without_requester_sign_in', 'errors.sessionOnOthersMachineUnavailable'],
] as const)('says why a computer with Restricted access refuses (%s) and offers no other try there', async (code, nativeErrorReason, words) => {
    const screen = await lineFor(code, { phase: 'execution_authorization', errorClass: 'RpcError', errorCode: code, nativeErrorReason, httpStatus: null });
    expect(screen.getTextContent()).toContain(t(words));
    expect(screen.findHostByTestId('connected-editor-try-again')).toBeNull();
    expect(screen.findHostByTestId('connected-editor-download')).toBeTruthy();
});

it('says why a computer with Restricted access refuses in the connected editor in French', async () => {
    const previousLanguage = getPreferredLanguage();
    try {
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        const code = 'requester_account_material_unavailable';
        const screen = await lineFor(code, { phase: 'execution_authorization', errorClass: 'Error', errorCode: code,
            nativeErrorReason: RESTRICTED_MACHINE_REASON, httpStatus: null });
        expect(screen.getTextContent()).toContain(t('errors.restrictedMachineOperationUnsupported'));
        expect(screen.getTextContent()).not.toContain(RESTRICTED_MACHINE_MESSAGE);
    } finally {
        setPreferredLanguageFromSettings(previousLanguage);
    }
});
