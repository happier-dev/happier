import { describe, expect, it } from 'vitest';

import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';

import { classifyPrimarySessionRuntimeIssue } from './classifyPrimarySessionRuntimeIssue';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunch';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/**
 * The Team-credential broker refuses inside the Agent's own provider call, so
 * host retains exact-turn evidence independently of Agent error formatting.
 * Agents that preserve the typed 403 still use the existing ingress. These cases pin that a refusal reaches the
 * member as a named Team-credential denial with its recovery facts instead of a
 * generic Agent failure.
 */
describe('classifyPrimarySessionRuntimeIssue — Team credential broker refusals', () => {
  it.each(ProviderBrokerAdmissionFailureCodeV1Schema.options)('preserves the closed startup refusal %s through issue publication', code => {
    const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
      cause: 'session_error', error: new SessionTeamCredentialLaunchUnavailableError(code), occurredAt: 1_000,
    }));
    expect(issue).toMatchObject({ source: 'team_credential', code, status: 'failed' });
    expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: {
      code: issue.code, message: issue.sanitizedPreview, details: { v: 1, source: issue.source },
    } })).toMatchObject({ source: 'team_credential', code });
  });

  it('names an exhausted shared allowance with its metric and reset', () => {
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'session_error',
      occurredAt: 1_000,
      error: {
        code: 'acp_turn_failed',
        message: 'API Error: 403 ' + JSON.stringify({
          type: 'error',
          error: {
            type: 'permission_error',
            code: 'team_credential_usage_limit',
            resourceId: 'resource-abc',
            message: "Happier refused this request: the shared credential's total_tokens limit is reached.",
            usageLimit: {
              metric: 'total_tokens',
              remaining: '0',
              resetsAtUtc: '2026-09-15T00:00:00.000Z',
            },
          },
        }),
      },
    });

    expect(issue).toMatchObject({
      source: 'team_credential',
      code: 'team_credential',
      sanitizedPreview: expect.stringContaining('2026-09-15T00:00:00.000Z'),
    });
    expect(issue.teamCredential).toEqual({
      v: 1,
      resourceId: 'resource-abc',
      reasonCode: 'team_credential_usage_limit',
      usageLimit: { metric: 'total_tokens', remaining: '0', resetsAtUtc: '2026-09-15T00:00:00.000Z' },
    });
  });

  it.each([undefined, 'resource-xyz'])('gives the member recovery instructions when the sharer needs to share again (%s)', resourceId => {
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'session_error',
      error: {
        code: 'acp_turn_failed',
        message: 'API Error: 403 ' + JSON.stringify({
          type: 'error',
          error: {
            type: 'permission_error', code: 'share_again_required', resourceId,
            message: 'Happier refused this request: share_again_required.',
          },
        }),
      },
    });
    const published = projectRuntimeIssueForServer(issue);
    expect(published.teamCredential?.reasonCode ?? published.failureCause?.code).toBe('share_again_required');
    expect(published.sanitizedPreview).toBe('The person who shared this account has to share it again. Choose another model.');
  });

  it('explains that a previously opened Team model was updated', () => {
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'session_error',
      error: { error: { type: 'permission_error', code: 'resource_changed' } },
    });
    const published = projectRuntimeIssueForServer(issue);
    expect(published.failureCause?.code).toBe('resource_changed');
    expect(published.sanitizedPreview).toBe('The Team’s shared model was updated. Choose it again for a new Session.');
  });

  it.each(['disabled', 'shared_connection_off'] as const)('keeps the cause of a stopped shared connection out of the Session history (%s)', code => {
    const published = projectRuntimeIssueForServer(classifyPrimarySessionRuntimeIssue({
      cause: 'session_error',
      error: { error: { type: 'permission_error', code, resourceId: 'resource-xyz' } },
    }));
    expect(published.code).toBe('resource_forbidden');
    expect(published.sanitizedPreview).toBe('You no longer have access to this Team model. Choose another model.');
    expect(JSON.stringify(published)).not.toMatch(/turned off|resource-xyz|shared_connection_off|disabled/);
  });

  it('names a structural refusal that carries no allowance facts', () => {
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'status_error',
      occurredAt: 2_000,
      error: {
        error: {
          type: 'permission_error',
          code: 'broker_unavailable',
          resourceId: 'resource-xyz',
          message: 'Happier refused this request: broker_unavailable.',
        },
      },
    });

    expect(issue).toMatchObject({
      source: 'team_credential',
      code: 'team_credential',
    });
    expect(issue.teamCredential).toEqual({
      v: 1,
      resourceId: 'resource-xyz',
      reasonCode: 'broker_unavailable',
    });
  });

  it('keeps a closed refusal code when the broker response has no resource attribution', () => {
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'session_error',
      error: {
        error: {
          type: 'permission_error',
          code: 'broker_unavailable',
          message: 'Synthetic private upstream text',
        },
      },
    });

    expect(issue).toMatchObject({
      source: 'team_credential',
      code: 'team_credential',
      failureCause: { phase: 'turn', code: 'broker_unavailable' },
    });
    expect(issue.teamCredential).toBeUndefined();
    expect(issue.sanitizedPreview).not.toContain('Synthetic private upstream text');
    const republished = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: {
      code: issue.code,
      severity: 'error',
      details: { v: 1, source: issue.source, failureCause: issue.failureCause },
    } });
    expect(republished).toMatchObject({
      source: 'team_credential',
      failureCause: { phase: 'turn', code: 'broker_unavailable' },
      sanitizedPreview: issue.sanitizedPreview,
    });
  });

  it('leaves an ordinary provider permission error alone', () => {
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'status_error',
      occurredAt: 3_000,
      error: {
        error: { type: 'permission_error', code: 'not_a_broker_code', message: 'Access denied' },
      },
    });

    expect(issue.source).not.toBe('team_credential');
    expect(issue.teamCredential).toBeUndefined();
    expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: Object.assign(new Error('Invalid input'), {
      code: 'invalid_request',
    }) })).toMatchObject({ source: 'agent_session_error', code: 'agent_session_error' });
  });
});
