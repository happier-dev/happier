import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { PublicProfileOwnerRecordV1Schema, PublicProfileOwnerReadV1Schema, PublicProfileUpdateBodyV1Schema, PublicProfileMutationResultV1Schema, DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, type PublicProfileLayoutV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, mergePublicProfilePolicy } from '@happier-dev/protocol/account/publicProfile';
import { projectPublicProfileMetadata, projectPublicProfileSnapshot } from '@happier-dev/protocol/account/projectPublicProfile';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createPublicProfileDraft, type PublicProfileDraft } from './publicProfileDraft';
import { usePublicProfileConsent } from './usePublicProfileConsent';
import { usePublicProfileOwnerRead } from './usePublicProfileOwnerRead';

// The Metro loader and Home HTTP are boundaries; mounted execution and preparation stay real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
const account = createProviderSettingsAccountHarness();
const disposeLoader = await installRealActionExecutorModuleLoader();
const pendingReleases: Array<() => void> = [];
afterAll(() => disposeLoader());
afterEach(async () => {
  for (const release of pendingReleases.splice(0)) release();
  standardCleanup();
  await account.reset();
});

const layout = { v: 1, items: [] } satisfies PublicProfileLayoutV1;
const context = { handle: 'ada', identity: {}, service: null, urls: null };
const initialRecord = PublicProfileOwnerRecordV1Schema.parse({ state: 'published', policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1,
  metadata: {}, projectSelections: [], query: { period: { relative: '90days' } }, layout,
  appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, updatedAtMs: 1, publishedAtMs: 1, restriction: null,
  snapshot: { v: 1, computedAtMs: 1, period: { startMs: 0, endMs: 10, timeZoneOffsetMinutes: 0 },
    coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: { activeDays: 4 } },
});

async function setup(options: Readonly<{ published?: boolean; refuse?: boolean; uncertain?: boolean; bio?: string }> = {}) {
  let serverRecord = options.published === false ? null : options.bio ? {
    ...initialRecord, metadata: { bio: options.bio },
    policy: mergePublicProfilePolicy(initialRecord.policy!, { fields: { bio: true, links: true } }),
  } : initialRecord;
  const writes: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  pendingReleases.push(release);
  await account.restore({ currentAccount: true,
    waivedActions: ['account.public_profile.update'],
    features: createRootLayoutFeaturesResponse({ features: { account: { publicProfiles: { enabled: true } } } }),
    httpAnswers: {
      'GET /v1/account/public-profile': { select: () => ({ body: PublicProfileOwnerReadV1Schema.parse(serverRecord
        ? { kind: 'ready', context, record: serverRecord } : { kind: 'absent', context }) }) },
      'POST /v2/usage/query': { status: 503, body: { error: 'usage_unavailable' } },
      'PUT /v1/account/public-profile/policy': { select: async input => {
        const request = PublicProfileUpdateBodyV1Schema.parse(input);
        writes.push(request);
        await held;
        if (options.refuse) return { status: 503, body: { error: 'unavailable' } };
        if (!serverRecord?.policy || !request.policy) throw new Error('Expected a policy update');
        const policy = mergePublicProfilePolicy(serverRecord.policy, request.policy);
        // This boundary models the Home’s transactional merge against its current edition.
        serverRecord = PublicProfileOwnerRecordV1Schema.parse({ ...serverRecord, policy,
          metadata: projectPublicProfileMetadata({ ...request.restoreMetadata, ...serverRecord.metadata }, policy),
          snapshot: projectPublicProfileSnapshot(serverRecord.snapshot!, policy) });
        if (options.uncertain) return { dispatchThenFail: true };
        return { body: PublicProfileMutationResultV1Schema.parse({ kind: 'updated', record: serverRecord }) };
      } },
    },
  });
  const scope = { serverId: account.serverId, accountId: 'account-a' };
  const hook = await renderHook(() => {
    const execution = useMountedActionExecution(scope);
    const owner = usePublicProfileOwnerRead(execution, scope);
    const record = owner.state.kind === 'ready' && owner.state.read.kind === 'ready' ? owner.state.read.record : null;
    const [draft, setDraft] = React.useState<PublicProfileDraft | null>(() => ({
      ...createPublicProfileDraft(serverRecord, { layout }),
      layout: { v: 1, items: [{ kind: 'widget', id: 'private-draft', size: 'medium', frameStyle: 'plain',
        presentation: { kind: 'usage', widgetId: 'usage_planet', inputs: {} } }] },
      ...(options.bio ? { metadata: { bio: 'A private draft' } } : {}),
      appearance: createPublicProfileDraft(null, { layout }).appearance,
    }));
    const consent = usePublicProfileConsent({ record, draft, setDraft, execution, onAcknowledged: owner.acknowledge, reload: owner.reload });
    return { ...consent, record, draft, reload: owner.reload, ownerReady: owner.state.kind === 'ready' };
  });
  await vi.waitFor(() => expect(hook.getCurrent().ownerReady).toBe(true));
  return { hook, writes, release, editFromAnotherDevice: () => {
    if (!serverRecord?.policy) throw new Error('Expected a published profile');
    serverRecord = { ...serverRecord, policy: mergePublicProfilePolicy(serverRecord.policy, { fields: { avatar: false } }),
      metadata: { ...serverRecord.metadata, links: [{ label: 'B’s new link', url: 'https://link.test' }] } };
  }, showNameFromAnotherDevice: () => {
    if (!serverRecord?.policy) throw new Error('Expected a published profile');
    serverRecord = { ...serverRecord, policy: mergePublicProfilePolicy(serverRecord.policy, { fields: { name: true } }) };
  }, publishBio: (bio: string) => {
    if (!serverRecord?.policy?.fields.bio) throw new Error('Expected Bio sharing to be on');
    serverRecord = { ...serverRecord, metadata: { ...serverRecord.metadata, bio } };
  } };
}

