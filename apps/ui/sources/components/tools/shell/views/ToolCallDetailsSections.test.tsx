import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_CHANGE_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { ToolCallDetailsSections } from './ToolCallDetailsSections';
import { ToolDetailsPageHeader } from '../presentation/ToolDetailsPageHeader';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text/i18n';
import { getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';

afterEach(standardCleanup);

it('shows the applied retention period and hides an outdated result body', async () => {
    const tool = {
        name: 'unrecognized-tool', state: 'completed', input: { query: 'example input' }, description: null,
        createdAt: 1, startedAt: 1, completedAt: 2, result: 'outdated result body',
        toolOutputAvailability: { status: 'expired', days: 30 },
    } satisfies ToolCall;
    const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
    expect(screen.findAllByTestId('tool-details-result-expired').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain('Output expired after 30 days');
    expect(screen.getTextContent()).toContain('example input');
    expect(screen.getTextContent()).not.toContain('outdated result body');
    await screen.unmount();
});

it.each(['cancelled', 'interrupted', 'failed'] as const)('shows error details only for a real failure (%s)', async (status) => {
    const tool: ToolCall = { name: 'unrecognized-tool', state: 'error', input: {}, description: null,
        createdAt: 1, startedAt: 1, completedAt: 2, result: { status, error: 'Turn ended' } };
    const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
    const errors = screen.findAllByTestId('tool-details-error');
    if (status === 'failed') expect(errors.length).toBeGreaterThan(0);
    else expect(errors).toHaveLength(0);
});

it.each([
    { source: { kind: 'artifact', serverId: 'home', artifactId: '80f7dabe-1f05-44b7-8e44-d98f2127f523' },
        expectedVersion: '1.0.10', creation: { directory: { kind: 'path', path: '~' } }, name: 'Coffee' },
    {},
])('keeps a completed approval handoff readable without new approval advice (%j)', async input => {
    const tool: ToolCall = {
        name: 'mcp__happier__action_execute', state: 'completed',
        input: { actionId: 'template.instantiate', input },
        createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        result: { content: [{ type: 'text', text: JSON.stringify({
            kind: 'approval_request_created', artifactId: '80f7dabe-1f05-44b7-8e44-d98f2127f523',
            actionId: 'template.instantiate',
        }) }], structuredContent: null },
    };
    const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
    expect(screen.findAllByTestId('approvals.unrepresentable-details')).toHaveLength(0);
    expect(screen.getTextContent()).not.toContain('approvals.unsafeDetailsBody');
    expect(screen.findAllByTestId('tool-details-approval-request').length).toBeGreaterThan(0);
    if ('creation' in input) expect(screen.getTextContent()).toContain('~');
    await screen.unmount();
});

it.each([
    { source: { kind: 'artifact', serverId: 'home', artifactId: '80f7dabe-1f05-44b7-8e44-d98f2127f523' },
        expectedVersion: '1.0.10', creation: { directory: { kind: 'path', path: '~' } }, name: 'Coffee' },
    {},
])('shows a completed Copy refusal as history without approval instructions (%j)', async input => {
    const tool: ToolCall = {
        name: 'mcp__happier__action_execute', state: 'completed',
        input: { actionId: 'template.instantiate', input },
        createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        result: { ok: false, errorCode: 'invalid_request', error: 'invalid_request' },
    };
    const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
    expect(screen.findAllByTestId('tool-details-failure-reason').length).toBeGreaterThan(0);
    expect(screen.findAllByTestId('approvals.unrepresentable-details')).toHaveLength(0);
    expect(screen.findAllByTestId('tool-details-approval-request')).toHaveLength(0);
    await screen.unmount();
});

it('gives the person the reason of a refusal for another person, not the words meant for the Agent', async () => {
    const tool: ToolCall = {
        name: 'mcp__happier__action_execute', state: 'completed',
        input: { actionId: 'session.archive', input: { sessionId: 'other' } },
        createdAt: 1, startedAt: 1, completedAt: 2, description: null, result: ACCOUNT_CHANGE_REFUSAL_V1,
    };
    const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
    expect(screen.getTextContent()).toContain(t('toolView.actionOutcome.cause.ownerAccount'));
    expect(screen.getTextContent()).not.toContain('Ask the Session owner');
    await screen.unmount();
});

// SEE-B 11-17: a refused Agent Copy (stale `creation` shape) is history; it has nothing left to approve or deny.
it('shows a refused call its input as sent, without advice to deny or resend it', async () => {
    const refusal = JSON.stringify({ errorCode: 'invalid_parameters', error: 'invalid_parameters',
        details: { issues: [{ code: 'unrecognized_keys', path: ['creation'], message: 'Unrecognized input fields' }] } });
    const tool: ToolCall = {
        name: 'mcp__happier__action_execute', state: 'error',
        // The live Muse call (SEE-B 11-17): its input arrived as a JSON string, with `name` misplaced inside `creation`.
        input: { actionId: 'template.instantiate', input: JSON.stringify({ creation: { directory: { kind: 'path', path: '~' },
            name: 'Coffee copy' }, expectedVersion: '1.0.10', source: { artifactId: '00749bf1-5af6-4820-b331-618adcd7ac55',
            kind: 'artifact', serverId: 'home' } }) },
        createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        result: { text: `tool failed: ${refusal}`, status: 'failed', failureReason: refusal },
    };
    const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
    expect(screen.findAllByTestId('approvals.unrepresentable-details')).toHaveLength(0);
    expect(screen.getTextContent()).not.toContain('approvals.unsafeDetailsBody');
    expect(screen.getTextContent()).toContain('Coffee copy');
    await screen.unmount();
});

it.each([
    { actionId: ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1, reason: 'unsupported_surface', copyKey: 'voice.readiness.short.unavailableHere' },
    { actionId: SESSION_STOP_ACTION_ID_V1, reason: 'disabled_by_settings', copyKey: 'actionConfirmations.turnedOffUnnamedMessage' },
] as const)('explains an Agent Action refusal from $reason in the tool result', async ({ actionId, reason, copyKey }) => {
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
        [SESSION_STOP_ACTION_ID_V1]: { disabledSurfaces: ['agent'] },
    } });
    const details = resolveActionSurfaceAvailability({ actionId, surface: 'agent', settings });
    expect(details).toMatchObject({ available: false, reason });
    const tool: ToolCall = {
        name: 'mcp__happier__action_execute', state: 'error',
        input: { actionId, input: {} }, description: null, createdAt: 1, startedAt: 1, completedAt: 2,
        result: { content: [{ type: 'text', text: JSON.stringify({
            ok: false, errorCode: 'action_disabled', error: 'Action is disabled', details,
        }) }], structuredContent: null },
    };
    for (const language of ['en', 'de'] as const) {
        await preloadTranslations(language);
        setPreferredLanguageFromSettings(language);
        try {
            const screen = await renderScreen(<ToolCallDetailsSections tool={tool} />);
            try {
                const shown = screen.getTextContent();
                expect.soft(shown).toContain(t(copyKey));
                if (reason === 'unsupported_surface') {
                    expect.soft(shown).not.toContain(t('actionConfirmations.turnedOffUnnamedMessage'));
                    if (language === 'de') {
                        expect.soft(shown).toContain('Diese Aktion ist ausgeschaltet');
                        expect.soft(shown).not.toContain('Action is disabled');
                    }
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            setPreferredLanguageFromSettings(undefined);
        }
    }
});

it('names an ACP Project update and its requested and saved permissions in German', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    try {
        const toolName = 'mcp__happier__action_execute';
        const agentKey = 'agent:happier.agent.codex/codex';
        const defaults = { permissionModeByAgentTargetKey: { [agentKey]: 'read-only' } };
        const tool: ToolCall = {
            name: 'other', state: 'completed', description: toolName,
            createdAt: 1, startedAt: 1, completedAt: 2,
            input: {
                actionId: 'projects.organization.update',
                input: {
                    projectRef: { serverId: 'home', projectKey: 'project' },
                    expectedRevision: 'absent',
                    sessionDefaults: { expectedRevision: 'absent', defaults },
                },
                _acp: { kind: 'other', title: toolName },
                _happier: { v: 2, protocol: 'acp', provider: 'codex', rawToolName: 'other', canonicalToolName: 'other' },
            },
            result: { ok: true, sessionDefaults: { revision: 0, defaults } },
        };
        const screen = await renderScreen(<>
            <ToolDetailsPageHeader tool={tool} metadata={null} />
            <ToolCallDetailsSections tool={tool} />
        </>);
        const shown = screen.getTextContent();
        expect.soft(shown).toContain(t('actionPresentation.titles.projects_organization_update'));
        expect.soft(shown.split(t('projects.pages.defaults'))).toHaveLength(3);
        expect.soft(shown.split(t('teams.settings.memberDefaults.permissionMode'))).toHaveLength(3);
        expect.soft(shown.split(getPermissionModeLabelForAgentType('codex', 'read-only'))).toHaveLength(3);
        expect.soft(shown).not.toContain('happier.agent.codex/codex');
        expect.soft(shown).not.toContain('read-only');
        await screen.unmount();
    } finally {
        setPreferredLanguageFromSettings(undefined);
    }
});
