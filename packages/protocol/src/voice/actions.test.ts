import { describe, expect, it } from 'vitest';

import { createVoiceSendRecipientRepair, decodeVoiceAssistantActions, getVoiceActionFunctionTool, INVALID_VOICE_ACTION_MESSAGE } from './actions.js';
import { getActionSpec, listVoiceActionBlockSpecs } from '../actions/actionSpecs.js';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';

describe('Voice carrier advertisement cost', () => {
  it('advertises one envelope instead of embedding the real Action catalog', () => {
    const catalog = listVoiceActionBlockSpecs();
    expect(catalog.length).toBeGreaterThanOrEqual(460); // Brief's incident-scale floor, not a runtime cap.
    const tools = [getVoiceActionFunctionTool()];
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const discoverySchemaBytes = bytes(zodSchemaToJsonSchemaObject(getActionSpec('action.spec.get').inputSchema));
    console.info(JSON.stringify({ catalogDescriptors: catalog.length, advertisedDescriptors: tools.length,
      advertisedBytes: bytes(tools), discoverySchemaBytes }));
    expect(bytes(tools[0].inputSchema)).toBeLessThan(discoverySchemaBytes);
    expect(tools[0].inputSchema).toMatchObject({ type: 'object', additionalProperties: false,
      properties: { t: { type: 'string' }, args: { type: 'object' } } });
    expect(tools[0].inputSchema).not.toHaveProperty('oneOf');
    expect(tools[0].inputSchema).not.toHaveProperty('definitions');
    // Discovery aliases and ordinary Actions still cross the same decoder.
    for (const action of [
      { t: getActionSpec('action.spec.get').bindings!.voiceClientToolName, args: { id: 'session.spawn_new' } },
      { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Continue.' } },
    ]) expect(decodeVoiceAssistantActions([action]).actions).toEqual([action]);
  });
});

describe('Voice Session send recipient repair', () => {
  const send = (args: Record<string, unknown>, message: unknown = 'Read the report.') =>
    ({ t: 'sendSessionMessage', args: { ...args, message } });

  it('refuses swapped messages and gives the model both original pairs before admitting a reordered repair', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow', serverId: 'north', sessionId: 'willow-1' };
    const birch = { sessionTitle: 'Birch' };
    const cedar = { sessionTitle: 'Cedar' };
    expect(decode(send(willow, 'Inspect logs'), send(birch, 'Run tests'), send(cedar, 17)).actions).toEqual([]);

    const swapped = decode(send(willow, 'Run tests'), send(birch, 'Inspect logs'), send(cedar, 'Check notes'));
    expect(swapped).toMatchObject({ actions: [], stopRepair: false });
    expect(swapped.failure).toMatchObject({ details: { issues: [
      expect.objectContaining({ message: expect.stringContaining(JSON.stringify(willow)) }),
      expect.objectContaining({ message: expect.stringContaining(JSON.stringify(birch)) }),
    ] } });
    expect(JSON.stringify(swapped.failure)).toContain('repeat the first valid message and heldItem you gave for it unchanged');
    expect(JSON.stringify(swapped.failure)).not.toMatch(/Inspect logs|Run tests/u);

    const reordered = [send(cedar, 'Check notes'), send(birch, 'Run tests'), send(willow, 'Inspect logs')];
    expect(decode(...reordered).actions).toEqual(reordered);
  });

  it('admits both distinct messages for the same recipient and remembers the omitted open send', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    const logs = send(willow, 'Inspect logs');
    const tests = send(willow, 'Run tests');
    const open = send({ sessionTitle: null }, 'Check notes');
    expect(decode(logs, tests, send({ sessionTitle: null, reply: 'later' }, 'Check notes')).actions).toEqual([]);

    expect(decode(tests, logs).actions).toEqual([tests, logs]);
    expect(decode(send({ sessionTitle: null }, 'Look at the notes')).actions).toEqual([]);
    expect(decode(open).actions).toEqual([open]);
  });

  it.each([
    { name: 'rewording', recipient: { sessionTitle: 'Willow' }, message: 'Inspect the logs', path: 'message' },
    { name: 'a different Session', recipient: { sessionTitle: 'Birch' }, message: 'Inspect logs', path: 'sessionTitle' },
  ])('stops a second repair with $name and clears the held pair when the person speaks', ({ recipient, message, path }) => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    expect(decode(send({ ...willow, reply: 'later' }, 'Inspect logs')).actions).toEqual([]);

    const wrong = send(recipient, message);
    const refusal = decode(wrong);
    expect(refusal).toMatchObject({
      actions: [], stopRepair: false,
      failure: { details: { issues: [expect.objectContaining({ path: [path], message: expect.stringContaining('Willow') })] } },
    });
    const stopped = decode(wrong);
    expect(stopped).toMatchObject({ actions: [], stopRepair: true });
    expect(stopped.assistantText).toBe(path === 'message' ? INVALID_VOICE_ACTION_MESSAGE : 'Which session?');

    repair.complete();
    expect(decode(wrong).actions).toEqual([wrong]);
  });

  it.each([false, true])('holds the complete send for equal titles across Homes (reverse: %s)', reverse => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const north = { sessionTitle: 'Willow', serverId: 'north', sessionId: 'willow-1' };
    const south = { sessionTitle: 'Willow', serverId: 'south', sessionId: 'willow-1' };
    const picture = { kind: 'picture' };
    const recording = { kind: 'recording', recordingId: 'recording-1' };
    const order = <T>(first: T, second: T) => reverse ? [second, first] : [first, second];
    const intended = order(send({ ...north, heldItem: picture }, 'Inspect logs'),
      send({ ...south, heldItem: recording }, 'Run tests'));
    const bad = send({ sessionTitle: 'Cedar' }, 17);
    const corrected = send({ sessionTitle: 'Cedar' }, 'Check notes');
    expect(decode(...intended, bad).actions).toEqual([]);

    const swapped = decode(...order(send({ ...north, heldItem: recording }, 'Run tests'),
      send({ ...south, heldItem: picture }, 'Inspect logs')), corrected);
    expect(swapped).toMatchObject({ actions: [], stopRepair: false });
    expect(swapped.failure?.details?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.stringContaining(JSON.stringify(north)) }),
      expect.objectContaining({ message: expect.stringContaining(JSON.stringify(south)) }),
    ]));
    expect(JSON.stringify(swapped.failure)).not.toMatch(/Inspect logs|Run tests|recording-1/u);
    expect(decode(...order(send({ ...north, heldItem: recording }, 'Inspect logs'),
      send({ ...south, heldItem: picture }, 'Run tests')), corrected)).toMatchObject({
      actions: [], stopRepair: true, assistantText: INVALID_VOICE_ACTION_MESSAGE,
    });
    expect(decode(corrected, ...intended.toReversed()).actions).toEqual([corrected, ...intended.toReversed()]);
  });

  it('repairs malformed text without dropping its picture or substituting an explicit open recipient', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const picture = { heldItem: { kind: 'picture' } };
    expect(decode(send(picture, 17)).actions).toEqual([]);
    expect(decode(send({ ...picture, sessionTitle: null }, 'Read the report.'))).toMatchObject({
      actions: [], stopRepair: true, assistantText: 'Which session?',
    });
    const willow = { sessionTitle: 'Willow' };
    expect(decode(send(willow, 'Read the report.')).actions).toEqual([]);
    const corrected = send({ ...willow, ...picture }, 'Read the report.');
    expect(decode(corrected).actions).toEqual([corrected]);
  });

  it('keeps already-valid text while correcting a malformed held item', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    expect(decode(send({ ...willow, heldItem: { kind: 'recording' } }, 'Inspect logs')).actions).toEqual([]);
    const heldItem = { kind: 'recording', recordingId: 'recording-1' };
    expect(decode(send({ ...willow, heldItem }, 'Inspect the logs')).actions).toEqual([]);
    const corrected = send({ ...willow, heldItem }, 'Inspect logs');
    expect(decode(corrected).actions).toEqual([corrected]);
  });

  it('lets a refused send move its picture from an unrecognized field to heldItem', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    const picture = { kind: 'picture' };
    expect(decode(send({ ...willow, attachments: [picture] }, 'Inspect this.')).actions).toEqual([]);

    const corrected = send({ ...willow, heldItem: picture }, 'Inspect this.');
    expect(decode(corrected).actions).toEqual([corrected]);
  });

  it('keeps the complete content of an omitted send out of a loose repair for another recipient', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    const birch = send({ sessionTitle: 'Birch' }, 'Run tests');
    const corrected = send(willow, 'Run tests');
    expect(decode(send(willow, 17), birch).actions).toEqual([]);

    expect(decode(corrected)).toMatchObject({ actions: [], stopRepair: false });
    expect(decode(corrected, birch).actions).toEqual([corrected, birch]);
  });

  it('retains the corrected content of paired sends when another send blocks their answer', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    const cedar = { sessionTitle: 'Cedar' };
    const dogwood = { sessionTitle: 'Dogwood' };
    const logs = send(willow, 'Inspect logs');
    const notes = send(cedar, 'Check notes');
    const tests = send(dogwood, 'Run tests');
    expect(decode(logs, send(cedar, 17), send(dogwood, 19)).actions).toEqual([]);
    expect(decode(send(willow, 'Inspect the logs'), notes, tests)).toMatchObject({ actions: [], stopRepair: false });

    expect(decode(logs, send(cedar, 'Run tests'), send(dogwood, 'Check notes'))).toMatchObject({
      actions: [], stopRepair: true, assistantText: INVALID_VOICE_ACTION_MESSAGE,
    });
    expect(decode(tests, logs, notes).actions).toEqual([tests, logs, notes]);
  });

  it('gives a later send its own silent round after the held sends finish', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    const birch = { sessionTitle: 'Birch' };
    const logs = send(willow, 'Inspect logs');
    expect(decode(send({ ...willow, reply: 'later' }, 'Inspect logs')).actions).toEqual([]);
    expect(decode(send(willow, 'Inspect the logs'))).toMatchObject({ actions: [], stopRepair: false });
    expect(decode(logs).actions).toEqual([logs]);

    const wrong = send(birch, 'Run the tests');
    expect(decode(send({ ...birch, reply: 'later' }, 'Run tests')).actions).toEqual([]);
    expect(decode(wrong)).toMatchObject({ actions: [], stopRepair: false });
    expect(decode(wrong)).toMatchObject({ actions: [], stopRepair: true, assistantText: INVALID_VOICE_ACTION_MESSAGE });
  });

  it('keeps three refusals independently, including equal titles on different Homes and a held picture', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const north = { sessionTitle: 'Willow', serverId: 'north', heldItem: { kind: 'picture' } };
    const south = { sessionTitle: 'Willow', serverId: 'south' };
    const birch = { sessionTitle: 'Birch' };
    expect(decode(send(north, 17), send(south, 19), send(birch, 23)).actions).toEqual([]);
    expect(decode(send(north)).actions).toEqual([send(north)]);
    expect(decode(send({ ...south, serverId: 'north' }), send(birch)).actions).toEqual([]);
    expect(decode(send({ sessionTitle: null }), send(birch)).actions).toEqual([]);
    expect(decode(send({}), send(birch)).actions).toEqual([]);
    expect(decode(send(south), send(birch)).actions).toEqual([send(south), send(birch)]);
    expect(decode(send({ sessionTitle: null })).actions).toEqual([send({ sessionTitle: null })]);
  });

  it('keeps an independent recipient refused during a later repair wave', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    const birch = { sessionTitle: 'Birch' };
    expect(decode(send(willow, 17)).actions).toEqual([]);
    expect(decode(send(willow), send(birch, 19)).actions).toEqual([]);
    expect(decode(send(willow), send({ sessionTitle: null })).actions).toEqual([]);
    expect(decode(send(willow), send(birch)).actions).toEqual([send(willow), send(birch)]);
  });

  it('admits each remaining send with its original recipient, including the open message', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = send({ sessionTitle: 'Willow' });
    const birch = send({ sessionTitle: 'Birch' }, 'Run checks.');
    const notes = send({ sessionTitle: null }, 'Check notes.');
    expect(decode(send({ sessionTitle: 'Willow' }, 17), birch, notes).actions).toEqual([]);
    expect(decode(notes).actions).toEqual([notes]);
    expect(decode(willow).actions).toEqual([willow]);
    expect(decode(birch).actions).toEqual([birch]);
    const independent = send({ sessionTitle: null }, 'Start over.');
    expect(decode(independent).actions).toEqual([independent]);
  });

  it('keeps the words of an open send refused for another field', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const birch = send({ sessionTitle: 'Birch' }, 'Run checks.');
    const open = send({ sessionTitle: null }, 'Check notes.');
    expect(decode(birch, send({ sessionTitle: null, reply: 'later' }, 'Check notes.')).actions).toEqual([]);
    expect(decode(send({ sessionTitle: null }, 'Run checks.')).actions).toEqual([]);
    expect(decode(birch, open).actions).toEqual([birch, open]);
  });

  it('distinguishes a missing title from the explicit open recipient across a refused group', () => {
    const repair = createVoiceSendRecipientRepair();
    const decode = (...calls: ReturnType<typeof send>[]) =>
      decodeVoiceAssistantActions(calls, '', undefined, undefined, repair);
    const willow = { sessionTitle: 'Willow' };
    expect(decode(send(willow, 17), send({}, 19)).actions).toEqual([]);
    expect(decode(send(willow), send({ sessionTitle: null })).actions).toEqual([]);
    const birch = { sessionTitle: 'Birch' };
    expect(decode(send(willow), send(birch)).actions).toEqual([send(willow), send(birch)]);
  });
});

