import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';


import { installPermissionShellCommonModuleMocks, createPermissionShellRenderer } from './permissionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const EXTERNAL_AGENT_ID = 'acme.agent';

const resolvedAgentState = vi.hoisted(() => ({ agentId: 'acme.agent' as string | null }));

const ops = vi.hoisted(() => ({
    approve: vi.fn(async (..._args: unknown[]) => {}),
    deny: vi.fn(async (..._args: unknown[]) => {}),
    abort: vi.fn(async (..._args: unknown[]) => {}),
}));
const renderScreen = createPermissionShellRenderer(ops);


vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

installPermissionShellCommonModuleMocks({});



vi.mock('@/agents/catalog/resolve', () => ({
    resolveAgentIdForPermissionUi: () => resolvedAgentState.agentId,
}));

// The footer copy owner is deliberately NOT stubbed here: an external Agent
// must exercise the production fail-closed path, and stubbing it would hide a
// footer that incorrectly offers approval semantics.
async function renderPendingPermissionFooter(
    options: Readonly<{ machineId?: string; toolInput?: Record<string, unknown> }> = {},
) {
    const { PermissionFooter } = await import('./PermissionFooter');
    return await renderScreen(React.createElement(PermissionFooter, {
        permission: { id: 'p1', status: 'pending' },
        sessionId: 's1',
        toolName: 'execute',
        toolInput: options.toolInput ?? { command: 'pwd' },
        metadata: {
            flavor: EXTERNAL_AGENT_ID,
            ...(options.machineId ? { machineId: options.machineId } : {}),
        },
    }));
}

async function publishForMachine(machineId: string, descriptor: Record<string, unknown>) {
    const { publishProjectedAgentUiBehaviorDescriptors } = await import(
        '@/agents/registry/agentUiBehaviorProjection'
    );
    publishProjectedAgentUiBehaviorDescriptors({
        machineId,
        descriptorsByAgentId: { [EXTERNAL_AGENT_ID]: descriptor },
    });
}

