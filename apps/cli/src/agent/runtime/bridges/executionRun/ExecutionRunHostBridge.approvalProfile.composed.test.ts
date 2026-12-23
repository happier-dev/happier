import { expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { listExecutionRunMarkers, readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import * as executionRunRegistry from '@/daemon/executionRunRegistry';

it('retains only the selected approval profile reference and persists attachment and detachment', async () => {
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const started = await fixture.start({ approvalProfileId: 'builtin:apply-safe' });
    expect((await readRetainedExecutionRunRecord(started.runId))?.state)
      .toMatchObject({ approvalProfileId: 'builtin:apply-safe' });
    const bridge = fixture.bridge!;
    expect(bridge.getPublic(started.runId)).toMatchObject({ approvalProfileId: 'builtin:apply-safe' });
    expect(await bridge.applyAction(started.runId, { actionId: 'approval_profile.set',
      input: { approvalProfileId: { defaultMode: 'allow' } } })).toMatchObject({
      ok: false, errorCode: 'execution_run_invalid_action_input',
    });
    for (const approvalProfileId of ['custom:read-only', null]) {
      expect(await bridge.applyAction(started.runId, {
        actionId: 'approval_profile.set', input: { approvalProfileId },
      })).toMatchObject({ ok: true });
      expect(bridge.getPublic(started.runId)).toMatchObject({ approvalProfileId });
      expect((await readRetainedExecutionRunRecord(started.runId))?.state).toMatchObject({ approvalProfileId });
      expect((await listExecutionRunMarkers()).find(marker => marker.runId === started.runId))
        .toMatchObject({ approvalProfileId });
    }
  } });
});

it('retains the selected running approval profile once', async () => {
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const started = await fixture.start({ approvalProfileId: 'builtin:apply-safe', localInputId: 'first-input' });
    // The start saves its own progress until the Agent has taken the first input.
    await native.waitForInputs(1);
    await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(started.runId))?.state)
      .toMatchObject({ inputTurns: { current: { state: 'active' } } }));
    const retain = vi.spyOn(executionRunRegistry, 'retainExecutionRunState');
    retain.mockClear();

    await expect(fixture.bridge!.applyAction(started.runId, {
      actionId: 'approval_profile.set', input: { approvalProfileId: 'custom:read-only' },
    })).resolves.toMatchObject({ ok: true });
    await readRetainedExecutionRunRecord(started.runId);

    expect(retain).toHaveBeenCalledOnce();
  } });
});