describe('decodeVoiceAssistantActions', () => {
  it('drops the device and the call a model makes up instead of refusing the request', () => {
    const madeUp = { clientId: 'voice-client', expectedAttemptId: 'brief-request' };
    const action = { pluginId: 'acme.plugin', localId: 'open' };
    for (const [request, args] of [
      [{ t: 'requestVoiceBrief', args: madeUp }, {}],
      [{ t: 'action_execute', args: { actionId: 'ui.voice_global.brief.request', input: madeUp } },
        { actionId: 'ui.voice_global.brief.request', input: {} }],
      [{ t: 'invokeAction', args: { action, clientId: 'voice-client' } }, { action }],
    ] as const) {
      expect(decodeVoiceAssistantActions([request])).toEqual({ assistantText: '', actions: [{ t: request.t, args }] });
    }
  });

  it('retains content-free repair facts when global Voice supplies a null optional target', () => {
    const result = decodeVoiceAssistantActions([{ t: 'sendSessionMessage', args: { sessionTitle: null, sessionId: null, message: 'private content' } }]);
    expect(result.actions).toEqual([]);
    expect(result.failure).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
      issues: expect.arrayContaining([expect.objectContaining({ path: ['sessionId'], expected: 'string' })]),
    } });
    expect(JSON.stringify(result.failure)).not.toContain('private content');
  });

  it('returns ordinary assistant text when no native Actions were requested', () => {
    const result = decodeVoiceAssistantActions([], 'Hello.');
    expect(result).toEqual({ assistantText: 'Hello.', actions: [] });
  });

  it('decodes a structured native Action alongside assistant text', () => {
    const input = [
      { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please do X.' } },
    ];

    const result = decodeVoiceAssistantActions(input, 'Ok, I will send that to the session.');
    expect(result.assistantText).toBe('Ok, I will send that to the session.');
    expect(result.actions).toEqual([{ t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please do X.' } }]);
  });

  it('rejects all native Actions when a permission action accompanies a valid message', () => {
    const input = [
      { t: 'sendSessionMessage', args: { sessionTitle: null, sessionId: 's1', message: 'Please do X.' } },
      { t: 'processPermissionRequest', args: { sessionId: 's1', decision: 'allow', requestId: 'req_1' } },
    ];

    const result = decodeVoiceAssistantActions(input, 'Ok.');
    expect(result.invalidActionBlock).toBe(true);
    expect(result.assistantText).not.toBe('Ok.');
    expect(result.actions).toEqual([]);
  });

  it('refuses malformed message input plainly without executing its valid sibling', () => {
    const result = decodeVoiceAssistantActions([
      { t: 'sendSessionMessage', args: { sessionTitle: null, sessionId: 's1', message: 'Valid request.' } },
      { t: 'sendSessionMessage', args: { sessionTitle: null, sessionId: 's2', message: { text: 'private request content' } } },
    ], 'Sending both messages now.');
    expect(result.invalidActionBlock).toBe(true);
    expect(result.actions).toEqual([]);
    expect(result.assistantText).toContain("couldn't run");
    expect(result.assistantText).not.toContain('sendSessionMessage');
    expect(result.assistantText).not.toContain('Sending both messages now');
    expect(result.assistantText).not.toContain('private request content');
  });

  it.each([
    { t: 'listSessions', args: { limit: { title: 'VOICE-RUN96 R118 approval target' } }, field: 'limit' },
    { t: 'sendSessionMessage', args: { sessionTitle: null, sessionId: 'cmw806d1u006bmcraf5efazah', message: { text: 'private request content' } }, field: 'message' },
  ])('refuses invalid $t input without disclosing fields or values', ({ t, args, field }) => {
    const result = decodeVoiceAssistantActions([{ t, args }]);
    expect(result.actions).toEqual([]);
    expect(result.invalidActionBlock).toBe(true);
    expect(result.assistantText).toContain("couldn't run");
    expect(result.assistantText).not.toContain(t);
    expect(result.assistantText).not.toContain(field);
    expect(result.assistantText).not.toContain('private request content');
    expect(result.assistantText).not.toContain('VOICE-RUN96 R118 approval target');
  });

  it('replaces creation narration with a plain refusal', () => {
    const result = decodeVoiceAssistantActions([{ t: 'spawnSession', args: { title: { text: 'private' } } }], 'Creating the Session now.');
    expect(result.actions).toEqual([]);
    expect(result.invalidActionBlock).toBe(true);
    expect(result.assistantText).toContain("couldn't run");
    expect(result.assistantText).not.toContain('spawnSession');
    expect(result.assistantText).not.toContain('Creating the Session now');
  });

  it('supports session targeting actions for global voice', () => {
    const input = [
      { t: 'setPrimaryActionSession', args: { serverId: 'server-1', sessionId: 's1' } },
      { t: 'setTrackedSessions', args: { sessionIds: ['s1', 's2'] } },
    ];

    const result = decodeVoiceAssistantActions(input, 'Sure.');
    expect(result.assistantText).toBe('Sure.');
    expect(result.actions).toEqual([
      { t: 'setPrimaryActionSession', args: { serverId: 'server-1', sessionId: 's1' } },
      { t: 'setTrackedSessions', args: { sessionIds: ['s1', 's2'] } },
    ]);
  });

  it('supports execution run control actions', () => {
    const input = [
      {
        t: 'startReview',
        args: { reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Review the repo.', changeType: 'committed', base: { kind: 'none' } },
      },
    ];

    const result = decodeVoiceAssistantActions(input, 'Starting a review.');
    expect(result.assistantText).toBe('Starting a review.');
    expect(result.actions).toEqual([
      {
        t: 'startReview',
        args: {
          reviewers: [{ kind: 'engine', engineId: 'claude' }],
          instructions: 'Review the repo.',
          changeType: 'committed',
          base: { kind: 'none' },
          engines: {},
          permissionMode: 'read_only',
          reviewCommentAuthorIntent: 'propose',
          scope: 'changes',
        },
      },
    ]);
  });

  it('supports session navigation + lifecycle actions', () => {
    const spawnArgs = {
      executionTarget: {
        serverId: 'server-a',
        machineId: 'machine-1',
      },
      directory: { kind: 'path', path: '/workspace/project' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.claude',
          localId: 'claude',
        },
      },
      initialInput: { text: 'Start a new session.' },
    };
    const input = [
      { t: 'openSession', args: { sessionId: 's_other' } },
      { t: 'spawnSession', args: spawnArgs },
      { t: 'resetGlobalVoiceAgent', args: {} },
    ];

    const result = decodeVoiceAssistantActions(input, 'Ok.');
    expect(result.assistantText).toBe('Ok.');
    expect(result.actions).toEqual([
      { t: 'openSession', args: { sessionId: 's_other' } },
      { t: 'spawnSession', args: spawnArgs },
      { t: 'resetGlobalVoiceAgent', args: {} },
    ]);
  });

  it('admits the canonical Session-associated execution-run start action for Voice', () => {
    const startArgs = {
      intent: 'voice_agent',
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    };
    const input = [{ t: 'startExecutionRun', args: startArgs }];

    expect(decodeVoiceAssistantActions(input, '').actions).toEqual([
      { t: 'startExecutionRun', args: startArgs },
    ]);
  });

  it('coerces numeric and boolean string args for voice actions', () => {
    const input = [
      {
        t: 'listSessions',
        args: { limit: '10' },
      },
      { t: 'getSessionRecentMessages', args: { sessionId: 's1', includeUser: 'true' } },
    ];

    const result = decodeVoiceAssistantActions(input, 'Let me check.');
    expect(result.assistantText).toBe('Let me check.');
    expect(result.actions).toEqual([
      {
        t: 'listSessions',
        args: { limit: 10 },
      },
      { t: 'getSessionRecentMessages', args: { sessionId: 's1', includeUser: true } },
    ]);
  });

  it('keeps message text that looks like a number, a truth value or null while repairing another field', () => {
    for (const message of ['404', 'true', 'null']) {
      expect(decodeVoiceAssistantActions([{ t: 'sendSessionMessage', args: { sessionTitle: null, message, reply: 'wait', timeoutSeconds: '30' } }]).actions)
        .toEqual([{ t: 'sendSessionMessage', args: { sessionTitle: null, message, reply: 'wait', timeoutSeconds: 30 } }]);
    }
  });

  it.each([
    { t: 'inbox_get', args: {} },
    { t: 'searchActionSpecs', args: { query: 'recent paths directory', limit: 5 } },
  ])('decodes Muse JSON-encoded $t arguments through the canonical Action schema', (action) => {
    const expected = decodeVoiceAssistantActions([action]);
    expect(expected.actions).toHaveLength(1);
    expect(decodeVoiceAssistantActions([{ ...action, args: JSON.stringify(action.args) }])).toEqual(expected);
  });

  it.each(['{"limit":', '[]', '{"limit":"private invalid limit"}'])('refuses invalid JSON-encoded Action args without disclosure (%s)', (args) => {
    const result = decodeVoiceAssistantActions([{ t: 'listSessions', args }]);
    expect(result.actions).toEqual([]);
    expect(result.failure).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(JSON.stringify(result)).not.toContain('private invalid limit');
  });

  it('coerces comma-separated string lists for text-list voice action args', () => {
    const input = [
      {
        t: 'setTrackedSessions',
        args: { sessionIds: 's1, s2' },
      },
    ];

    const result = decodeVoiceAssistantActions(input, 'Tracking them now.');
    expect(result.assistantText).toBe('Tracking them now.');
    expect(result.actions).toEqual([
      {
        t: 'setTrackedSessions',
        args: { sessionIds: ['s1', 's2'] },
      },
    ]);
  });

  it('normalizes canonical action ids onto voice tool names', () => {
    const input = [
      {
        t: 'voice_agent.start',
        args: {
          sessionId: 's1',
          backendTargetKeys: ['agent:claude'],
          instructions: 'Start the voice assistant.',
          retentionPolicy: 'ephemeral',
        },
      },
    ];

    const result = decodeVoiceAssistantActions(input, 'Starting the voice agent.');
    expect(result.assistantText).toBe('Starting the voice agent.');
    expect(result.actions).toEqual([
      {
        t: 'startVoiceAgentRun',
        args: {
          sessionId: 's1',
          backendTargetKeys: ['agent:claude'],
          instructions: 'Start the voice assistant.',
          retentionPolicy: 'ephemeral',
          runClass: 'long_lived',
          ioMode: 'streaming',
        },
      },
    ]);
  });

  it('rejects all native Actions when one action has invalid numeric args', () => {
    const input = [
      { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please continue.' } },
      { t: 'listSessions', args: { limit: 'not-a-number' } },
    ];

    const result = decodeVoiceAssistantActions(input, 'Ok.');
    expect(result.invalidActionBlock).toBe(true);
    expect(result.assistantText).toContain("couldn't run");
    expect(result.assistantText).not.toContain('listSessions');
    expect(result.assistantText).not.toContain('limit');
    expect(result.actions).toEqual([]);
  });
});
