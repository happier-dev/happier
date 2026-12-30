import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/configuration', () => ({
  configuration: { serverUrl: 'http://example.test', apiServerUrl: 'http://example.test',
    settingsFile: '/nonexistent/settings.json', readHomeClientCertificateForUrl: () => undefined, organizationPolicy: { status: 'absent' } },
}))

vi.mock('@/ui/logger', () => ({
  logger: { debug: vi.fn() },
}))

import axios, { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { encodeBase64, encrypt } from '@/api/encryption'

import { HttpStatusError, isAuthenticationError } from '@/api/client/httpStatusError'
import { logger } from '@/ui/logger'
import { buildAcpAgentMessageEnvelope } from './acpMessageEnvelope'
import { createAcpToolIdentity } from '@happier-dev/agent-session-host/acpToolIdentity'
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1'
import { createRuntimeTranscriptProjector } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent'
import { getSessionCommittedTranscriptLocalIds } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline'
import {
  fetchCommittedTranscriptLocalIdBaseline,
  fetchEarliestCommittedUserMessageLocalId,
  fetchLatestUserPermissionIntentFromEncryptedTranscript,
  fetchRecentTranscriptTextItemsForAcpImportFromServer,
  hasCommittedUserMessageAfterMs,
} from './transcriptQueries'

const queryParams = {
  token: 't',
  sessionId: 's1',
  encryptionKey: new Uint8Array(32),
  encryptionVariant: 'dataKey' as const,
  encryptionMode: 'e2ee' as const,
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(logger.debug).mockReset()
})

