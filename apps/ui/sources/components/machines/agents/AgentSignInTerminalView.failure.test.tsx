import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { AgentSignInTerminalView } = await import('./AgentSignInTerminalView');

const handlers = { onOpenUrl: () => {}, onCheckAgain: vi.fn(), onClose: () => {} };

it.each(['pane', 'sheet'] as const)('presents a dedicated device-code Copy beside Open (%s)', async layout => {
    const onCopyDeviceCode = vi.fn();
    const onOpenUrl = vi.fn();
    const screen = await renderScreen(<AgentSignInTerminalView
        testID="sign-in"
        layout={layout}
        agentTitle="CLI"
        mark={null}
        machineName="devbox"
        session={{ phase: 'waiting', failure: null, terminalKey: 'login', authUrl: 'https://example.invalid/activate', startedAtMs: null }}
        accountLabel={null}
        terminal={null}
        deviceCode="AB12-CD34"
        handlers={{ ...handlers, onCopyDeviceCode, onOpenUrl }}
    />);
    try {
        expect(screen.getTextContent()).toContain('AB12-CD34');
        await screen.pressByTestIdAsync('sign-in.copyCode');
        expect(onCopyDeviceCode).toHaveBeenCalledOnce();
        expect(onOpenUrl).not.toHaveBeenCalled();
        expect(screen.findByTestId('sign-in.openUrl')).not.toBeNull();
    } finally { await screen.unmount(); }
});

it.each(['pane', 'sheet'] as const)('says what to do with a device code, and shows the terminal at once where only it has the code (%s)', async layout => {
    const draw = (codeInTerminal: boolean) => <AgentSignInTerminalView testID="sign-in" layout={layout} agentTitle="Grok" mark={null}
        machineName="devbox" accountLabel={null} terminal={<React.Fragment>one-time code in the terminal</React.Fragment>} codeInTerminal={codeInTerminal} handlers={handlers}
        session={{ phase: 'waiting', failure: null, terminalKey: 'login', authUrl: null, startedAtMs: null, launchId: 'device_code' }} />;
    const screen = await renderScreen(draw(true));
    try {
        expect(screen.getTextContent()).toContain(t('machineAgents.deviceCodeLead'));
        expect(screen.getTextContent()).not.toContain(t('machineAgents.panelLead'));
        expect(screen.getTextContent()).not.toContain(t('machineAgents.phoneLead', { agent: 'Grok', machine: 'devbox' }));
        expect(screen.getTextContent()).toContain('one-time code in the terminal');
    } finally { await screen.unmount(); }
    const readable = await renderScreen(draw(false));
    try {
        // A code Happier reads stands beside the link, so a phone keeps the terminal behind its own row.
        expect(readable.getTextContent().includes('one-time code in the terminal')).toBe(layout === 'pane');
    } finally { await readable.unmount(); }
});

function view(layout: 'pane' | 'sheet', failure = 'Machine is unreachable.') {
    return (
        <AgentSignInTerminalView
            testID="sign-in"
            layout={layout}
            agentTitle="Codex"
            mark={null}
            machineName="devbox"
            session={{ phase: 'failed', failure, terminalKey: null, authUrl: null, startedAtMs: null }}
            accountLabel={null}
            terminal={null}
            handlers={handlers}
        />
    );
}

describe('AgentSignInTerminalView failure', () => {
    it.each(['pane', 'sheet'] as const)('explains an access refusal in the %s', async layout => {
        const screen = await renderScreen(view(layout, RPC_ERROR_CODES.FORBIDDEN));
        try {
            expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
            expect(screen.getTextContent()).not.toContain(RPC_ERROR_CODES.FORBIDDEN);
        } finally { await screen.unmount(); }
    });

    it.each([
        ['agent_login_unsupported', 'pane'],
        ['agent_login_unsupported', 'sheet'],
        ['connected_service_unsupported', 'pane'],
        ['sign_in_cancelled', 'pane'],
        ['sign_in_unavailable', 'pane'],
        ['sign_in_terminal_changed', 'pane'],
        ['sign_in_status_unavailable', 'pane'],
        ['agent_login_not_confirmed', 'pane'],
        ['action_disabled', 'pane'],
        ['approval_canceled', 'sheet'],
        ['approval_rejected', 'pane'],
        ['terminal_forbidden', 'pane'],
        ['terminal_spawn_failed', 'sheet'],
    ] as const)('explains the typed %s refusal with a next step (%s)', async (code, layout) => {
        const screen = await renderScreen(view(layout, code));
        try {
            expect(screen.getTextContent()).not.toContain(code);
            expect(screen.getTextContent()).toContain(t('machineAgents.checkAgain'));
            handlers.onCheckAgain.mockClear();
            await screen.pressByTestIdAsync('sign-in.checkAgain');
            expect(handlers.onCheckAgain).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
    });

    it.each(['pane', 'sheet'] as const)('says the failure once, with one way to check again (%s)', async (layout) => {
        const screen = await renderScreen(view(layout));
        const text = screen.getTextContent();
        expect(text).toContain('Machine is unreachable.');
        expect(text.split('Machine is unreachable.')).toHaveLength(2);
        expect(text.split(t('machineAgents.checkAgain'))).toHaveLength(2);
        await screen.unmount();
    });

    it.each(['pane', 'sheet'] as const)('stops telling the person to finish in a browser that never opened (%s)', async layout => {
        const screen = await renderScreen(view(layout));
        expect(t('machineAgents.panelLead').length).toBeGreaterThan(0);
        expect(screen.getTextContent()).not.toContain(t('machineAgents.panelLead'));
        expect(screen.getTextContent()).not.toContain(t('machineAgents.phoneLead', { agent: 'Codex', machine: 'devbox' }));
        await screen.unmount();
    });
});
