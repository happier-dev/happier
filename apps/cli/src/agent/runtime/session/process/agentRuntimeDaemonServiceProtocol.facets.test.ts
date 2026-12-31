import { describe, expect, it } from 'vitest';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from './agentRuntimeDaemonServiceTurnWitness';

import {
  AgentRuntimeDaemonServiceRequestV1Schema,
  AgentRuntimeDaemonServiceResponseV1Schema,
  AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema,
} from './agentRuntimeDaemonServiceProtocol';

const witness = {
  turnId: 'turn-1',
  inputId: 'input-1',
  userMessageSeq: 7,
  userMessageSeqs: [7],
} as const;

function request(operation: unknown) {
  return {
    v: 1,
    context: {
      token: 'A'.repeat(43),
      sessionId: 'session-1',
    },
    operation,
  };
}

describe('Agent runtime daemon-owned session facets protocol', () => {
  const attachedRunCapabilityDemand = {
    runId: 'attached-run', agentId: 'opencode', directory: '/workspace',
    capabilitySelection: { skills: {
      v: 1,
      forceIncludeSkillIds: ['private-review'],
      forceExcludeSkillIds: [],
      excludeNativeSkillNames: [],
    } },
    projectContext: { projectRef: { serverId: 'home', projectKey: 'private-project' } },
  };
  it.each([false, true])('transports the follow owner refusal classification (%s)', retryable => {
    const response = { ok: true, result: {
      kind: 'external_session.follow.open', followId: 'follow-refusal',
      result: { status: 'unavailable', code: 'source_refusal', retryable },
    } };
    expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(response)).toEqual(response);
  });

  it('admits exact Workflow origin delivery without Account or Session overrides', () => {
    const operation = { kind: 'workflow_origin.delivery', demand: { kind: 'page', sessionEncryptionMode: 'plain' } };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(operation)).operation).toEqual(operation);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({ ...operation,
      demand: { ...operation.demand, originSessionId: 'sibling' },
    })).success).toBe(false);

    const delivery = { kind: 'page', steps: [], workers: [], incomplete: false };
    const response = { ok: true, result: { kind: 'workflow_origin.delivery', delivery } };
    expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(response)).toEqual(response);
    expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({ ...response,
      result: { ...response.result, delivery: { ...delivery, accountContentRoot: 'excess' } },
    }).success).toBe(false);

    // A turn the Workflow starts keeps the person and the limits of the work that started it.
    const runId = '018f47ac-7a0b-7cc2-8f00-112233445566';
    const cause = { causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: 'contributor' },
        persona: { serverId: 'home', sessionId: 'origin' }, origin: null } };
    const caused = { ...response, result: { ...response.result, delivery: { ...delivery,
      steps: [{ localInputId: 'step', text: 'Continue', workDepth: 0, workflowInvocation: { runId, invocationRecordId: runId }, ...cause }],
      workers: [{ update: { v: 1, workerKind: 'workflow_run', workerId: runId, ownerState: 'failed', wake: 'finished', headline: 'Failed', canInspect: true },
        revision: 1, attentionRequired: false, wake: true, ...cause }] } } };
    expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(caused)).toEqual(caused);
  });

  it('transports the exact host request cause with its turn admission witness', () => {
    const actionRequestAttributionV1 = { requestRef: 'input-1',
      requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'session-1' }, origin: null };
    const projected = projectAgentRuntimeDaemonServiceTurnWitnessV1({ ...witness, actionRequestAttributionV1 });
    const envelope = AgentRuntimeDaemonServiceRequestV1Schema.parse(request({
      kind: 'turn.admission.authorize', requestId: 'input-1', witness: projected,
    }));
    expect(envelope.operation).toMatchObject({ witness: { actionRequestAttributionV1 } });
  });

  it('uses only the rotating bearer and Session identity for daemon-service context', () => {
    const base = request({
      kind: 'voice.authority.snapshot',
      requestId: 'voice-snapshot-1',
    });

    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(base).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse({
        ...base,
        context: {
          ...base.context,
          unexpected: true,
        },
      }).success,
    ).toBe(false);
  });

  it('admits Plugin service subscription polling through the complete daemon-service envelope', () => {
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request({
      kind: 'plugin_services.subscription.next_v1',
      requestId: 'plugin-subscription-next-1',
      invocationId: 'invocation-1',
      subscriptionId: 'subscription-1',
    })).operation).toEqual({
      kind: 'plugin_services.subscription.next_v1',
      requestId: 'plugin-subscription-next-1',
      invocationId: 'invocation-1',
      subscriptionId: 'subscription-1',
    });
  });

  it('accepts a Session Home demand without accepting caller-selected Home or credential fields', () => {
    const operation = { kind: 'admitted_facts.read', demand: { kind: 'session_home' } };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(operation)).operation).toEqual(operation);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({ ...operation,
      demand: { ...operation.demand, serverHttpBaseUrl: 'https://other.invalid' },
    })).success).toBe(false);
    const facts = { kind: 'session_home', homeServerIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.invalid' };
    const response = { ok: true, result: { kind: 'admitted_facts', facts } };
    expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(response)).toEqual(response);
    expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({ ...response,
      result: { ...response.result, facts: { ...facts, token: 'untrusted' } },
    }).success).toBe(false);
  });

  it('keeps an ordinary selected MCP demand bare while requiring the complete attached Run scope', () => {
    const parentOperation = { kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(parentOperation)).operation).toEqual(parentOperation);

    const partialAttachedOperation = {
      kind: 'admitted_facts.read',
      demand: { kind: 'selected_mcp', runId: 'attached-run' },
    };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request(partialAttachedOperation)).success).toBe(false);

    const attachedWithoutOccurrence = {
      kind: 'admitted_facts.read',
      demand: { kind: 'selected_run_capabilities', skills: false, ...attachedRunCapabilityDemand },
    };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request(attachedWithoutOccurrence)).success).toBe(false);
  });

  it('admits approval policy and annotations for selected Session relays without connection credentials', () => {
    const operation = { kind: 'admitted_facts.read', demand: { kind: 'selected_run_capabilities', skills: false, ...attachedRunCapabilityDemand,
      executionRunOccurrenceId: 'attached-occurrence' } };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(operation)).operation).toEqual(operation);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({
      ...operation, demand: { ...operation.demand, credentials: { token: 'sibling' } },
    })).success).toBe(false);
    const readFacts = (facts: unknown) => AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
      ok: true, result: { kind: 'admitted_facts', facts },
    }).success;
    const relay = { command: '/current/happier', args: ['mcp-relay'],
      env: { HAPPIER_SESSION_MCP_REGISTRATION_ID: 'a'.repeat(64) } };
    const mcp = { kind: 'selected_mcp', mcpServers: { fixture: relay },
      mcpServerIdentities: {}, mcpServersStrictMode: true,
      mcpToolApprovalSettings: { fixture: { policy: { default: 'ask', overrides: {} },
        tools: [{ name: 'read_fixture', annotations: { readOnlyHint: true } }] } } };
    expect(readFacts(mcp)).toBe(true);
    expect(readFacts({ ...mcp, mcpServers: {}, mcpToolApprovalSettings: {} })).toBe(true);
    expect(readFacts({ ...mcp, mcpToolApprovalSettings: { fixture: {
      ...mcp.mcpToolApprovalSettings.fixture, remote: { headers: { authorization: 'unexpected' } },
    } } })).toBe(false);
    expect(readFacts({ ...mcp, mcpServers: { fixture: { ...relay, args: ['arbitrary-command'] } } })).toBe(false);
    expect(readFacts({ ...mcp, mcpServers: { fixture: { ...relay,
      env: { ...relay.env, UPSTREAM_TOKEN: 'unexpected' },
    } } })).toBe(false);
  });

  it('admits only selected Session Skill metadata', () => {
    const operation = { kind: 'admitted_facts.read', demand: { kind: 'selected_run_capabilities', skills: true, ...attachedRunCapabilityDemand } };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(operation)).operation).toEqual(operation);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({
      ...operation, demand: { ...operation.demand, credentials: { token: 'sibling' } },
    })).success).toBe(false);
    const readFacts = (facts: unknown) => AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
      ok: true, result: { kind: 'admitted_facts', facts },
    }).success;
    const delivery = { pluginRoot: '/admitted', skillsRoot: '/admitted/skills',
      items: [{ skillId: 'skill', name: 'fixture', digest: 'digest', directory: '/admitted/skills/fixture' }],
      nativeDisables: [] };
    const skills = { kind: 'selected_skills', plan: { plan: 'session_dir', items: [],
      nativeDisables: [], diagnostics: [] }, delivery, indexItems: [] };
    expect(readFacts(skills)).toBe(true);
    expect(readFacts({ ...skills, delivery: { ...delivery, items: [{ ...delivery.items[0], files: [] }] } })).toBe(false);
  });

  it('admits only rendered prompt text for the tracked Session Project', () => {
    const operation = { kind: 'admitted_facts.read', demand: { kind: 'session_project_prompt' } };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(operation)).operation).toEqual(operation);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({ ...operation,
      demand: { ...operation.demand, projectKey: 'other-project' },
    })).success).toBe(false);
    const facts = { kind: 'session_project_prompt', blocks: ['Project prompt'], designPrompt: null };
    const response = { ok: true, result: { kind: 'admitted_facts', facts } };
    expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(response)).toEqual(response);
    expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({ ...response, result: { ...response.result,
      facts: { ...facts, rows: [] },
    } }).success).toBe(false);
  });

  it('admits one strict runner-owned session-open attestation', () => {
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request({
      kind: 'session.open.attest',
      requestId: 'attest-open-1',
      request: {
        kind: 'fork',
        sessionId: 'session-1',
        cwd: '/child',
        source: {
          sessionId: 'session-parent',
          providerSessionId: 'provider-parent',
          cwd: '/parent',
          target: {
            turnId: 'turn-7',
            providerCheckpoint: {
              kind: 'prompt_index',
              promptIndex: 7,
            },
          },
        },
      },
      providerSessionId: 'provider-child',
    })).operation).toMatchObject({
      kind: 'session.open.attest',
      request: {
        kind: 'fork',
        sessionId: 'session-1',
      },
      providerSessionId: 'provider-child',
    });
  });

  it('admits a typed Agent recovery descriptor only on a committed native open', () => {
    const openedRuntimeDescriptor = { v: 1, agentId: 'codex',
      agent: { mode: 'appServer', codexHome: '/fixture/codex-home' } };
    const operation = { kind: 'session.open.attest', phase: 'commit', requestId: 'open-descriptor',
      request: { kind: 'create', sessionId: 'session-1', cwd: '/child' }, providerSessionId: null,
      openedRuntimeDescriptor };
    expect(AgentRuntimeDaemonServiceRequestV1Schema.parse(request(operation)).operation)
      .toEqual(operation);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({ ...operation, phase: 'prepare' })).success)
      .toBe(false);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({ ...operation, phase: 'refused' })).success)
      .toBe(false);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({
      ...operation, openedRuntimeDescriptor: { ...openedRuntimeDescriptor, agent: null },
    })).success).toBe(false);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({ ...operation, ownerPatch: {} })).success)
      .toBe(false);
  });

  it('keeps only direct Session-open request and provider-Session facts', () => {
    const attestation = {
      request: {
        kind: 'create',
        sessionId: 'session-1',
        cwd: '/workspace',
      },
      providerSessionId: 'provider-1',
    };
    const recorded = {
      ok: true,
      result: {
        kind: 'session.open.attestation',
        status: 'recorded',
      },
    };

    expect(
      AgentRuntimeDaemonServiceSessionOpenAttestationV1Schema
        .parse(attestation),
    ).toEqual(attestation);
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.parse(recorded),
    ).toEqual(recorded);
  });

  it('admits only the exact External Session control operations', () => {
    const ref = {
      agentId: 'codex',
      sourceId: 'default',
      remoteSessionId: 'remote-session-1',
    } as const;
    const source = { kind: 'codexHome', home: 'user' } as const;
    const operations = [
      {
        kind: 'external_session.follow.open',
        requestId: 'follow-open-1',
        followId: 'follow-1',
        target: {
          kind: 'externalSession',
          ref,
          source,
        },
        cursor: 'cursor-1',
        witness,
      },
      {
        kind: 'external_session.follow.open',
        requestId: 'provider-follow-open-1',
        followId: 'provider-follow-1',
        target: {
          kind: 'providerSession',
          agentId: 'codex',
          providerSessionId: 'remote-session-1',
        },
      },
      {
        kind: 'external_session.follow.next',
        requestId: 'follow-next-1',
        followId: 'follow-1',
        acknowledgeEventId: 'event-1',
        witness,
      },
      {
        kind: 'external_session.follow.next',
        requestId: 'follow-provider-response-1',
        followId: 'follow-1',
        providerResponse: {
          providerRequestId: 'provider-request-1',
          status: 'success',
          result: {
            kind: 'validateSource',
            value: { ok: true, source },
          },
        },
      },
      {
        kind: 'external_session.follow.close',
        requestId: 'follow-close-1',
        followId: 'follow-1',
        acknowledgeEventId: 'event-2',
      },
    ] as const;

    for (const operation of operations) {
      expect(
        AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
          request(operation),
        ).success,
      ).toBe(true);
    }

    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
        request({
          ...operations[0],
          invoke: 'arbitrary',
        }),
      ).success,
    ).toBe(false);
    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
        request({
          ...operations[3],
          providerResponse: {
            ...operations[3].providerResponse,
            unexpected: true,
          },
        }),
      ).success,
    ).toBe(false);
  });

  it('carries the full canonical qualified Agent routing identity for External Session follow targets', () => {
    const agentId = `${'p'.repeat(256)}/${'a'.repeat(256)}`;
    const tooLongAgentId = `${agentId}x`;
    const externalSessionOperation = {
      kind: 'external_session.follow.open',
      requestId: 'follow-open-1',
      followId: 'follow-1',
      target: {
        kind: 'externalSession',
        ref: {
          agentId,
          sourceId: 'default',
          remoteSessionId: 'remote-session-1',
        },
        source: { kind: 'codexHome', home: 'user' },
      },
    } as const;
    const providerSessionOperation = {
      kind: 'external_session.follow.open',
      requestId: 'provider-follow-open-1',
      followId: 'provider-follow-1',
      target: {
        kind: 'providerSession',
        agentId,
        providerSessionId: 'remote-session-1',
      },
    } as const;

    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
      request(externalSessionOperation),
    ).success).toBe(true);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
      request(providerSessionOperation),
    ).success).toBe(true);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({
      ...externalSessionOperation,
      target: {
        ...externalSessionOperation.target,
        ref: {
          ...externalSessionOperation.target.ref,
          agentId: tooLongAgentId,
        },
      },
    })).success).toBe(false);
    expect(AgentRuntimeDaemonServiceRequestV1Schema.safeParse(request({
      ...providerSessionOperation,
      target: {
        ...providerSessionOperation.target,
        agentId: tooLongAgentId,
      },
    })).success).toBe(false);
  });

  it('admits only snapshot and retirement wait Voice authority operations', () => {
    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
        request({
          kind: 'voice.authority.snapshot',
          requestId: 'voice-snapshot-1',
        }),
      ).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
        request({
          kind: 'voice.authority.waitRetired',
          requestId: 'voice-retired-1',
          provider: {
            pluginId: 'happier.voice.elevenlabs',
            localId: 'conversation',
          },
          providerGeneration: 'voice-generation-1',
          witness,
        }),
      ).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(
        request({
          kind: 'voice.authority.snapshot',
          requestId: 'voice-snapshot-1',
          provider: {
            pluginId: 'happier.voice.elevenlabs',
            localId: 'conversation',
          },
        }),
      ).success,
    ).toBe(false);
  });

  it('admits strict facet results without a generic invocation envelope', () => {
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
        ok: true,
        result: {
          kind: 'voice.authority.snapshot',
          agentSourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'agent-generation-1',
            installSource: 'npm',
          },
          providers: [],
        },
      }).success,
    ).toBe(true);
    const classifiedInitialReplay = {
      ok: true,
      result: {
        kind: 'external_session.follow.event',
        followId: 'follow-classified-user-1',
        eventId: 'event-classified-user-1',
        event: {
          kind: 'data',
          phase: 'initial_replay',
          items: [{
            id: 'provider-user-1',
            localId: 'provider-fact-user-1',
            timestampMs: 1,
            kind: 'user',
            userProjection: 'source_fact',
            data: {
              role: 'user',
              content: { type: 'text', text: 'from the provider' },
            },
          }],
          fromCursor: null,
          nextCursor: 'cursor-1',
        },
      },
    } as const;
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse(
        classifiedInitialReplay,
      ).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
        ...classifiedInitialReplay,
        result: {
          ...classifiedInitialReplay.result,
          event: {
            ...classifiedInitialReplay.result.event,
            items: [{
              ...classifiedInitialReplay.result.event.items[0],
              data: {
                role: 'user',
                content: { type: 'text', text: 'from the provider' },
                providerTag: 'legacy',
              },
            }],
          },
        },
      }).success,
    ).toBe(false);
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
        ok: true,
        result: {
          kind: 'external_session.follow.event',
          followId: 'follow-1',
          eventId: 'event-1',
          event: {
            kind: 'terminated',
            reason: 'retired',
            cursor: null,
          },
        },
      }).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
        ok: true,
        result: {
          kind: 'voice.authority.snapshot',
          agentSourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'agent-generation-1',
            installSource: 'npm',
          },
          providers: [],
          invoke: 'arbitrary',
        },
      }).success,
    ).toBe(false);

    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
        ok: true,
        result: {
          kind: 'external_session.follow.provider_request',
          followId: 'follow-1',
          providerRequestId: 'provider-request-1',
          request: {
            kind: 'validateSource',
            source: { kind: 'codexHome', home: 'user' },
          },
        },
      }).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
        ok: true,
        result: {
          kind: 'external_session.follow.provider_request',
          followId: 'follow-1',
          providerRequestId: 'provider-request-1',
          request: {
            kind: 'validateSource',
            source: { kind: 'codexHome', home: 'user' },
          },
          invoke: 'arbitrary',
        },
      }).success,
    ).toBe(false);
  });

  it('validates External Session state updates against their canonical field values', () => {
    const response = {
      v: 1,
      context: {
        token: 'A'.repeat(43),
        sessionId: 'session-1',
      },
      operation: {
        kind: 'external_session.follow.next',
        requestId: 'follow-provider-response-1',
        followId: 'follow-1',
        providerResponse: {
          providerRequestId: 'provider-request-1',
          status: 'success',
          result: {
            kind: 'resolveLinkIdentity',
            value: {
              remoteSessionId: 'remote-session-1',
              source: { kind: 'codexHome', home: 'user' },
              sessionStateUpdates: [{
                fieldId: 'identity.providerSessionId',
                value: 'provider-session-1',
              }],
            },
          },
        },
      },
    } as const;

    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse(response)
        .success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonServiceRequestV1Schema.safeParse({
        ...response,
        operation: {
          ...response.operation,
          providerResponse: {
            ...response.operation.providerResponse,
            result: {
              ...response.operation.providerResponse.result,
              value: {
                ...response.operation.providerResponse.result.value,
                sessionStateUpdates: [{
                  fieldId: 'identity.providerSessionId',
                  value: { unexpected: true },
                }],
              },
            },
          },
        },
      }).success,
    ).toBe(false);
  });

  it('requires canonical External Session transcript identities and source timestamps', () => {
    const response = {
      ok: true,
      result: {
        kind: 'external_session.follow.event',
        followId: 'follow-canonical-item-1',
        eventId: 'event-canonical-item-1',
        event: {
          kind: 'data',
          items: [{
            id: 'provider-user-1',
            localId: 'provider-fact-user-1',
            timestampMs: 1,
            kind: 'user',
            userProjection: 'source_fact',
            data: {
              role: 'user',
              content: { type: 'text', text: 'from the provider' },
            },
          }],
          fromCursor: null,
          nextCursor: 'cursor-1',
        },
      },
    } as const;

    expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse(response).success)
      .toBe(true);
    expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
      ...response,
      result: {
        ...response.result,
        event: {
          ...response.result.event,
          items: [{
            ...response.result.event.items[0],
            id: ' provider-user-1 ',
          }],
        },
      },
    }).success).toBe(false);
    expect(AgentRuntimeDaemonServiceResponseV1Schema.safeParse({
      ...response,
      result: {
        ...response.result,
        event: {
          ...response.result.event,
          items: [{
            ...response.result.event.items[0],
            timestampMs: 1.5,
          }],
        },
      },
    }).success).toBe(false);
  });
});