describe('PermissionFooter for an external Agent', () => {
    afterEach(async () => {
        const { clearProjectedAgentUiBehaviorDescriptors } = await import(
            '@/agents/registry/agentUiBehaviorProjection'
        );
        clearProjectedAgentUiBehaviorDescriptors();
        resolvedAgentState.agentId = EXTERNAL_AGENT_ID;
        ops.approve.mockClear();
        ops.deny.mockClear();
        ops.abort.mockClear();
    });

    it('renders only denial for an external Agent that ships no descriptor', async () => {
        const screen = await renderPendingPermissionFooter();

        expect(screen.findAllByTestId('permission-footer.deny').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('permission-footer.allow')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.stop')).toHaveLength(0);

        await screen.pressByTestIdAsync('permission-footer.deny');
        expect(ops.deny).toHaveBeenCalledWith({ id: 'p1', approved: false, decision: 'denied' });
        expect(ops.abort).not.toHaveBeenCalled();
    });

    it('renders only denial when the prompt has no identifiable Agent', async () => {
        resolvedAgentState.agentId = null;
        const screen = await renderPendingPermissionFooter();

        expect(screen.findAllByTestId('permission-footer.deny').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('permission-footer.allow')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.stop')).toHaveLength(0);

        await screen.pressByTestIdAsync('permission-footer.deny');
        expect(ops.deny).toHaveBeenCalledWith({ id: 'p1', approved: false, decision: 'denied' });
        expect(ops.abort).not.toHaveBeenCalled();
    });

    it('does not read a published permissions declaration: the Agent still gets denial only', async () => {
        await publishForMachine('m1', {
            permissions: {
                promptProtocol: 'claude',
                footer: { stopHandling: 'denyOnly' },
            },
        });

        const screen = await renderPendingPermissionFooter({ machineId: 'm1' });

        expect(screen.findAllByTestId('permission-footer.allow')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.stop')).toHaveLength(0);
        await screen.pressByTestIdAsync('permission-footer.deny');
        expect(ops.deny).toHaveBeenCalledWith({ id: 'p1', approved: false, decision: 'denied' });
        expect(ops.abort).not.toHaveBeenCalled();
    });

    it('does not borrow an external Agent descriptor when the owning machine is unknown', async () => {
        await publishForMachine('machine-a', {
            permissions: {
                promptProtocol: 'claude',
                footer: { stopHandling: 'denyOnly' },
            },
        });

        const screen = await renderPendingPermissionFooter();

        expect(screen.findAllByTestId('permission-footer.allow')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.stop')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.deny').length).toBeGreaterThan(0);
    });

});

/**
 * Live permission declarations are retired: the footer's answer semantics for a
 * retained occurrence are frozen per Agent, so no machine's published
 * descriptor can grant approval or stop semantics, whichever machine owns the
 * Session.
 */
describe('PermissionFooter across two machines holding different descriptors', () => {
    afterEach(async () => {
        const { clearProjectedAgentUiBehaviorDescriptors } = await import(
            '@/agents/registry/agentUiBehaviorProjection'
        );
        clearProjectedAgentUiBehaviorDescriptors();
        ops.approve.mockClear();
        ops.deny.mockClear();
        ops.abort.mockClear();
    });

    it.each(['machine-a', 'machine-b'])('offers denial only for a Session on %s', async (machineId) => {
        await publishForMachine('machine-a', {
            permissions: { promptProtocol: 'claude', footer: { stopHandling: 'denyOnly' } },
        });
        await publishForMachine('machine-b', {
            permissions: { promptProtocol: 'claude', footer: { stopHandling: 'denyAndAbortRun' } },
        });

        const screen = await renderPendingPermissionFooter({ machineId });

        expect(screen.findAllByTestId('permission-footer.allow')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.stop')).toHaveLength(0);
        await screen.pressByTestIdAsync('permission-footer.deny');
        expect(ops.deny).toHaveBeenCalledWith({ id: 'p1', approved: false, decision: 'denied' });
        expect(ops.abort).not.toHaveBeenCalled();
    });
});

/**
 * A published prompt protocol, readable or not, is never an answer authority:
 * an external Agent without stored native choices is refused instead of being
 * given another Agent family's action model.
 */
describe('PermissionFooter for an external Agent that publishes a prompt protocol', () => {
    afterEach(async () => {
        const { clearProjectedAgentUiBehaviorDescriptors } = await import(
            '@/agents/registry/agentUiBehaviorProjection'
        );
        clearProjectedAgentUiBehaviorDescriptors();
        ops.approve.mockClear();
        ops.deny.mockClear();
        ops.abort.mockClear();
    });

    it.each([
        ['a decision protocol', { promptProtocol: 'codexDecision', footer: { supportsExecPolicyAmendment: true } }],
        ['no protocol', { footer: { supportsExecPolicyAmendment: true } }],
        ['an unreadable protocol', { promptProtocol: 'acmeDecision', footer: { supportsExecPolicyAmendment: true } }],
    ])('fails closed for %s', async (_label, permissions) => {
        await publishForMachine('machine-a', { permissions });

        const screen = await renderPendingPermissionFooter({
            machineId: 'machine-a',
            toolInput: { command: 'pwd', proposed_execpolicy_amendment: ['allow', 'read'] },
        });

        expect(screen.findAllHostsByTestId('permission-footer.allow-for-session')).toHaveLength(0);
        expect(screen.findAllHostsByTestId('permission-footer.allow-execpolicy')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.allow')).toHaveLength(0);
        expect(screen.findAllByTestId('permission-footer.stop')).toHaveLength(0);

        await screen.pressByTestIdAsync('permission-footer.deny');
        expect(ops.deny).toHaveBeenCalledWith({ id: 'p1', approved: false, decision: 'denied' });
        expect(ops.abort).not.toHaveBeenCalled();
    });
});
