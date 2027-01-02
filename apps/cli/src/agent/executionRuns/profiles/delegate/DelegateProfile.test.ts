import { describe, expect, it } from 'vitest';

import { DelegateDeliverableV1Schema, parseDelegateOutputV1 } from '@happier-dev/protocol/messages/structured/delegateOutputV1';

import type { ExecutionRunProfileStartParams } from '../ExecutionRunIntentProfile';
import { DelegateProfile } from './DelegateProfile';

describe('DelegateProfile', () => {
  it('keeps final sidechain materialization runtime-owned for delegate runs', () => {
    expect(DelegateProfile.emitFinalSidechainMessageWhenStreamed).toBeUndefined();
  });

  it('parses trailing JSON when model output includes preamble text', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Sure, here are the deliverables.',
        '{',
        '  \"summary\": \"Ok\",',
        '  \"deliverables\": [{ \"id\": \"d1\", \"title\": \"Deliverable 1\" }],',
        '  "evidence": [{ "kind": "check_outcome", "name": "unit tests", "outcome": "passed" }, { "kind": "workspace_file", "path": "return.md", "title": "Notes" }, { "kind": "workspace_file", "sessionId": "foreign", "path": "checks.txt" }],',
        '  "nextStep": "Review the patch"',
        '}',
      ].join('\n'),
      finishedAtMs: 2,
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
    expect((res.structuredMeta as any).payload?.summary).toBe('Ok');
    expect(res.structuredMeta?.payload).toMatchObject({ workerReport: {
      summary: 'Ok', deliverables: [
        { kind: 'check_outcome', name: 'unit tests', outcome: 'passed' },
        { kind: 'workspace_file', sessionId: start.sessionId, path: 'return.md', title: 'Notes' },
        { kind: 'workspace_file', sessionId: start.sessionId, path: 'checks.txt' },
      ],
      nextStep: 'Review the patch',
    } });
    expect((res.toolResultMeta as any)?.happier?.kind).toBe('delegate_output.v1');

    const links = [
      { kind: 'pull_request', url: 'https://code.example.test/pull/42' },
      { kind: 'source_item', title: 'Checklist', address: { kind: 'url', url: 'https://work.example.test/checklist' } },
    ];
    const linked = DelegateProfile.onBoundedComplete({
      start,
      rawText: JSON.stringify({ summary: 'Ready', deliverables: [], evidence: links.map(link => ({ ...link, notKept: { code: 'old_failure' } })) }),
      finishedAtMs: 2,
    });
    expect(parseDelegateOutputV1(linked.structuredMeta?.payload)?.workerReport?.deliverables).toEqual(links);

    const detached = DelegateProfile.onBoundedComplete({
      start: { ...start, sessionId: null },
      rawText: JSON.stringify({ summary: 'Ok', deliverables: [{ id: 'd1', title: 'Notes' }],
        evidence: [{ kind: 'workspace_file', sessionId: 'foreign', path: 'return.md' },
          { kind: 'check_outcome', name: 'unit tests', outcome: 'passed' }] }),
      finishedAtMs: 2,
    });
    // Its file is a line of the answer: every reader of a Delegate result shows those, older ones too.
    expect(detached.structuredMeta?.payload).toMatchObject({
      deliverables: [{ id: 'd1', title: 'Notes' }, { title: 'return.md', details: 'Not kept; it is still on that computer' }],
      workerReport: { deliverables: [{ kind: 'check_outcome', name: 'unit tests', outcome: 'passed' }] },
    });
    expect(DelegateProfile.buildPrompt({ ...start, sessionId: null })).not.toContain('List returned files');
  });

  it('parses trailing JSON when model output wraps the JSON object in a markdown fence', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Sure, here are the deliverables.',
        '```json',
        '{',
        '  \"summary\": \"Ok\",',
        '  \"deliverables\": [{ \"id\": \"d1\", \"title\": \"Deliverable 1\" }]',
        '}',
        '```',
      ].join('\n'),
      finishedAtMs: 2,
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
  });

  it('fails deterministically when the caller requires JSON and receives plain text', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
      resultContract: { kind: 'json', schema: { type: 'object', properties: { repository: { type: 'string' } }, required: ['repository'] } },
    } satisfies ExecutionRunProfileStartParams;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: 'not json',
      finishedAtMs: 2,
    });

    expect(res.status).toBe('failed');
    expect(res.toolResultOutput).toMatchObject({ error: { code: 'invalid_output', reason: 'not_json' } });
    expect(DelegateProfile.buildPrompt(start)).toContain('"required":["repository"]');
    expect(DelegateProfile.onBoundedComplete({
      start,
      rawText: '{"repository":"other/project"}',
      finishedAtMs: 2,
    })).toMatchObject({ status: 'succeeded', toolResultOutput: { repository: 'other/project' } });
  });

  it('recovers loose prose output when structured recovery declares loose deliverables', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'acme',
      backendTarget: { kind: 'builtInAgent', agentId: 'acme' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Deliverables:',
        '- pi-1: Fix repair prompt JSON examples',
        '- pi-2: Add trailing comma tolerant JSON parsing',
      ].join('\n'),
      finishedAtMs: 2,
      structuredOutputRecovery: { delegate: 'loose-deliverables' },
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
    const payload = (res.structuredMeta as any)?.payload;
    expect(payload?.deliverables?.map((d: any) => d.id)).toEqual(['pi-1', 'pi-2']);
    expect(payload?.deliverables?.map((d: any) => d.title)).toEqual([
      'Fix repair prompt JSON examples',
      'Add trailing comma tolerant JSON parsing',
    ]);
  });

  it('recovers loose numbered-list output when structured recovery declares loose deliverables', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'acme',
      backendTarget: { kind: 'builtInAgent', agentId: 'acme' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Here are 3 deliverables:',
        '1) pi-1: Add pi delegate loose parsing',
        '2) pi-2: Support bullet markers beyond -/*',
        '3) pi-3: Add tests for pi loose parsing',
      ].join('\n'),
      finishedAtMs: 2,
      structuredOutputRecovery: { delegate: 'loose-deliverables' },
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
    const payload = (res.structuredMeta as any)?.payload;
    expect(payload?.deliverables?.map((d: any) => d.id)).toEqual(['pi-1', 'pi-2', 'pi-3']);
    expect(payload?.deliverables?.map((d: any) => d.title)).toEqual([
      'Add pi delegate loose parsing',
      'Support bullet markers beyond -/*',
      'Add tests for pi loose parsing',
    ]);
  });

  it('recovers tight numbered-list output when structured recovery declares loose deliverables', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'acme',
      backendTarget: { kind: 'builtInAgent', agentId: 'acme' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Here are 2 deliverables:',
        '1)pi-1: Accept bullet markers without whitespace',
        '2)pi-2: Keep parsing stable',
      ].join('\n'),
      finishedAtMs: 2,
      structuredOutputRecovery: { delegate: 'loose-deliverables' },
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
    const payload = (res.structuredMeta as any)?.payload;
    expect(payload?.deliverables?.map((d: any) => d.id)).toEqual(['pi-1', 'pi-2']);
  });

  it('recovers loose prose output when structured recovery declares loose deliverables with single fallback', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'acme',
      backendTarget: { kind: 'builtInAgent', agentId: 'acme' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Deliverables:',
        '- codex-1: Ensure delegate outputs strict JSON',
        '- codex-2: Add a loose fallback for non-JSON outputs',
      ].join('\n'),
      finishedAtMs: 2,
      structuredOutputRecovery: { delegate: 'loose-deliverables-with-single-fallback' },
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
    const payload = (res.structuredMeta as any)?.payload;
    expect(payload?.deliverables?.map((d: any) => d.id)).toEqual(['codex-1', 'codex-2']);
    expect(payload?.deliverables?.map((d: any) => d.title)).toEqual([
      'Ensure delegate outputs strict JSON',
      'Add a loose fallback for non-JSON outputs',
    ]);
  });

  it('recovers non-bulleted prose as a single deliverable when structured recovery declares single fallback', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'acme',
      backendTarget: { kind: 'builtInAgent', agentId: 'acme' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'I completed the delegation successfully.',
        'No further action is required.',
      ].join('\n'),
      finishedAtMs: 2,
      structuredOutputRecovery: { delegate: 'loose-deliverables-with-single-fallback' },
    });

    expect(res.status).toBe('succeeded');
    expect(res.structuredMeta?.kind).toBe('delegate_output.v1');
    const payload = (res.structuredMeta as any)?.payload;
    expect(payload?.summary).toBe('I completed the delegation successfully.');
    expect(payload?.deliverables?.map((d: any) => d.id)).toEqual(['d1']);
    expect(payload?.deliverables?.map((d: any) => d.title)).toEqual([
      'I completed the delegation successfully.',
    ]);
  });

  it('keeps prose as the answer without deriving deliverables from the backend id', () => {
    const start = {
      sessionId: 'sess_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'delegate',
      backendId: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'delegate this',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      startedAtMs: 1,
    } as const;

    const res = DelegateProfile.onBoundedComplete({
      start,
      rawText: [
        'Deliverables:',
        '- codex-1: Ensure delegate outputs strict JSON',
        '- codex-2: Add a loose fallback for non-JSON outputs',
      ].join('\n'),
      finishedAtMs: 2,
    });

    expect(res).toMatchObject({ status: 'succeeded', structuredMeta: { payload: { deliverables: [] } } });
    expect(res.summary).toContain('- codex-2:');
  });

  it('builds a delegate repair prompt and normalizes delegate sidechain text', () => {
    const prompt = DelegateProfile.buildInvalidOutputRepairPrompt?.({
      rawText: 'not json',
      start: {
        sessionId: 'sess_1',
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        intent: 'delegate',
        backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'delegate this',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
        startedAtMs: 1,
        resultContract: { kind: 'json', schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } },
      },
    });

    // An Agent whose turn ended at a refused tool goes on with its task instead of wrapping half a sentence.
    expect(prompt).toContain('finish it first with the tools you may use');
    expect(prompt).not.toContain('Do not run any tools');
    expect(prompt).toContain('Return only one strict JSON value');
    expect(prompt).toContain('"required":["summary"]');
    expect(prompt).toContain('not json');

    expect(DelegateProfile.computeSidechainStreamText?.({ fullText: 'Delegate prose\n{"summary":"Ok","deliverables":[]}' })).toBe('Delegate prose');
  });

  it('offers an optional structured report and gives the deliverable text limit', () => {
    const prompt = DelegateProfile.buildFollowUpPrompt?.('Write the handbook.', { sessionId: 'session' }) ?? '';
    const deliverable = (length: number) => ({ id: 'd1', title: 'Handbook', details: 'x'.repeat(length) });

    expect(prompt).toContain('A plain answer is fine.');
    const limit = Number(/at most ([\d,]+) characters/.exec(prompt)?.[1]?.replace(',', ''));
    expect(DelegateDeliverableV1Schema.safeParse(deliverable(limit)).success).toBe(true);
    expect(DelegateDeliverableV1Schema.safeParse(deliverable(limit + 1)).success).toBe(false);
  });
});
