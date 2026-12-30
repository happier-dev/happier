import { beforeEach, describe, expect, it } from 'vitest';

import type { Message } from "@happier-dev/session-core/messages";
import { CONVERSATION_TURN_ORIGIN_META_FIELD_V1, REALTIME_CONVERSATION_VOICE_TURN_ORIGIN_V1 } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { buildVoiceInitialContext, resolveVoiceInitialContext } from './buildVoiceInitialContext';

function createSession(summaryText: string): Session {
  return createSessionFixture({
    id: 's1',
    serverId: getActiveServerSnapshot().serverId,
    seq: 0,
    createdAt: 0,
    updatedAt: 0,
    active: true,
    activeAt: 0,
    encryptionMode: 'plain',
    metadata: {
      path: '/tmp/project',
      host: 'localhost',
      summary: { text: summaryText, updatedAt: 0 },
    },
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    thinking: false,
    thinkingAt: 0,
    presence: 'online',
  });
}

function createUserMessage(text: string): Extract<Message, { kind: 'user-text' }> {
  return {
    kind: 'user-text',
    id: 'm1',
    localId: null,
    createdAt: 1,
    text,
  };
}

describe('buildVoiceInitialContext', () => {
  it('does not borrow an active Home transcript for a qualified target on another Home', () => {
    storage.setState((state) => ({
      ...state,
      sessionListRowsByServerId: {
        'other-home': { s1: { ...createSession('Other Home summary'), metadata: { summaryText: 'Other Home summary' } } },
      },
      ordinarySessionListMembershipByServerId: {
        'other-home': ['s1'],
      },
    }) as never);
    const result = resolveVoiceInitialContext('s1', { targetSessionAddress: { serverId: 'other-home', sessionId: 's1' } });
    expect(result).toMatchObject({ kind: 'session', sessionAddress: { serverId: 'other-home', sessionId: 's1' } });
    expect(result.initialContext).not.toContain('Other Home summary');
    expect(result.initialContext).not.toContain('Recent context');
  });
  beforeEach(() => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...settingsDefaults,
        voice: {
          ...settingsDefaults.voice,
          ui: {
            ...settingsDefaults.voice.ui,
            updates: {
              ...settingsDefaults.voice.ui.updates,
              activeSession: 'snippets',
              otherSessions: 'activity',
            },
          },
        },
      },
      sessions: { s1: createSession('Summary visible only for tracked sessions') },
      sessionMessages: { s1: { messages: [createUserMessage('Recent context')] } },
      sessionListRowsByServerId: {},
      ordinarySessionListMembershipByServerId: {},
      sessionListIndexByServerId: {},
      concurrentSessionListCacheByServerId: {},
    }));
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([]);
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress(null);
    useVoiceTargetStore.getState().setLastFocusedSessionAddress(null);
  });

  it('resolves current-UI-only, targetless, missing, and scoped session startup outcomes canonically', () => {
    expect(resolveVoiceInitialContext('s1', { scope: 'current_ui_only' })).toEqual({
      kind: 'current_ui_only',
      initialContext: '',
    });

    expect(resolveVoiceInitialContext('', { scope: 'session_context' })).toEqual({
      kind: 'targetless',
      initialContext: expect.stringContaining('<session_context>none</session_context>'),
    });
    expect(buildVoiceInitialContext('')).toContain('<session_context>none</session_context>');

    // A call from the top bar has no Session of its own; that is no missing Session.
    expect(resolveVoiceInitialContext(VOICE_AGENT_GLOBAL_SESSION_ID, { scope: 'session_context' }))
      .toEqual(resolveVoiceInitialContext('', { scope: 'session_context' }));

    // Such a call starts with what "this" means and how to learn it, as far as the person shares the screen.
    for (const [currentUiContextMode, says] of [['automatic', /CURRENT UI CONTEXT/], ['on_demand', /readCurrentUiContext/], ['off', /cannot see/]] as const) {
      storage.setState(state => ({ ...state, settings: { ...state.settings, voice: { ...state.settings.voice,
        privacy: { ...state.settings.voice.privacy, currentUiContextMode } } } }));
      const start = buildVoiceInitialContext('');
      expect(start).toMatch(says);
      expect(start.includes('readCurrentUiContext')).toBe(currentUiContextMode !== 'off');
    }

    expect(resolveVoiceInitialContext('missing_session', { scope: 'session_context' })).toEqual({
      kind: 'missing_session',
      sessionId: 'missing_session',
      initialContext: expect.stringContaining('<session_not_found>true</session_not_found>'),
    });
    expect(buildVoiceInitialContext('missing_session')).toContain('<session_not_found>true</session_not_found>');

    const scoped = resolveVoiceInitialContext('s1', { scope: 'session_context' });
    expect(scoped).toEqual({
      kind: 'session',
      sessionId: 's1',
      sessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
      initialContext: expect.stringContaining('THIS IS AN ACTIVE SESSION:'),
    });
  });

  it('respects other-session policy without current-target or Include-in-Voice evidence', () => {
    const out = buildVoiceInitialContext('s1');

    expect(out).toContain('THIS IS AN ACTIVE SESSION:');
    expect(out).toContain('# Session:');
    expect(out).not.toContain('# Session: Summary visible only for tracked sessions');
    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).not.toContain('# Session ID: s1');
    expect(out).not.toContain('## Session Summary');
    expect(out).not.toContain('Recent messages in session');
    expect(out).not.toContain('Recent context');
  });

  it('includes recent messages without the Session title for the qualified current target', () => {
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' });

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('## Session Summary');
    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).toContain('## Recent Messages');
    expect(out).toContain('Recent messages in');
    expect(out).toContain('Recent context');
  });

  it('includes recent messages without the target Session title when Global Voice starts with a target', () => {
    const out = buildVoiceInitialContext(VOICE_AGENT_GLOBAL_SESSION_ID, {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).toContain('THIS IS THE CURRENT TARGET SESSION:');
    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).toContain('## Recent Messages');
    expect(out).toContain('Recent messages in');
    expect(out).toContain('Recent context');
  });

  it('counts loaded coding messages after excluding Voice turns from the recent context', () => {
    const targetSessionAddress = { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' };
    const codingAnswer: Message = { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'Coding answer' };
    const voiceTurn: Message = {
      ...createUserMessage('Voice turn'),
      id: 'm3',
      createdAt: 3,
      meta: { happier: {
        kind: 'conversation_turn.v1', payload: { v: 1 },
        [CONVERSATION_TURN_ORIGIN_META_FIELD_V1]: REALTIME_CONVERSATION_VOICE_TURN_ORIGIN_V1,
      } },
    };
    storage.setState(state => ({
      ...state,
      settings: { ...state.settings, voice: { ...state.settings.voice,
        privacy: { ...state.settings.voice.privacy, recentMessagesCount: 1 },
      } },
      sessionMessages: { s1: { ...state.sessionMessages.s1,
        messages: [createUserMessage('Older coding question'), codingAnswer, voiceTurn],
      } },
    }));

    const context = buildVoiceInitialContext(VOICE_AGENT_GLOBAL_SESSION_ID, { targetSessionAddress });
    expect(context).toContain('Coding answer');
    expect(context).not.toContain('Older coding question');
    expect(context).not.toContain('Voice turn');
  });

  it('does not let a retained live-context cache elevate initial disclosure', () => {
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' }]);

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).not.toContain('Recent context');
  });

  it('includes a background session through its synchronized Include-in-Voice projection', () => {
    const session: Session = {
      ...createSession('Followed session summary'),
      viewer: {
        latestFailureSeq: null,
        readState: { state: 'not_started' },
        relevance: { relevant: true, reasons: ['followed_by_me'] },
        attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
        follow: { follows: true, notificationLevel: 'none', includeInVoice: true },
        notification: { level: 'none', source: 'preference' },
      },
    };
    storage.setState((state) => ({ ...state, sessions: { ...state.sessions, s1: session } }));

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('Followed session summary');
    expect(out).toContain('Recent context');
  });

  it('does not borrow current-target authority from the same session id on another Home', () => {
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: 'other-home', sessionId: 's1' });

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).not.toContain('Recent context');
  });

  it('keeps content opt-outs effective for an explicitly selected current target', () => {
    storage.setState((state) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          privacy: {
            ...state.settings.voice.privacy,
            shareSessionSummary: false,
            shareRecentMessages: false,
          },
        },
      },
    }));

    const out = buildVoiceInitialContext('s1', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).not.toContain('Recent context');
  });

  it.each(['', 'missing_session', 's1'])('says from the start what the person does not share and where to change it (%j)', sessionId => {
    expect(buildVoiceInitialContext(sessionId)).not.toContain('Privacy & data');
    storage.setState((state) => ({ ...state, settings: { ...state.settings, voice: { ...state.settings.voice,
      privacy: { ...state.settings.voice.privacy, shareRecentMessages: false } } } }));
    const out = buildVoiceInitialContext(sessionId);
    expect(out).toContain('"Share recent messages"');
    expect(out).not.toContain('"Share session summary"');
    expect(out).toContain('Settings, Voice, Privacy & data');
  });

  it('says from the start that the computers are not shared, since the call then has no way to list them', () => {
    expect(buildVoiceInitialContext('')).not.toContain('"Share device inventory"');
    storage.setState((state) => ({ ...state, settings: { ...state.settings, voice: { ...state.settings.voice,
      privacy: { ...state.settings.voice.privacy, shareDeviceInventory: false } } } }));
    expect(buildVoiceInitialContext('')).toContain('Turned off for Voice: "Share device inventory".');
  });

  it('keeps a missing explicit target from authorizing fallback-session disclosure', () => {
    const out = buildVoiceInitialContext('s1', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 'missing_target' },
    });

    expect(out).not.toContain('Summary visible only for tracked sessions');
    expect(out).not.toContain('Recent context');
  });

  it('omits the Session title from both the visible lookup and raw metadata', () => {
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        s1: {
          ...createSession('Raw session summary'),
          metadata: {
            ...createSession('Raw session summary').metadata,
            path: '/Users/alice/project-alpha',
          },
        },
      },
      sessionListRowsByServerId: {
        [getActiveServerSnapshot().serverId]: {
          s1: {
            id: 's1',
            updatedAt: 99,
            // The canonical row is the projection Voice formats, so it carries its own
            // content-availability evidence rather than inheriting the raw session's.
            encryptionMode: 'plain',
            metadata: {
              summaryText: 'Lookup session summary',
              path: '/Users/alice/project-alpha',
            },
          },
        },
      },
      ordinarySessionListMembershipByServerId: {
        [getActiveServerSnapshot().serverId]: ['s1'],
      },
      sessionListIndexByServerId: {
        [getActiveServerSnapshot().serverId]: [
          {
            type: 'session',
            sessionId: 's1',
            serverId: getActiveServerSnapshot().serverId,
            serverName: 'Active',
          },
        ],
      },
    }));
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' });

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('Lookup session summary');
    expect(out).not.toContain('Raw session summary');
  });

  it('qualifies an explicit target session during initial bootstrap without a live-context cache', () => {
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        hidden_voice: {
          ...createSession('Hidden voice session summary'),
          id: 'hidden_voice',
          metadata: {
            ...createSession('Hidden voice session summary').metadata,
            path: '/tmp/voice',
          },
        },
        s1: createSession('Target session summary'),
      },
      sessionMessages: {
        hidden_voice: { messages: [createUserMessage('Hidden transcript')] },
        s1: {
          messageIdsOldestFirst: ['m1'],
          messagesById: { m1: createUserMessage('Target transcript') },
          messagesMap: { m1: createUserMessage('Target transcript') },
        },
      },
      sessionListIndexByServerId: {},
      concurrentSessionListCacheByServerId: {},
    }));
    const out = buildVoiceInitialContext('hidden_voice', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).toContain('THIS IS THE CURRENT TARGET SESSION:');
    expect(out).toContain('# Session: the current session');
    expect(out).not.toContain('## Session Summary');
    expect(out).not.toContain('# Session ID: s1');
    expect(out).not.toContain('Target session summary');
    expect(out).toContain('Target transcript');
    expect(out).not.toContain('Hidden voice session summary');
    expect(out).not.toContain('Hidden transcript');
  });

  it('includes already-pending user-action requests from the current target session', () => {
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        hidden_voice: {
          ...createSession('Hidden voice session summary'),
          id: 'hidden_voice',
          metadata: {
            ...createSession('Hidden voice session summary').metadata,
            path: '/tmp/voice',
          },
        },
        s1: {
          ...createSession('Target session summary'),
          agentState: {
            requests: {
              req_question: {
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: {
                  questions: [
                    {
                      header: 'What',
                      question: 'What do you want me to work on in this repo?',
                      options: [
                        { label: 'Implement a feature', description: 'Build new functionality' },
                        { label: 'Review code changes', description: 'Inspect a diff' },
                      ],
                    },
                  ],
                },
                createdAt: 1,
              },
            },
            completedRequests: {},
          },
        },
      },
      sessionMessages: {
        hidden_voice: { messages: [createUserMessage('Hidden transcript')] },
        s1: { messages: [createUserMessage('Target transcript')] },
      },
    }));
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' }]);

    const out = buildVoiceInitialContext('hidden_voice', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).toContain('## Pending Requests');
    expect(out).toContain('Coding assistant needs user input to continue');
    expect(out).not.toContain('(session s1)');
    expect(out).toContain('What do you want me to work on in this repo?');
    expect(out).toContain('Reply with answerUserActionRequest');
  });

  it.each([true, false])('includes pending permission guidance from the current preference when agentState is missing (enabled=%s)', (canApproveRequests) => {
    storage.setState(state => ({ settings: { ...state.settings, voice: { ...state.settings.voice, canApproveRequests } } }));
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        hidden_voice: {
          ...createSession('Hidden voice session summary'),
          id: 'hidden_voice',
          metadata: {
            ...createSession('Hidden voice session summary').metadata,
            path: '/tmp/voice',
          },
        },
        s1: {
          ...createSession('Target session summary'),
          agentState: null,
        },
      },
      sessionMessages: {
        hidden_voice: { messages: [createUserMessage('Hidden transcript')] },
        s1: {
          messages: [
            createUserMessage('Target transcript'),
            {
              kind: 'tool-call',
              id: 'tool_perm_1',
              localId: null,
              createdAt: 2,
              children: [],
              tool: {
                id: 'tool_perm_1',
                name: 'write',
                description: 'Write a file',
                state: 'completed',
                input: { filePath: '/tmp/voice-permission-test.txt', content: 'hello' },
                createdAt: 2,
                startedAt: 2,
                completedAt: 3,
                result: {},
                permission: {
                  id: 'perm_voice_1',
                  kind: 'permission',
                  status: 'pending',
                },
              },
            } as any,
          ],
        },
      },
    }));
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' }]);

    const out = buildVoiceInitialContext('hidden_voice', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).toContain('## Pending Requests');
    expect(out).toContain('Coding assistant is requesting permission to use write in');
    expect(out).toContain('<request_id>perm_voice_1</request_id>');
    expect(out).toContain(canApproveRequests ? 'Voice approvals are enabled' : 'Voice approvals are off');
    if (canApproveRequests) expect(out).toContain('Use the canonical request tools to approve or deny');
    else expect(out).toContain('It waits for a tap on its card on the screen');
  });

  it.each([false, true])('names the permission request choice in the startup notice only when it is off (%s)', sharePermissionRequests => {
    const settings = storage.getState().settings;
    storage.setState({ settings: { ...settings, voice: { ...settings.voice, privacy: {
      ...settings.voice.privacy, sharePermissionRequests, shareRecentMessages: true,
      shareSessionSummary: true, shareDeviceInventory: true,
    } } } });

    const out = buildVoiceInitialContext(VOICE_AGENT_GLOBAL_SESSION_ID);

    expect(out.includes(`"${t('settingsVoice.privacy.sharePermissionRequests')}"`)).toBe(!sharePermissionRequests);
  });

  it('does not include a target session pending permission request when sharing is disabled', () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ...state.settings.voice,
          privacy: {
            ...state.settings.voice.privacy,
            sharePermissionRequests: false,
          },
        },
      },
      sessions: {
        s1: {
          ...createSession('Target session summary'),
          agentState: {
            requests: {
              req_initial_secret: {
                tool: 'write',
                kind: 'permission',
                arguments: { content: 'INITIAL_PERMISSION_SECRET' },
                createdAt: 1,
              },
            },
            completedRequests: {},
          },
        },
      },
      sessionMessages: { s1: { messages: [] } },
    }));
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' });

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('## Pending Requests');
    expect(out).not.toContain('req_initial_secret');
    expect(out).not.toContain('INITIAL_PERMISSION_SECRET');
  });

  it('includes an already-pending question the Agent still holds, but not one only the transcript still shows', () => {
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        hidden_voice: {
          ...createSession('Hidden voice session summary'),
          id: 'hidden_voice',
          metadata: {
            ...createSession('Hidden voice session summary').metadata,
            path: '/tmp/voice',
          },
        },
        s1: {
          ...createSession('Target session summary'),
          // Only a question still in Agent State can be answered.
          agentState: {
            requests: {
              ua_voice_1: {
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: {
                  questions: [
                    {
                      header: 'What',
                      question: 'What should I work on next?',
                      options: [{ label: 'Fix bugs', description: 'Resolve current issues' }],
                    },
                  ],
                },
                createdAt: 2,
              },
            },
            completedRequests: {},
          },
        },
      },
      sessionMessages: {
        hidden_voice: { messages: [createUserMessage('Hidden transcript')] },
        s1: {
          messages: [
            createUserMessage('Target transcript'),
            {
              kind: 'tool-call',
              id: 'tool_question_1',
              localId: null,
              createdAt: 2,
              children: [],
              tool: {
                id: 'tool_question_1',
                name: 'AskUserQuestion',
                description: 'Ask the user a question',
                state: 'completed',
                input: {
                  questions: [
                    {
                      header: 'What',
                      question: 'What should I work on next?',
                      options: [{ label: 'Fix bugs', description: 'Resolve current issues' }],
                    },
                  ],
                },
                createdAt: 2,
                startedAt: 2,
                completedAt: 3,
                result: {},
                permission: {
                  id: 'ua_voice_1',
                  kind: 'user_action',
                  status: 'pending',
                },
              },
            } as any,
            {
              kind: 'tool-call',
              id: 'tool_question_retired',
              localId: null,
              createdAt: 1,
              children: [],
              tool: {
                id: 'tool_question_retired',
                name: 'AskUserQuestion',
                description: 'Ask the user a question',
                state: 'running',
                input: { questions: [{ question: 'Which retired option?' }] },
                createdAt: 1,
                startedAt: 1,
                completedAt: null,
                result: null,
                permission: {
                  id: 'ua_voice_retired',
                  kind: 'user_action',
                  status: 'pending',
                },
              },
            } as any,
          ],
        },
      },
    }));
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' }]);

    const out = buildVoiceInitialContext('hidden_voice', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).toContain('## Pending Requests');
    expect(out).toContain('Coding assistant needs user input to continue in');
    expect(out).toContain('What should I work on next?');
    expect(out).toContain('Reply with answerUserActionRequest');
    expect(out).toContain('<request_id>ua_voice_1</request_id>');
    expect(out).not.toContain('<request_id>ua_voice_retired</request_id>');
  });

  it('omits completed transcript requests while exposing live pending permission and user-action requests', () => {
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        hidden_voice: {
          ...createSession('Hidden voice session summary'),
          id: 'hidden_voice',
          metadata: {
            ...createSession('Hidden voice session summary').metadata,
            path: '/tmp/voice',
          },
        },
        s1: {
          ...createSession('Target session summary'),
          agentState: {
            requests: {
              req_live_question: {
                tool: 'AskUserQuestion',
                kind: 'user_action',
                arguments: { questions: [{ question: 'Continue with the live request?' }] },
                createdAt: 6,
              },
            },
            completedRequests: {},
          },
        },
      },
      sessionMessages: {
        hidden_voice: { messages: [createUserMessage('Hidden transcript')] },
        s1: {
          messages: [
            createUserMessage('Target transcript'),
            {
              kind: 'tool-call',
              id: 'tool_completed_pending_first',
              localId: null,
              createdAt: 2,
              children: [],
              tool: {
                id: 'tool_completed_pending_first',
                name: 'Bash',
                description: 'Run a shell command',
                state: 'running',
                input: { command: 'touch completed-request.txt' },
                createdAt: 2,
                startedAt: 2,
                completedAt: null,
                result: null,
                permission: {
                  id: 'req_completed_transcript',
                  kind: 'permission',
                  status: 'pending',
                },
              },
            } as any,
            {
              kind: 'tool-call',
              id: 'tool_completed_terminal',
              localId: null,
              createdAt: 3,
              children: [],
              tool: {
                id: 'tool_completed_terminal',
                name: 'Bash',
                description: 'Run a shell command',
                state: 'completed',
                input: { command: 'touch completed-request.txt' },
                createdAt: 3,
                startedAt: 3,
                completedAt: 4,
                result: { status: 'approved' },
                permission: {
                  id: 'req_completed_transcript',
                  kind: 'permission',
                  status: 'approved',
                },
              },
            } as any,
            {
              kind: 'tool-call',
              id: 'tool_live_permission',
              localId: null,
              createdAt: 5,
              children: [],
              tool: {
                id: 'tool_live_permission',
                name: 'Bash',
                description: 'Run a shell command',
                state: 'running',
                input: { command: 'touch live-request.txt' },
                createdAt: 5,
                startedAt: 5,
                completedAt: null,
                result: null,
                permission: {
                  id: 'req_live_permission',
                  kind: 'permission',
                  status: 'pending',
                },
              },
            } as any,
            {
              kind: 'tool-call',
              id: 'tool_live_question',
              localId: null,
              createdAt: 6,
              children: [],
              tool: {
                id: 'tool_live_question',
                name: 'AskUserQuestion',
                description: 'Ask the user a question',
                state: 'running',
                input: { questions: [{ question: 'Continue with the live request?' }] },
                createdAt: 6,
                startedAt: 6,
                completedAt: null,
                result: null,
                permission: {
                  id: 'req_live_question',
                  kind: 'user_action',
                  status: 'pending',
                },
              },
            } as any,
          ],
        },
      },
    }));
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' }]);

    const out = buildVoiceInitialContext('hidden_voice', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).toContain('## Pending Requests');
    expect(out).not.toContain('<request_id>req_completed_transcript</request_id>');
    expect(out).toContain('<request_id>req_live_permission</request_id>');
    expect(out).toContain('<request_id>req_live_question</request_id>');
    expect(out).toContain('Continue with the live request?');
  });

  it('omits pending requests entirely when the target session is inactive', () => {
    storage.setState((state: any) => ({
      ...state,
      sessions: {
        hidden_voice: {
          ...createSession('Hidden voice session summary'),
          id: 'hidden_voice',
          metadata: {
            ...createSession('Hidden voice session summary').metadata,
            path: '/tmp/voice',
          },
        },
        s1: {
          ...createSession('Target session summary'),
          active: false,
          agentState: {
            requests: {
              req_inactive: {
                tool: 'Bash',
                kind: 'permission',
                arguments: { command: 'pwd' },
                createdAt: 1,
              },
            },
            completedRequests: {},
          },
        },
      },
      sessionMessages: {
        hidden_voice: { messages: [createUserMessage('Hidden transcript')] },
        s1: {
          messages: [
            createUserMessage('Target transcript'),
            {
              kind: 'tool-call',
              id: 'tool_inactive_1',
              localId: null,
              createdAt: 2,
              children: [],
              tool: {
                id: 'tool_inactive_1',
                name: 'Bash',
                description: 'Run a shell command',
                state: 'running',
                input: { command: 'pwd' },
                createdAt: 2,
                startedAt: 2,
                completedAt: null,
                result: null,
                permission: {
                  id: 'req_inactive',
                  kind: 'permission',
                  status: 'pending',
                },
              },
            } as any,
          ],
        },
      },
    }));
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([{ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' }]);

    const out = buildVoiceInitialContext('hidden_voice', {
      targetSessionAddress: { serverId: getActiveServerSnapshot().serverId, sessionId: 's1' },
    });

    expect(out).not.toContain('## Pending Requests');
    expect(out).not.toContain('<request_id>req_inactive</request_id>');
    expect(out).not.toContain('Tell the human to use the canonical session UI to approve or deny it.');
    expect(out).toContain('# Session: the current session');
    expect(out).not.toContain('Target session summary');
  });

  it('fails closed for file paths when shareFilePaths is omitted from voice privacy settings', () => {
    storage.setState((state: any) => ({
      ...state,
      settings: {
        ...state.settings,
        voice: {
          ui: state.settings.voice.ui,
          privacy: {
            shareSessionSummary: true,
            shareRecentMessages: true,
            recentMessagesCount: 3,
            shareToolNames: true,
          },
          providers: state.settings.voice.providers,
        },
      },
      sessions: {
        s1: createSession('Summary mentions /Users/alice/SecretRepo/src/index.ts'),
      },
      sessionMessages: {
        s1: {
          messages: [createUserMessage('Look at /Users/alice/SecretRepo/src/index.ts')],
        },
      },
    }));
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress({ serverId: getActiveServerSnapshot().serverId, sessionId: 's1' });

    const out = buildVoiceInitialContext('s1');

    expect(out).not.toContain('/Users/alice/SecretRepo/src/index.ts');
    expect(out).toContain('Recent messages in');
  });
});
