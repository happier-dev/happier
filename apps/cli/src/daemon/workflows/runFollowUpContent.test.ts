import { afterEach, describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { readRequesterTokenAccountKvCredentials } from '../sessionEncryption/requesterAccountActionProjection';
import { keepRunFollowUpContent, readRunFollowUpContentRefusal, releaseUnclaimedRunFollowUpContent, takeRunFollowUpContent } from './runFollowUpContent';
import { createTokenStartRoot, openTokenStart } from './runFollowUpContent.testkit';

const runId = '11111111-1111-4111-8111-111111111111';
const otherRunId = '22222222-2222-4222-8222-222222222222';
type Kept = Parameters<typeof keepRunFollowUpContent>[1]['accepted'];
const machineId = 'machine-a';
const suite: Kept = { machineId, definition: { purpose: 'suite' } };
const secretOf = (authorization: Parameters<typeof readRequesterTokenAccountKvCredentials>[0] | undefined) => {
  const encryption = authorization && readRequesterTokenAccountKvCredentials(authorization)?.encryption;
  return encryption?.type === 'legacy' ? encryption.secret : undefined;
};

afterEach(() => { releaseUnclaimedRunFollowUpContent(); });

describe('the Account content a token start leaves for the follow-ups of its Run', () => {
  it('opens for the follow-up after the start request has ended and is gone when the claim ends', async () => {
    const start = await openTokenStart();
    keepRunFollowUpContent(machineId, { runId, accepted: suite, authorization: start.authorization });
    start.endRequest();
    expect(secretOf(start.authorization)).toBeUndefined();

    const content = takeRunFollowUpContent(runId);
    const signal = new AbortController();
    // The follow-up rebuilds its root from the stored Run: same token and binding, no opened content.
    const first = await content?.open(runId, createTokenStartRoot(), signal.signal);
    const openedSecret = secretOf(first?.authorization);
    expect(openedSecret).toEqual(new Uint8Array(32).fill(7));
    first?.dispose();
    expect(openedSecret).toEqual(new Uint8Array(32));
    expect(secretOf(first?.authorization)).toBeUndefined();

    content?.dispose();
    await expect(content?.open(runId, createTokenStartRoot())).resolves.toBeNull();
    expect(takeRunFollowUpContent(runId)).toBeUndefined();
  });

  it('opens for no other Run, token or request, and only one claim can take it', async () => {
    const start = await openTokenStart();
    keepRunFollowUpContent(machineId, { runId, accepted: suite, authorization: start.authorization });
    start.endRequest();
    expect(takeRunFollowUpContent(otherRunId)).toBeUndefined();

    const content = takeRunFollowUpContent(runId);
    expect(takeRunFollowUpContent(runId)).toBeUndefined();
    await expect(content?.open(otherRunId, createTokenStartRoot())).resolves.toBeNull();
    await expect(content?.open(runId, createTokenStartRoot({ token: 'another-start' }))).resolves.toBeNull();
    await expect(content?.open(runId, createTokenStartRoot({ requestId: 'another-request' }))).resolves.toBeNull();
    await expect(content?.open(runId, undefined)).resolves.toBeNull();
    content?.dispose();
  });

  it.each<[string, NonNullable<Parameters<typeof openTokenStart>[0]>, Kept]>([
    ['another person\'s computer', { custodianAccountId: 'account-b' }, suite],
    ['a limited token', { grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start'] } } }, suite],
    ['a Run on another computer of the same person', {}, { ...suite, machineId: 'machine-b' }],
    ['a plain Account', { mode: 'plain' }, suite],
    ['another Action', { actionId: 'action.invoke' }, suite],
    ['a suite that doesn\'t search', {}, { ...suite, definition: { purpose: 'suite', automaticLocatorRepair: false } }],
    ['a Workflow that isn\'t a suite', {}, { ...suite, definition: {} }],
  ])('keeps nothing for %s', async (_name, options, accepted) => {
    const start = await openTokenStart(options);
    expect(keepRunFollowUpContent(machineId, { runId, accepted, authorization: start.authorization })).toBeUndefined();
    expect(takeRunFollowUpContent(runId)).toBeUndefined();
    start.endRequest();
  });

  it('drops one unclaimed Run, or all of them when the computer stops', async () => {
    const start = await openTokenStart();
    const release = keepRunFollowUpContent(machineId, { runId, accepted: suite, authorization: start.authorization });
    keepRunFollowUpContent(machineId, { runId: otherRunId, accepted: suite, authorization: start.authorization });
    release?.();
    expect(takeRunFollowUpContent(runId)).toBeUndefined();
    releaseUnclaimedRunFollowUpContent();
    expect(takeRunFollowUpContent(otherRunId)).toBeUndefined();
    start.endRequest();
  });

  it('names the missing content of an encrypted token Run only', async () => {
    const accepted = (mode: 'plain' | 'e2ee') => ({ authorization: { admittedPermissionCeiling: 'default' as const,
      principal: { kind: 'host' as const }, externalActionExecutionAuthorization: createTokenStartRoot({ mode }) } });
    expect(readRunFollowUpContentRefusal(accepted('e2ee'), undefined)).toBe('encryption_material_unavailable');
    expect(readRunFollowUpContentRefusal(accepted('plain'), undefined)).toBeUndefined();
    const start = await openTokenStart();
    keepRunFollowUpContent(machineId, { runId, accepted: suite, authorization: start.authorization });
    expect(readRunFollowUpContentRefusal(accepted('e2ee'), takeRunFollowUpContent(runId))).toBeUndefined();
    start.endRequest();
  });
});