describe('transcriptQueries (plaintext envelopes)', () => {
  it.each(['plain', 'e2ee'] as const)('reads one earliest user identity from a %s Session without paging its history', async encryptionMode => {
    const payload = { role: 'user', content: { type: 'text', text: 'first prompt' } };
    const row = SessionMessageV1Schema.parse({ id: 'first', seq: 2, createdAt: 1, localId: 'first-prompt',
      sidechainId: null, messageRole: 'user',
      content: encryptionMode === 'plain' ? { t: 'plain', v: payload }
        : { t: 'encrypted', c: encodeBase64(encrypt(queryParams.encryptionKey, queryParams.encryptionVariant, payload)) },
    });
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const query = new URL(String(url)).searchParams;
      expect(Object.fromEntries(query)).toMatchObject({ scope: 'main', role: 'user', afterSeq: '0', limit: '1' });
      return { status: 200, data: { messages: [row], hasMore: true, nextAfterSeq: 2, nextBeforeSeq: null } } as AxiosResponse;
    });
    await expect(fetchEarliestCommittedUserMessageLocalId(encryptionMode === 'plain'
      ? { token: 't', sessionId: 's1', encryptionMode } : queryParams)).resolves.toBe('first-prompt');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each(['plain', 'e2ee'] as const)('retains consumed source facts from every transcript scope in a cold %s identity baseline', async encryptionMode => {
    const marker = buildAcpAgentMessageEnvelope({ provider: 'claude',
      body: { type: 'output', data: { type: 'progress', marker: 'source_fact_consumed', reason: 'host_prompt_echo' } },
      meta: { happier: { kind: 'source_fact_consumed.v1' } },
    })
    const rows = [null, 'child-run'].map((sidechainId, index) => SessionMessageV1Schema.parse({
      id: `marker-${index}`, seq: index + 1, localId: `native-user-${index}`, sidechainId, messageRole: 'unknown', createdAt: 100,
      content: encryptionMode === 'plain' ? { t: 'plain', v: marker }
        : { t: 'encrypted', c: encodeBase64(encrypt(queryParams.encryptionKey, queryParams.encryptionVariant, marker)) },
    }))
    // Home HTTP is the boundary. Honor its role/scope filters so an incomplete
    // reader request cannot accidentally receive the very markers it excluded.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const query = new URL(String(url)).searchParams
      const roles = query.get('roles')?.split(',')
      return { status: 200, data: { messages: rows.filter(row =>
        (!roles || roles.includes(row.messageRole!)) && (query.get('scope') === 'all' || row.sidechainId === null)),
        hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
      } } as AxiosResponse
    })
    const result = await fetchCommittedTranscriptLocalIdBaseline(encryptionMode === 'plain'
      ? { token: 't', sessionId: 's1', encryptionMode } : queryParams)
    expect(result).toEqual({ complete: true, localIds: new Set(['native-user-0', 'native-user-1']) })
  })

  it.each(['plain', 'e2ee'] as const)('recognises a stored live tool row under the identity its source replays in a cold %s baseline', async encryptionMode => {
    const live = { sessionId: 's1', turnId: 'host-turn', toolCallId: 'list-files' };
    const replay = { sessionId: 's1', turnId: 'list-files', toolCallId: 'list-files' };
    const rows = [null, 'child-run'].map((sidechainId, index) => {
      const localId = createAcpToolIdentity({ ...live, sidechainId }).callLocalId;
      const payload = buildAcpAgentMessageEnvelope({ provider: 'claude', body: { type: 'tool-call', callId: 'list-files',
        name: 'Bash', input: {}, id: localId, ...(sidechainId ? { sidechainId } : {}) } });
      return SessionMessageV1Schema.parse({ id: `tool-${index}`, seq: index + 1, localId, sidechainId, messageRole: 'event', createdAt: 100,
        content: encryptionMode === 'plain' ? { t: 'plain', v: payload }
          : { t: 'encrypted', c: encodeBase64(encrypt(queryParams.encryptionKey, queryParams.encryptionVariant, payload)) } });
    });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
      messages: rows, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    } } as AxiosResponse);
    const { localIds } = await fetchCommittedTranscriptLocalIdBaseline(encryptionMode === 'plain'
      ? { token: 't', sessionId: 's1', encryptionMode } : queryParams);
    for (const sidechainId of [null, 'child-run']) {
      const identity = createAcpToolIdentity({ ...replay, sidechainId });
      expect(localIds.has(identity.callLocalId)).toBe(true);
      expect(localIds.has(identity.resultLocalId)).toBe(false);
    }
  });

  it.each(['plain', 'e2ee'] as const)('lets late tool results revise their original rows in a %s Session', async encryptionMode => {
    const identity = (toolCallId: string, turnId: string | null) =>
      createAcpToolIdentity({ sessionId: 's1', turnId, sidechainId: null, toolCallId }).resultLocalId;
    const resultRow = (toolCallId: string, output: unknown, seq: number, turnId: string | null = null, isError?: boolean) => {
      const localId = identity(toolCallId, turnId);
      const payload = buildAcpAgentMessageEnvelope({ provider: 'opencode', body: { type: 'tool-result', callId: toolCallId, output, id: localId, isError } });
      return SessionMessageV1Schema.parse({ id: `row-${seq}`, seq, localId, sidechainId: null, messageRole: 'event', createdAt: 500, sourceCreatedAt: 100 + seq,
        content: encryptionMode === 'plain' ? { t: 'plain', v: payload }
          : { t: 'encrypted', c: encodeBase64(encrypt(queryParams.encryptionKey, queryParams.encryptionVariant, payload)) } });
    };
    const source = { protocol: 'native', agent: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
    const shellOutput = {
      metadata: { shellID: 'sh_native', status: 'running' },
      _happier: { v: 3, ...source, rawToolName: 'shell', canonicalToolName: 'Bash' },
    };
    const restart = { errorCode: 'opencode_background_shell_restarted' };
    const oldShell = resultRow('shell', shellOutput, 3, 'previous-turn');
    const otherLaunch = resultRow('other-shell', { metadata: shellOutput.metadata }, 4, 'previous-turn');
    const settledShell = resultRow('settled', {
      ...restart, _happier: { v: 3, ...source, rawToolName: 'unknown', canonicalToolName: 'Unknown' },
    }, 5, 'previous-turn', true);
    const provisional = resultRow('bash', {
      status: 'failed', error: 'The turn ended before a tool result was received. The operation may have taken effect.',
    }, 6, 'previous-turn', true);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
      messages: [
        resultRow('open', { status: 'async_launched', output: 'launched' }, 1),
        resultRow('answered', { status: 'completed', output: 'Done' }, 2),
        oldShell, otherLaunch, settledShell, provisional,
      ],
      hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    } } as AxiosResponse);
    const enqueueAgentMessageCommitted = vi.fn(async (..._args: unknown[]) => ({ persisted: true, delivered: true }));
    const session = { sessionId: 's1', enqueueAgentMessageCommitted } as unknown as Parameters<ReturnType<typeof createRuntimeTranscriptProjector>>[0]['session'];
    await fetchCommittedTranscriptLocalIdBaseline({
      ...(encryptionMode === 'plain' ? { token: 't', sessionId: 's1', encryptionMode } : queryParams),
      localIds: getSessionCommittedTranscriptLocalIds(session),
    });
    const project = createRuntimeTranscriptProjector();
    const publish = (provider: 'opencode' | 'claude', toolCallId: string, output: Record<string, string>, isError: boolean, emittedAtMs: number) =>
      project({ session, provider, ...(provider === 'opencode' ? { toolNormalizationSource: source } : {}), event: {
        kind: 'tool-result', sessionId: 's1', toolCallId, sequence: 1, emittedAtMs, output, isError,
      } });

    const lateResult = { status: 'completed', output: 'Command output' };
    const childResult = { status: 'completed', output: 'Child words' };
    await publish('opencode', 'answered', { status: 'completed', output: 'Done' }, false, 900);
    await publish('opencode', 'open', childResult, false, 900);
    await publish('opencode', 'open', childResult, false, 901);
    await publish('opencode', 'shell', restart, true, 902);
    await publish('opencode', 'shell', restart, true, 903);
    await publish('opencode', 'settled', restart, true, 904);
    await publish('opencode', 'settled', lateResult, false, 905);
    await publish('opencode', 'settled', lateResult, false, 905);
    await publish('claude', 'bash', lateResult, false, 906);
    await publish('opencode', 'other-shell', restart, true, 907);

    // Home takes a second write of one row as a revision only when it keeps the row's creation time.
    expect(enqueueAgentMessageCommitted.mock.calls.map(([, body, opts]) => [body, opts])).toEqual([
      [expect.objectContaining({ callId: 'open', output: childResult }), expect.objectContaining({ createdAt: 101, updatedAt: 900 })],
      [expect.objectContaining({ callId: 'shell', output: restart }), expect.objectContaining({ localId: oldShell.localId, createdAt: 103 })],
      [expect.objectContaining({ callId: 'shell', output: restart }), expect.objectContaining({ localId: oldShell.localId, createdAt: 103 })],
      [expect.objectContaining({ callId: 'settled', output: restart }), expect.objectContaining({ localId: settledShell.localId, createdAt: 105 })],
      [expect.objectContaining({ callId: 'settled', output: lateResult }), expect.objectContaining({ localId: settledShell.localId, createdAt: 105 })],
      [expect.objectContaining({ callId: 'bash', output: lateResult }), expect.objectContaining({ localId: provisional.localId, createdAt: 106 })],
      [expect.objectContaining({ callId: 'other-shell', output: restart }),
        expect.objectContaining({ localId: identity('other-shell', null), createdAt: 907 })],
    ]);
  });

  it.each(['plain', 'e2ee'] as const)('observes persisted holder byte coverage with its Home sequence in a %s Session', async encryptionMode => {
    const coverage = { v: 1, ranges: [{ holderInstanceId: 'holder-1',
      start: { sequence: 41, byteOffset: 332 }, end: { sequence: 42, byteOffset: 12 },
    }] };
    const meta = { happierHolderReplayV1: coverage };
    const payload = { role: 'agent', content: { type: 'acp', data: { type: 'message', message: 'tail' } }, meta };
    const row = SessionMessageV1Schema.parse({
      id: 'agent-tail', seq: 73, localId: 'tail', sidechainId: null, messageRole: 'agent', createdAt: 100,
      content: encryptionMode === 'plain' ? { t: 'plain', v: payload }
        : { t: 'encrypted', c: encodeBase64(encrypt(queryParams.encryptionKey, queryParams.encryptionVariant, payload)) },
    });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
      messages: [row], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    } } as AxiosResponse);
    const observed: Array<{ meta: unknown; seq: unknown }> = [];
    await fetchCommittedTranscriptLocalIdBaseline({
      ...(encryptionMode === 'plain' ? { token: 't', sessionId: 's1', encryptionMode } : queryParams),
      observeCommittedMeta: (meta, seq) => observed.push({ meta, seq }),
    });
    expect(observed).toEqual([{ meta, seq: 73 }]);
  });

  it.each(['legacy', 'dataKey'] as const)('preserves authenticated %s text and permission intent', async (encryptionVariant) => {
    const payload = { role: 'user', content: { type: 'text', text: 'authenticated request' }, meta: { permissionMode: 'yolo' } }
    vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: { messages: [{ createdAt: 123, content: { t: 'encrypted', c: encodeBase64(encrypt(queryParams.encryptionKey, encryptionVariant, payload)) } }] },
    } as AxiosResponse)
    await expect(fetchRecentTranscriptTextItemsForAcpImportFromServer({ ...queryParams, encryptionVariant })).resolves.toEqual([
      { role: 'user', text: 'authenticated request' },
    ])
    await expect(fetchLatestUserPermissionIntentFromEncryptedTranscript({ ...queryParams, encryptionVariant })).resolves.toEqual({ intent: 'yolo', updatedAt: 123 })
  })

  it.each([
    { encryptionMode: 'e2ee' as const, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'do not disclose' }, meta: { permissionMode: 'yolo' } } } },
    { encryptionMode: 'plain' as const, content: { t: 'encrypted', c: 'unavailable' } },
    { encryptionMode: 'e2ee' as const, content: { t: 'encrypted', c: 'unavailable' } },
  ])('rejects unreadable $encryptionMode content instead of empty import or default permission intent', async ({ encryptionMode, content }) => {
    vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: { messages: [{ createdAt: 123, content }] },
    } as AxiosResponse)
    const params = encryptionMode === 'plain'
      ? { token: 't', sessionId: 's1', encryptionMode }
      : queryParams
    await expect(fetchRecentTranscriptTextItemsForAcpImportFromServer(params)).rejects.toMatchObject({
      code: 'session_transcript_stored_content_unavailable',
    })
    await expect(fetchLatestUserPermissionIntentFromEncryptedTranscript(params)).rejects.toMatchObject({
      code: 'session_transcript_stored_content_unavailable',
    })
  })

  it('resolves permission intent from plaintext transcript messages on a plaintext session', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        messages: [
          {
            createdAt: 123,
            content: {
              t: 'plain',
              v: {
                role: 'user',
                content: { type: 'text', text: 'hello' },
                meta: { permissionMode: 'yolo' },
              },
            },
          },
        ],
      },
    } as any)

    const res = await fetchLatestUserPermissionIntentFromEncryptedTranscript({
      token: 't',
      sessionId: 's1',
      encryptionMode: 'plain',
    })

    expect(res).toEqual({ intent: 'yolo', updatedAt: 123 })
  })

  it('ignores permission intent metadata on non-text plaintext user rows', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        messages: [
          {
            createdAt: 123,
            content: {
              t: 'plain',
              v: {
                role: 'user',
                content: { type: 'tool-result', text: 'not a user command' },
                meta: { permissionMode: 'yolo' },
              },
            },
          },
        ],
      },
    } as any)

    await expect(fetchLatestUserPermissionIntentFromEncryptedTranscript({ token: 't', sessionId: 's1', encryptionMode: 'plain' })).resolves.toBeNull()
  })

  it('prefilters ACP import transcript text to user and agent rows on the server', async () => {
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: { messages: [] },
    } as any)

    await fetchRecentTranscriptTextItemsForAcpImportFromServer(queryParams)

    expect(getSpy.mock.calls[0]?.[1]?.params).toEqual({
      limit: 150,
      roles: 'user,agent',
    })
  })

  it('uses canonical semantic extraction for Codex assistant text during ACP import', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        messages: [
          {
            createdAt: 100,
            content: {
              t: 'plain',
              v: {
                role: 'agent',
                content: { type: 'codex', data: { type: 'message', message: 'codex reply' } },
              },
            },
          },
        ],
      },
    } as any)

    await expect(fetchRecentTranscriptTextItemsForAcpImportFromServer({ token: 't', sessionId: 's1', encryptionMode: 'plain' })).resolves.toEqual([
      { role: 'agent', text: 'codex reply' },
    ])
  })

  it('excludes Voice and malformed provenance from ACP import while preserving legacy and explicit Agent text', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        messages: [
          {
            createdAt: 400,
            content: {
              t: 'plain',
              v: {
                role: 'agent',
                content: { type: 'text', text: 'malformed provenance reply' },
                meta: {
                  happier: {
                    kind: 'conversation_turn.v1',
                    payload: { v: 1 },
                    conversationTurnOriginV1: {
                      v: 1,
                      channel: 'realtime_conversation',
                      modality: 'text',
                    },
                  },
                },
              },
            },
          },
          {
            createdAt: 300,
            content: {
              t: 'plain',
              v: {
                role: 'user',
                content: { type: 'text', text: 'spoken question' },
                meta: {
                  happier: {
                    kind: 'conversation_turn.v1',
                    payload: { v: 1 },
                    conversationTurnOriginV1: {
                      v: 1,
                      channel: 'realtime_conversation',
                      modality: 'voice',
                    },
                  },
                },
              },
            },
          },
          {
            createdAt: 200,
            content: {
              t: 'plain',
              v: {
                role: 'agent',
                content: { type: 'text', text: 'explicit Agent reply' },
                meta: {
                  happier: {
                    kind: 'conversation_turn.v1',
                    payload: { v: 1 },
                    conversationTurnOriginV1: {
                      v: 1,
                      channel: 'agent_thread',
                      modality: 'text',
                    },
                  },
                },
              },
            },
          },
          {
            createdAt: 100,
            content: {
              t: 'plain',
              v: {
                role: 'user',
                content: { type: 'text', text: 'legacy coding request' },
              },
            },
          },
        ],
      },
    } as AxiosResponse)

    await expect(fetchRecentTranscriptTextItemsForAcpImportFromServer({ token: 't', sessionId: 's1', encryptionMode: 'plain' })).resolves.toEqual([
      { role: 'user', text: 'legacy coding request' },
      { role: 'agent', text: 'explicit Agent reply' },
    ])
  })

  it('prefilters permission intent scans to user rows on the server', async () => {
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: { messages: [] },
    } as any)

    await fetchLatestUserPermissionIntentFromEncryptedTranscript(queryParams)

    expect(getSpy.mock.calls[0]?.[1]?.params).toEqual({
      limit: 200,
      role: 'user',
    })
  })

  it('detects committed user messages after a recovery failure timestamp', async () => {
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        messages: [
          { createdAt: 101, content: { t: 'encrypted', c: 'c101' } },
          { createdAt: 99, content: { t: 'encrypted', c: 'c99' } },
        ],
      },
    } as any)

    await expect(hasCommittedUserMessageAfterMs({
      token: 't',
      sessionId: 's1',
      failureAtMs: 100,
    })).resolves.toBe(true)

    expect(getSpy.mock.calls[0]?.[1]?.params).toEqual({
      limit: 25,
      role: 'user',
    })
  })

  it('does not treat older user messages as continuation suppression evidence', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        messages: [
          { createdAt: 100, content: { t: 'encrypted', c: 'c100' } },
          { createdAt: 99, content: { t: 'encrypted', c: 'c99' } },
        ],
      },
    } as any)

    await expect(hasCommittedUserMessageAfterMs({
      token: 't',
      sessionId: 's1',
      failureAtMs: 100,
    })).resolves.toBe(false)
  })

  it.each(['ECONNABORTED', 'ECONNREFUSED'])('propagates %s from the ACP import transcript read', async code => {
    const error = new AxiosError('Transcript request failed', code)
    vi.spyOn(axios, 'get').mockRejectedValueOnce(error)

    await expect(fetchRecentTranscriptTextItemsForAcpImportFromServer(queryParams)).rejects.toBe(error)
  })

  it('redacts continuation transcript fetch diagnostics', async () => {
    const error = new AxiosError(
      'Request failed with Authorization: Bearer MESSAGE_SECRET',
      'ERR_BAD_RESPONSE',
      {
        method: 'get',
        url: 'http://example.test/v1/sessions/s1/messages?token=QUERY_SECRET',
        headers: new AxiosHeaders({ Authorization: 'Bearer HEADER_SECRET' }),
        data: { access_token: 'BODY_SECRET' },
      } satisfies InternalAxiosRequestConfig,
    )
    vi.spyOn(axios, 'get').mockRejectedValueOnce(error)

    await expect(hasCommittedUserMessageAfterMs({
      token: 't',
      sessionId: 's1',
      failureAtMs: 100,
    })).rejects.toBe(error)

    const diagnostic = JSON.stringify(vi.mocked(logger.debug).mock.calls.at(-1)?.[1])
    expect(diagnostic).toContain('http://example.test/v1/sessions/s1/messages')
    expect(diagnostic).not.toContain('MESSAGE_SECRET')
    expect(diagnostic).not.toContain('QUERY_SECRET')
    expect(diagnostic).not.toContain('HEADER_SECRET')
    expect(diagnostic).not.toContain('BODY_SECRET')
  })

  it('keeps non-auth permission intent fetch failures null', async () => {
    vi.spyOn(axios, 'get').mockRejectedValueOnce(new Error('temporary server failure'))

    await expect(fetchLatestUserPermissionIntentFromEncryptedTranscript(queryParams)).resolves.toBeNull()
  })

  it('does not convert malformed authoritative transcript content into empty semantic results', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: {
        messages: [
          {
            createdAt: 100,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'valid' } } },
          },
          { createdAt: 101, content: { t: 'future', value: 'unreadable' } },
        ],
      },
    } as any)

    await expect(fetchRecentTranscriptTextItemsForAcpImportFromServer(queryParams)).rejects.toMatchObject({
      code: 'session_transcript_stored_content_unavailable',
    })
    await expect(fetchLatestUserPermissionIntentFromEncryptedTranscript(queryParams)).rejects.toMatchObject({
      code: 'session_transcript_stored_content_unavailable',
    })
  })
})