describe('published profile consent', () => {
  it('acknowledges a hide without Usage and refuses an Undo that cannot prepare its widened facts', async () => {
    const { hook, writes, release } = await setup();
    const privateLayout = hook.getCurrent().draft!.layout;
    const privateLook = hook.getCurrent().draft!.appearance;
    let pending!: Promise<void>;
    await act(async () => { pending = hook.getCurrent().updateField('activeDays', false); });
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes).toEqual([{ policy: { fields: { activeDays: false } } }]);
    expect(hook.getCurrent().state.kind).toBe('pending');
    expect(hook.getCurrent().draft!.policy.fields.activeDays).toBe(true);
    await act(async () => { await hook.getCurrent().updateField('tokens', false); });
    expect(writes).toHaveLength(1);
    await act(async () => { release(); await pending; });
    expect(hook.getCurrent().state).toMatchObject({ kind: 'acknowledged' });
    expect(hook.getCurrent().record!.snapshot!.facts).not.toHaveProperty('activeDays');
    expect(hook.getCurrent().draft!.policy.fields.activeDays).toBe(false);
    expect(hook.getCurrent().draft!.layout).toBe(privateLayout);
    expect(hook.getCurrent().draft!.appearance).toBe(privateLook);
    await act(async () => { await hook.getCurrent().undo(); });
    expect(hook.getCurrent().state).toMatchObject({ kind: 'failed', errorCode: 'public_profile_preparation_unavailable' });
    expect(writes).toHaveLength(1);
    expect(hook.getCurrent().draft!.policy.fields.activeDays).toBe(false);
    expect(hook.getCurrent().record!.snapshot!.facts).not.toHaveProperty('activeDays');
    await act(async () => { await hook.getCurrent().reload(); });
    expect(hook.getCurrent().record!.policy!.fields.activeDays).toBe(false);
  });

  it('sends only the reversed field when Undo follows another device’s edit', async () => {
    const { hook, writes, release, editFromAnotherDevice } = await setup();
    release();
    await act(async () => { await hook.getCurrent().updateField('name', false); });
    expect(hook.getCurrent().state.kind).toBe('acknowledged');
    editFromAnotherDevice();
    await act(async () => { await hook.getCurrent().reload(); });
    expect(hook.getCurrent().state.kind).toBe('acknowledged');
    await act(async () => { await hook.getCurrent().undo(); });
    expect(writes).toEqual([{ policy: { fields: { name: false } } }, { policy: { fields: { name: true } } }]);
    expect(hook.getCurrent().record?.policy?.fields).toMatchObject({ name: true, avatar: false });
  });

  it('restores the previously published bio with Undo and preserves B’s link and A’s private draft', async () => {
    const { hook, writes, release, editFromAnotherDevice } = await setup({ bio: 'Former public bio' });
    release();
    const visitor = () => {
      const current = hook.getCurrent().record!;
      return projectPublicProfileMetadata(current.metadata!, current.policy!);
    };
    await act(async () => { await hook.getCurrent().updateField('bio', false); });
    expect(visitor()).not.toHaveProperty('bio');
    editFromAnotherDevice();
    await act(async () => { await hook.getCurrent().undo(); });
    expect(visitor()).toMatchObject({ bio: 'Former public bio', links: [{ label: 'B’s new link' }] });
    expect(hook.getCurrent().draft!.metadata.bio).toBe('A private draft');
    expect(writes[1]).toEqual({ policy: { fields: { bio: true } }, restoreMetadata: { bio: 'Former public bio' } });
  });

  it('offers sharing after reopening a hidden profile without claiming the absent bio is visible', async () => {
    const { hook, writes, release } = await setup();
    release();
    await act(async () => { await hook.getCurrent().updateField('bio', true); });
    expect(hook.getCurrent().state).toMatchObject({ kind: 'acknowledged', hasContent: false });
    expect(hook.getCurrent().record!.metadata).not.toHaveProperty('bio');
    expect(writes).toEqual([{ policy: { fields: { bio: true } } }]);
  });

  it('withdraws a hide acknowledgment after another device shares that field', async () => {
    const { hook, release, showNameFromAnotherDevice } = await setup();
    release();
    await act(async () => { await hook.getCurrent().updateField('name', false); });
    expect(hook.getCurrent().record?.policy?.fields.name).toBe(false);
    expect(hook.getCurrent().state).toMatchObject({ kind: 'acknowledged', field: 'name' });
    showNameFromAnotherDevice();
    await act(async () => { await hook.getCurrent().reload(); });
    expect(hook.getCurrent().record?.policy?.fields.name).toBe(true);
    expect(hook.getCurrent().state).toEqual({ kind: 'idle' });
  });

  it('updates the Bio consent status when the published edition gets content', async () => {
    const { hook, release, publishBio } = await setup();
    release();
    await act(async () => { await hook.getCurrent().updateField('bio', true); });
    expect(hook.getCurrent().state).toMatchObject({ kind: 'acknowledged', hasContent: false });
    publishBio('New public bio');
    await act(async () => { await hook.getCurrent().reload(); });
    expect(hook.getCurrent().record?.metadata?.bio).toBe('New public bio');
    expect(hook.getCurrent().state).toMatchObject({ kind: 'acknowledged', hasContent: true });
  });

  it('reconciles an uncertain response by reading the committed policy without replaying the write', async () => {
    const { hook, release, writes } = await setup({ uncertain: true });
    const privateLayout = hook.getCurrent().draft!.layout;
    let pending!: Promise<void>;
    await act(async () => { pending = hook.getCurrent().updateField('activeDays', false); });
    await act(async () => { release(); await pending; });
    expect(hook.getCurrent().state).toMatchObject({ kind: 'failed', errorCode: 'action_uncertain' });
    expect(hook.getCurrent().draft!.policy.fields.activeDays).toBe(false);
    expect(hook.getCurrent().draft!.layout).toBe(privateLayout);
    expect(writes).toHaveLength(1);
  });

  it('keeps a failed hide visibly unacknowledged and preserves the prior policy', async () => {
    const { hook, release } = await setup({ refuse: true });
    let pending!: Promise<void>;
    await act(async () => { pending = hook.getCurrent().updateField('activeDays', false); });
    await act(async () => { release(); await pending; });
    expect(hook.getCurrent().state.kind).toBe('failed');
    expect(hook.getCurrent().draft!.policy.fields.activeDays).toBe(true);
    expect(hook.getCurrent().record!.policy!.fields.activeDays).toBe(true);
  });

  it('keeps first-publish consent private', async () => {
    const { hook, writes } = await setup({ published: false });
    await act(async () => { await hook.getCurrent().updateField('activeDays', false); });
    expect(hook.getCurrent().draft!.policy.fields.activeDays).toBe(false);
    expect(hook.getCurrent().state.kind).toBe('idle');
    expect(writes).toEqual([]);
  });
});
