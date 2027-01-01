import { describe, expect, it } from 'vitest';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { isRuntimeIssueMessageMeta, readRuntimeIssueMessageMeta } from '../transcript/events/runtimeIssueMessage';

import { t } from '@/text';

import { presentSessionTeamCredentialDenial } from './sessionTeamCredentialDenialPresentation';

function runtimeIssue(patch: Partial<SessionRuntimeIssueV1>): SessionRuntimeIssueV1 {
    return {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: 'team_credential',
        source: 'team_credential',
        occurredAt: 1_700_000_000_000,
        sanitizedPreview: 'Shared Team credential refused the request',
        ...patch,
    } as SessionRuntimeIssueV1;
}

const resourceNames: Readonly<Record<string, string>> = { 'resource-acme': 'Acme OpenAI' };
const resolveResourceDisplayName = (resourceId: string) => resourceNames[resourceId] ?? null;

describe('presentSessionTeamCredentialDenial', () => {
    it('names the refused effort in the Session transcript', () => {
        const issue = runtimeIssue({ teamCredential: {
            v: 1, resourceId: 'resource-acme', reasonCode: 'reasoning_effort_not_allowed',
        } });
        const message = normalizeRawMessage('failure', 'failure', issue.occurredAt, {
            role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                type: 'message', message: issue.sanitizedPreview,
            } }, meta: { source: 'runtime', runtimeIssueV1: issue },
        }, { seq: 10 });
        const presentation = presentSessionTeamCredentialDenial({
            issue: readRuntimeIssueMessageMeta(message?.meta), resolveResourceDisplayName,
        });
        expect(presentation?.body).toMatch(/Team does not allow the selected reasoning effort/i);
    });
    it('says who has to share it again, by name when this viewer knows it, and never the code', () => {
        const issue = runtimeIssue({ teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'share_again_required' } });
        const named = presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName, resolveSourceOwnerName: () => 'Ada Lovelace' });
        expect(named?.title).toContain(t('teams.credentials.share.askAgainNamed', { name: 'Ada Lovelace' }));
        const unnamed = presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName });
        expect(unnamed?.title).toContain(t('teams.credentials.share.askAgain'));
        const unchecked = presentSessionTeamCredentialDenial({ resolveResourceDisplayName,
            issue: runtimeIssue({ teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'share_record_unavailable' } }) });
        expect(unchecked?.body).toContain(t('teams.credentials.share.memberCheckFailed'));
        for (const presentation of [named, unnamed, unchecked]) {
            expect([presentation?.title, presentation?.body].join(' ')).not.toMatch(/share_(again|record)/);
        }
    });

    it('says the whole refusal in one line: the reason follows the title unless the title is the reason', () => {
        const refused = presentSessionTeamCredentialDenial({ resolveResourceDisplayName,
            issue: runtimeIssue({ teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'reasoning_effort_not_allowed' } }) });
        expect(refused?.line).toBe(`${refused?.title} · ${refused?.body}`);
        const off = presentSessionTeamCredentialDenial({ resolveResourceDisplayName,
            issue: runtimeIssue({ teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'shared_connection_off' } }) });
        expect(off?.line).toBe(off?.title);
    });

    it('says who changed the shared connection, not that the provider refused', () => {
        const issue = runtimeIssue({ teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'shared_connection_changed' } });
        expect(presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName, resolveSourceOwnerName: () => 'Ada Lovelace' })?.title)
            .toBe('Ada Lovelace changed this shared connection. Ask them to share it again.');
        expect(presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName })?.title)
            .toBe('This connection was changed. Ask the person who shared this to share it again.');
    });

    it('says who turned the shared connection off, not that the provider refused', () => {
        const issue = runtimeIssue({ teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'shared_connection_off' } });
        expect(presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName, resolveSourceOwnerName: () => 'Ada Lovelace' })?.title)
            .toBe('This shared connection is turned off. Ask Ada Lovelace to turn it on.');
        expect(presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName })?.title)
            .toBe('This shared connection is turned off. Ask the person who shared this to turn it on.');
    });

    it('preserves reconnect recovery from the real retained transcript reader', () => {
        const issue = runtimeIssue({ teamCredential: {
            v: 1, resourceId: 'resource-acme', reasonCode: 'connected_service_credential_reconnect_required',
        } });
        const message = normalizeRawMessage('failure', 'failure', issue.occurredAt, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: issue.sanitizedPreview,
            } }, meta: { source: 'runtime', runtimeIssueV1: issue },
        }, { seq: 10 });
        const presentation = presentSessionTeamCredentialDenial({
            issue: readRuntimeIssueMessageMeta(message?.meta), resolveResourceDisplayName,
        });
        expect(presentation?.title).toBe('Connected account needs reconnect');
        expect(presentation?.body).toContain(t('teams.credentials.recovery.ownerHandoff'));
        expect(presentation?.body).toContain('Acme OpenAI');
        // The row reads `title · body`: the body continues the title, it never says it again.
        expect(presentation?.body).not.toContain(presentation?.title);
    });
    it('selects the named refusal and recovery from the common owner/shared-editor history reader without owner metadata', () => {
        const issue = runtimeIssue({ teamCredential: {
            v: 1, resourceId: 'resource-acme', reasonCode: 'resource_forbidden',
        } });
        const message = normalizeRawMessage('failure', 'failure', issue.occurredAt, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: issue.sanitizedPreview,
            } }, meta: { source: 'runtime', runtimeIssueV1: issue },
        }, { seq: 10 });
        // Both roles receive the same authorized transcript, even when the
        // mutable Session issue/owner-only binding projection is unavailable.
        expect(isRuntimeIssueMessageMeta(message?.meta)).toBe(true);
        const presentation = presentSessionTeamCredentialDenial({
            issue: readRuntimeIssueMessageMeta(message?.meta),
            resolveResourceDisplayName,
        });
        expect(presentation).toMatchObject({ kind: 'team-credential-denied', resourceId: 'resource-acme',
            action: 'choose-model', actionLabel: 'Choose model' });
        expect(presentation?.body).toBe(`Acme OpenAI · ${t('session.startFailure.teamCredentialBinding.access_removed')}`);
    });

    it('shows access removed for a withdrawn broker credential in the retained transcript', () => {
        const issue = runtimeIssue({});
        const message = normalizeRawMessage('failure', 'failure', issue.occurredAt, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: issue.sanitizedPreview,
            } }, meta: { source: 'runtime', runtimeIssueV1: { ...issue, teamCredential: {
                v: 1, resourceId: 'resource-acme', reasonCode: 'access_removed',
            } } },
        }, { seq: 10 });
        expect(presentSessionTeamCredentialDenial({
            issue: readRuntimeIssueMessageMeta(message?.meta), resolveResourceDisplayName,
        })).toMatchObject({
            action: 'choose-model',
            body: `Acme OpenAI · ${t('session.startFailure.teamCredentialBinding.access_removed')}`,
        });
    });

    it.each(['Home cause', 'older broker code'] as const)('shows the same withdrawal recovery from retained %s', format => {
        const issue = runtimeIssue({ failureCause: {
            phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: 'access_removed',
            code: format === 'Home cause' ? 'session_team_credential_binding_rejected' : 'access_removed',
        } });
        const message = normalizeRawMessage('failure', 'failure', issue.occurredAt, {
            role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
                type: 'message', message: issue.sanitizedPreview,
            } }, meta: { source: 'runtime', runtimeIssueV1: issue },
        }, { seq: 10 });
        expect(presentSessionTeamCredentialDenial({
            issue: readRuntimeIssueMessageMeta(message?.meta), resolveResourceDisplayName,
        })).toMatchObject({
            resourceId: null,
            action: 'choose-model',
            body: t('session.startFailure.teamCredentialBinding.access_removed'),
        });
    });

    it('names the exhausted shared credential, its measure and when the allowance returns', () => {
        const presentation = presentSessionTeamCredentialDenial({
            issue: runtimeIssue({
                teamCredential: {
                    v: 1,
                    resourceId: 'resource-acme',
                    reasonCode: 'team_credential_usage_limit',
                    usageLimit: { metric: 'total_tokens', remaining: '0', resetsAtUtc: '2026-10-01T00:00:00.000Z' },
                },
            }),
            resolveResourceDisplayName,
        });

        // Without every one of these the member is back at the sanitized preview
        // and cannot tell which credential refused or when it reopens.
        expect(presentation?.title).toBe('A shared credential refused this request');
        expect(presentation?.body).toContain('Acme OpenAI');
        expect(presentation?.body).toContain('Limit reached');
        expect(presentation?.body).toContain('Tokens');
        expect(presentation?.body).toContain('0 remaining');
        expect(presentation?.body).toContain('Resets');
        expect(presentation?.action).toBe('choose-model');
        expect(presentation?.actionLabel).toBe('Choose model');
    });

    it('reads a structural refusal in the credential surfaces’ own words and names no limit', () => {
        const presentation = presentSessionTeamCredentialDenial({
            issue: runtimeIssue({
                teamCredential: { v: 1, resourceId: 'resource-acme', reasonCode: 'broker_unavailable' },
            }),
            resolveResourceDisplayName,
        });

        expect(presentation?.body).toContain('Acme OpenAI');
        expect(presentation?.body).toContain(t('teams.credentials.errors.brokerUnavailable'));
        expect(presentation?.body).not.toContain('Resets');
    });

    it('still reports a refusal a custodian too old to name its resource relayed', () => {
        const presentation = presentSessionTeamCredentialDenial({
            issue: runtimeIssue({}),
            resolveResourceDisplayName,
        });

        expect(presentation?.title).toBe('A shared credential refused this request');
        expect(presentation?.body).toBeUndefined();
        expect(presentation?.resourceId).toBeNull();
    });

    it('provides recovery when a broker refusal names a reason without a resource', () => {
        const presentation = presentSessionTeamCredentialDenial({
            issue: runtimeIssue({
                failureCause: { phase: 'turn', failureReason: 'unknown', code: 'broker_unavailable' },
            }),
            resolveResourceDisplayName,
        });

        expect(presentation).toMatchObject({
            resourceId: null,
            action: 'choose-model',
            body: t('teams.credentials.errors.brokerUnavailable'),
        });
    });

    it('leaves a resource this viewer cannot name unattributed instead of printing its id', () => {
        const presentation = presentSessionTeamCredentialDenial({
            issue: runtimeIssue({
                teamCredential: { v: 1, resourceId: 'resource-unknown', reasonCode: 'resource_forbidden' },
            }),
            resolveResourceDisplayName,
        });

        expect(presentation?.body).not.toContain('resource-unknown');
        expect(presentation?.body).toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
    });

    it('tells a member that access ended when shared history keeps only the closed code', () => {
        const { sanitizedPreview: _preview, ...issue } = runtimeIssue({ code: 'resource_forbidden' });
        expect(presentSessionTeamCredentialDenial({ issue, resolveResourceDisplayName })?.body)
            .toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
    });

    it('answers nothing for a runtime issue another owner presents', () => {
        expect(presentSessionTeamCredentialDenial({
            issue: runtimeIssue({ source: 'usage_limit', code: 'usage_limit' }),
            resolveResourceDisplayName,
        })).toBeNull();
        expect(presentSessionTeamCredentialDenial({ issue: null, resolveResourceDisplayName })).toBeNull();
    });
});
