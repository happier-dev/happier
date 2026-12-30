import { describe, expect, it } from 'vitest';

import { presentTranscriptLoadIssue } from './transcriptLoadIssuePresentation';

const context = {
  retainedTranscriptVisible: false,
  machineName: 'NLDW6-3-11-20',
  homeName: 'Studio Home',
} as const;

describe('presentTranscriptLoadIssue', () => {
  it('distinguishes an unrecorded source from a missing transcript and shows the removal date', () => {
    const unrecorded = presentTranscriptLoadIssue(
      { kind: 'authority_unavailable', reason: 'native_source_not_recorded' }, context,
    );
    const missing = presentTranscriptLoadIssue(
      { kind: 'authority_unavailable', reason: 'native_transcript_missing' },
      { ...context, cloudCopyLeftDate: 'January 13, 2027' },
    );
    expect(unrecorded.body).not.toEqual(missing.body);
    expect(missing.body).toContain('January 13, 2027');
    expect(missing.retryable).toBe(false);
  });

  it('names the Home a Happier transcript read could not reach, and says why once', () => {
    const presented = presentTranscriptLoadIssue(
      { kind: 'read_failed', errorCode: 'network_error' },
      context,
    );
    expect(presented.title).toContain('Studio Home');
    expect(presented.title).not.toContain('NLDW6-3-11-20');
    expect(presented.body).toBeDefined();
    expect(presented.body).not.toBe(presented.title);
    expect(presented.retryable).toBe(true);
  });

  it('names the Machine that holds an external transcript', () => {
    for (const issue of [
      { kind: 'read_failed', errorCode: 'agent_timeout' },
      { kind: 'authority_unavailable', reason: 'machine_offline' },
    ] as const) {
      expect(presentTranscriptLoadIssue(issue, context).title).toContain(
        'NLDW6-3-11-20',
      );
    }
  });

  it('says which Machine is offline and offers a retry', () => {
    for (const issue of [
      { kind: 'authority_unavailable', reason: 'machine_offline' },
      { kind: 'read_failed', errorCode: 'machine_offline' },
    ] as const) {
      const presented = presentTranscriptLoadIssue(issue, context);
      expect(presented.body).toContain('NLDW6-3-11-20');
      expect(presented.retryable).toBe(true);
    }
  });

  it('explains an unsupported Agent session format and offers no retry for it', () => {
    const presented = presentTranscriptLoadIssue(
      { kind: 'read_failed', errorCode: 'agent_format_unsupported' },
      { ...context, agentName: 'Cursor' },
    );
    expect(presented.title).toContain(context.machineName);
    expect(presented.body).toContain('Cursor');
    expect(presented.body).toContain('Update Happier');
    expect(presented.retryable).toBe(false);
  });

  it('adds no echo of the title when the failure has no specific cause', () => {
    expect(
      presentTranscriptLoadIssue(
        { kind: 'read_failed', errorCode: 'http_error', httpStatus: 500 },
        context,
      ).body,
    ).toBeUndefined();
  });

  it('keeps the retained-rows title and an explanation while earlier content stays on screen', () => {
    const retained = presentTranscriptLoadIssue(
      { kind: 'read_failed', errorCode: 'http_error', httpStatus: 500 },
      { ...context, retainedTranscriptVisible: true },
    );
    const fresh = presentTranscriptLoadIssue(
      { kind: 'read_failed', errorCode: 'http_error', httpStatus: 500 },
      context,
    );
    expect(retained.title).not.toBe(fresh.title);
    expect(retained.body).toBeDefined();
  });

  it('says where a sleeping conversation is, and who can start it', () => {
    const asleep = { kind: 'authority_unavailable', reason: 'session_asleep' } as const;
    const reachable = presentTranscriptLoadIssue(asleep, context);
    expect(reachable.title).toContain('NLDW6-3-11-20');
    const outOfReach = presentTranscriptLoadIssue(asleep, { ...context, machineName: null });
    expect(outOfReach.title).not.toBe(reachable.title);
    expect(outOfReach.body).not.toBe(reachable.body);
    expect([reachable.retryable, outOfReach.retryable]).toEqual([false, false]);
  });

  it('falls back to the unnamed title when the place is not known yet', () => {
    const named = presentTranscriptLoadIssue(
      { kind: 'read_failed', errorCode: 'network_error' },
      context,
    );
    const unnamed = presentTranscriptLoadIssue(
      { kind: 'read_failed', errorCode: 'network_error' },
      { ...context, homeName: null },
    );
    expect(unnamed.title).not.toBe(named.title);
    expect(unnamed.title.length).toBeGreaterThan(0);
  });
});
