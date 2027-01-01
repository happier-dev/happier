import { describe, expect, it, vi } from 'vitest';

import type { Message } from '@happier-dev/session-core/messages';
import { createVoiceTranscriptProjector } from '@/voice/transcript/VoiceTranscriptProjector';
import {
  createVoiceHistoryConsumer,
  projectVoiceHistoryRows,
  type VoiceHistoryConsumerDeps,
} from '@/voice/history/voiceHistoryConsumer';
import {
  formatNewMessages,
  summarizeAssistantMessagesForVoiceHuman,
} from '@/voice/context/contextFormatters';
import { voiceHooks } from '@/voice/context/voiceHooks';
import { storage } from '@/sync/domains/state/storage';

describe('W87 Voice Transcript, History & Context Cost Contracts', () => {
  it('avoids O(N^2) full-transcript materialization and linear scans during sequential VoiceTranscriptProjector appends', () => {
    const messagesById: Record<string, Record<string, unknown>> = {};
    const messageIdsOldestFirst: string[] = [];
    let messagesByIdPropertyReads = 0;

    const trackedMessagesById = new Proxy(messagesById, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop.startsWith('m-')) {
          messagesByIdPropertyReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const state: {
      sessionMessages: Record<string, {
        messageIdsOldestFirst: string[];
        messagesById: Record<string, unknown>;
        messagesMap: Record<string, unknown>;
        isLoaded: boolean;
      }>;
      applyMessagesLoaded: () => void;
      applyMessages: (_sessionId: string, incoming: Array<{ id: string; localId?: string | null; createdAt: number; role: string; content: unknown; meta?: unknown }>) => void;
    } = {
      sessionMessages: {
        'conv-1': {
          messageIdsOldestFirst,
          messagesById: trackedMessagesById,
          messagesMap: trackedMessagesById,
          isLoaded: true,
        },
      },
      applyMessagesLoaded: () => undefined,
      applyMessages: (_sessionId, incoming) => {
        for (const msg of incoming) {
          const text = msg.role === 'user'
            ? (msg.content as { text: string }).text
            : ((msg.content as Array<{ text: string }>)[0]?.text ?? '');
          const stored = {
            kind: msg.role === 'user' ? 'user-text' : 'agent-text',
            id: msg.id,
            localId: msg.localId ?? null,
            createdAt: msg.createdAt,
            text,
            meta: msg.meta,
          };
          if (!Object.prototype.hasOwnProperty.call(messagesById, msg.id)) {
            messageIdsOldestFirst.push(msg.id);
          }
          messagesById[msg.id] = stored;
        }
      },
    };

    // Pre-seed 250 historical messages
    for (let i = 0; i < 250; i += 1) {
      const id = `m-seed-${i}`;
      messageIdsOldestFirst.push(id);
      messagesById[id] = {
        kind: i % 2 === 0 ? 'user-text' : 'agent-text',
        id,
        localId: id,
        createdAt: 1_000 + i,
        text: `turn ${i}`,
      };
    }

    const projector = createVoiceTranscriptProjector({
      getState: () => state as never,
      nowMs: () => 50_000,
    });

    messagesByIdPropertyReads = 0;
    const appendCount = 120;
    for (let i = 0; i < appendCount; i += 1) {
      const projected = projector.projectNoteText({
        conversationSessionId: 'conv-1',
        localId: `m-live-${i}`,
        text: `Live voice note ${i}`,
      });
      expect(projected).not.toBeNull();
    }

    // Old O(N^2) readStoredSessionMessages + .find() reads 250 + 251 + ... + 369 = ~37,140 entries!
    // O(1) indexed dedup should do O(appendCount) lookups (<= 500 reads, not 37,000+).
    expect(messageIdsOldestFirst.length).toBe(250 + appendCount);
    expect(messagesByIdPropertyReads).toBeLessThan(1_000);

    // Behavioral parity: duplicate localId is still deduplicated without adding a second message.
    const countBeforeDup = messageIdsOldestFirst.length;
    projector.projectNoteText({
      conversationSessionId: 'conv-1',
      localId: 'm-live-5',
      text: 'Live voice note 5',
    });
    expect(messageIdsOldestFirst.length).toBe(countBeforeDup);
  });

  it('does not drop a local note when a snapshot refresh rebinds an interior local ID', () => {
    const appliedIds: string[] = [];
    const createSnapshot = (midLocalId: string) => ({
      messageIdsOldestFirst: ['edge-0', 'mid', 'edge-2'],
      messagesById: {
        'edge-0': {
          kind: 'user-text',
          id: 'edge-0',
          localId: 'edge-0',
          createdAt: 1_000,
          text: 'start',
        },
        mid: {
          kind: 'agent-text',
          id: 'mid',
          localId: midLocalId,
          createdAt: 1_001,
          text: 'middle',
        },
        'edge-2': {
          kind: 'agent-text',
          id: 'edge-2',
          localId: 'edge-2',
          createdAt: 1_002,
          text: 'end',
        },
      },
      isLoaded: true,
    });

    const state = {
      sessionMessages: {
        'conv-refresh': createSnapshot('old-note'),
      },
      applyMessagesLoaded: () => undefined,
      applyMessages: (_sessionId: string, incoming: Array<{ id: string }>) => {
        for (const msg of incoming) {
          appliedIds.push(msg.id);
        }
      },
    };

    const projector = createVoiceTranscriptProjector({
      getState: () => state as never,
      nowMs: () => 60_000,
    });

    // Warm the projector against snapshot 1 (mid has localId: 'old-note').
    projector.projectNoteText({
      conversationSessionId: 'conv-refresh',
      localId: 'old-note',
      text: 'middle',
    });
    expect(appliedIds).toEqual([]);

    // Refresh snapshot with the same edge IDs and row count, rebinding mid -> 'new-note'.
    state.sessionMessages['conv-refresh'] = createSnapshot('new-note');

    // Projecting 'new-note' must deduplicate; projecting 'old-note' must add ONLY ['old-note'].
    projector.projectNoteText({
      conversationSessionId: 'conv-refresh',
      localId: 'new-note',
      text: 'middle rebound',
    });
    projector.projectNoteText({
      conversationSessionId: 'conv-refresh',
      localId: 'old-note',
      text: 're-emitted old note',
    });

    expect(appliedIds).toEqual(['old-note']);

    // Also verify in-place interior mutation on the same messagesById & messageIdsOldestFirst objects
    // does not falsely drop a localId whose cached row was rebound.
    appliedIds.length = 0;
    const liveSlice = state.sessionMessages['conv-refresh'];
    liveSlice.messagesById.mid = {
      ...liveSlice.messagesById.mid,
      localId: 'rebound-in-place',
    };
    projector.projectNoteText({
      conversationSessionId: 'conv-refresh',
      localId: 'new-note',
      text: 'after in-place rebind',
    });
    expect(appliedIds).toEqual(['new-note']);
  });

  it('skips redundant sort on already-ordered Voice History rows and caches per-row lowercase text across search keystrokes', async () => {
    const messages: Message[] = [];
    for (let i = 0; i < 600; i += 1) {
      messages.push({
        kind: i % 2 === 0 ? 'user-text' : 'agent-text',
        id: `vh-${i}`,
        localId: null,
        createdAt: 10_000 + i * 10,
        text: i === 550 ? 'Deploy Target Alpha Production' : `Routine voice exchange message number ${i}`,
        displayText: undefined,
        meta: undefined,
      } as unknown as Message);
    }

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const projected = projectVoiceHistoryRows(messages, () => 'OpenAI Realtime');
    const sortCallsOnOrdered = sortSpy.mock.calls.length;
    sortSpy.mockRestore();

    expect(projected).toHaveLength(600);
    // Already-ordered input must not pay an O(N log N) Array.prototype.sort.
    expect(sortCallsOnOrdered).toBe(0);

    const deps: VoiceHistoryConsumerDeps<{ key: string }> = {
      readScopeKey: () => 'scope-1',
      captureScope: async () => ({ key: 'scope-1' }),
      discoverHistorySession: async () => ['s-hist'],
      refreshSessionMessages: async () => undefined,
      loadOlderMessages: async () => ({ loaded: 0, hasMore: false, status: 'no_more' }),
      readMessages: () => messages,
      readMessagesRevision: () => 1,
      subscribeHistorySources: () => () => undefined,
      resolveProviderLabel: () => 'OpenAI Realtime',
      retireLocalSession: () => undefined,
      runCarrierOperation: (op) => op(),
      now: () => new Date(1_700_000_000_000),
    };
    const consumer = createVoiceHistoryConsumer(deps);
    await consumer.open();

    // Warm search keystroke #1
    const first = consumer.read('deploy');
    expect(first.rows.map((r) => r.id)).toEqual(['vh-550']);

    const lowerSpy = vi.spyOn(String.prototype, 'toLocaleLowerCase');
    try {
      for (const q of ['deploy', 'deploy t', 'deploy ta', 'deploy tar', 'deploy target', 'alpha', 'openai', 'production', 'number 599', 'zzz']) {
        consumer.read(q);
      }
    } finally {
      // Old code ran 2 * 600 * 10 = 12,000+ toLocaleLowerCase calls across 10 keystrokes.
      // Cached lowercase per row only calls toLocaleLowerCase on the 10 query strings!
      const calls = lowerSpy.mock.calls.length;
      lowerSpy.mockRestore();
      expect(calls).toBeLessThanOrEqual(20);
    }

    expect(consumer.read('deploy target alpha').rows.map((r) => r.id)).toEqual(['vh-550']);
  });

  it('avoids redundant sorts and double scans in formatNewMessages and summarizeAssistantMessagesForVoiceHuman', () => {
    const messages: Message[] = [];
    for (let i = 0; i < 500; i += 1) {
      messages.push({
        kind: i === 499 ? 'agent-text' : 'user-text',
        id: `cf-${i}`,
        localId: null,
        createdAt: 1_000 + i * 5,
        text: `Message body ${i}`,
        meta: undefined,
      } as unknown as Message);
    }

    // 1. formatNewMessages on ordered batch should not sort
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const formatted = formatNewMessages('session-1', messages, {
      voiceShareFilePaths: true,
      voiceShareSessionSummary: false,
      voiceShareRecentMessages: true,
      voiceShareToolNames: true,
      voiceShareToolArgs: false,
    }, undefined);
    const sortCalls = sortSpy.mock.calls.length;
    sortSpy.mockRestore();

    expect(formatted).toContain('Message body 499');
    expect(sortCalls).toBe(0);

    // 2. summarizeAssistantMessagesForVoiceHuman must be single-pass (<= N + 5 element reads, not 2*N)
    let elementReads = 0;
    const trackedMessages = new Proxy(messages, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          elementReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const summary = summarizeAssistantMessagesForVoiceHuman(trackedMessages, { voiceShareFilePaths: true });
    expect(summary).toBe('Message body 499');
    expect(elementReads).toBeLessThanOrEqual(messages.length + 5);

    // Behavioral parity: later user-text still suppresses earlier assistant summary
    const withLaterUser: Message[] = [
      ...messages,
      {
        kind: 'user-text',
        id: 'cf-later',
        localId: null,
        createdAt: 100_000,
        text: 'Follow up question',
        meta: undefined,
      } as unknown as Message,
    ];
    expect(summarizeAssistantMessagesForVoiceHuman(withLaterUser, { voiceShareFilePaths: true })).toBeNull();

    // Ensure voiceHooks module remains importable and intact
    expect(typeof voiceHooks.onMessages).toBe('function');
    expect(storage).toBeDefined();
  });
});
