import { describe, expect, it } from 'vitest';

import * as protocol from '../../index.js';
import { mayBeMemoryIndexableMainTranscriptAppend } from './sessionMessageRole.js';

describe('session message role schema', () => {
  it('accepts supported role metadata values', () => {
    const schema = protocol.SessionMessageRoleSchema;

    expect(schema.safeParse('user').success).toBe(true);
    expect(schema.safeParse('agent').success).toBe(true);
    expect(schema.safeParse('event').success).toBe(true);
    expect(schema.safeParse('unknown').success).toBe(true);
  });

  it('matches the main transcript roles returned by the Memory page, including legacy null rows', () => {
    expect(mayBeMemoryIndexableMainTranscriptAppend({ sidechainId: null, messageRole: null })).toBe(true);
    expect(mayBeMemoryIndexableMainTranscriptAppend({ sidechainId: null, messageRole: 'user' })).toBe(true);
    expect(mayBeMemoryIndexableMainTranscriptAppend({ sidechainId: null, messageRole: 'agent' })).toBe(true);
    expect(mayBeMemoryIndexableMainTranscriptAppend({ sidechainId: null, messageRole: 'event' })).toBe(false);
    expect(mayBeMemoryIndexableMainTranscriptAppend({ sidechainId: null, messageRole: 'unknown' })).toBe(false);
    expect(mayBeMemoryIndexableMainTranscriptAppend({ sidechainId: 'sidechain', messageRole: 'agent' })).toBe(false);
  });

  it('rejects unsupported role metadata values', () => {
    const schema = protocol.SessionMessageRoleSchema;

    expect(schema.safeParse('tool').success).toBe(false);
  });

  it('classifies ACP message aliases through the shared transcript body helper', () => {
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'acp',
      body: { type: 'message', message: 'assistant text' },
    })).toBe('agent');
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'acp',
      body: { type: 'agent_message', text: 'assistant text' },
    })).toBe('agent');
  });

  it('classifies Codex agent_message user overrides through the shared transcript body helper', () => {
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'codex',
      body: { type: 'agent_message', text: 'assistant text' },
    })).toBe('agent');
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'codex',
      body: { type: 'agent_message', role: 'user', text: 'user text' },
    })).toBe('user');
  });

  it('preserves ACP tool-call-result bodies as semantic events', () => {
    const body = { type: 'tool-call-result', callId: 'call-1', output: { text: 'tool output' } };

    expect(protocol.resolveTranscriptBodySessionMessageRole({ protocol: 'acp', body })).toBe('event');
    expect(protocol.resolveTranscriptBodySemanticEvent({ protocol: 'acp', body })).toEqual({
      role: 'event',
      body,
    });
  });

  it('classifies canonical raw external-session bodies without host-side wrapper parsing', () => {
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'acp',
      body: { type: 'text', text: 'assistant text' },
    })).toBe('agent');
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'acp',
      body: {
        type: 'codex',
        data: { type: 'message', message: 'assistant text' },
      },
    })).toBe('agent');
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'acp',
      body: {
        type: 'event',
        data: { type: 'tool-call', callId: 'call-1', name: 'read', input: {} },
      },
    })).toBe('event');
    expect(protocol.resolveTranscriptBodySemanticEvent({
      protocol: 'acp',
      body: { type: 'text', text: 'assistant text' },
    })).toEqual({
      role: 'agent',
      body: { type: 'message', message: 'assistant text' },
    });
    expect(protocol.resolveTranscriptBodySemanticEvent({
      protocol: 'acp',
      body: { type: 'event', data: { type: 'message', message: 'native assistant text' } },
    })).toEqual({ role: 'agent', body: { type: 'message', message: 'native assistant text' } });
    expect(protocol.resolveTranscriptBodySessionMessageRole({
      protocol: 'acp', body: { type: 'event', data: null },
    })).toBe('unknown');
  });
});
