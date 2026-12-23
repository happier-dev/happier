import { describe, expect, it } from 'vitest';
import { createComputerRoutes } from './routes';
import { createMachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import { native, target as cuaTarget, captureResult } from './driver/nativeComputerBoundary.testkit';

describe('standalone Voice computer.target.get approval-prep read across Machine RPC', () => {
  it.each(['see', 'use'] as const)('allows admitted machine-person computer.target.get on ui surface while keeping computer.capture refused on ui (%s)', async access => {
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'list_windows') return { structuredContent: { windows: [{ pid: cuaTarget.pid, window_id: cuaTarget.windowId, title: 'Fixture' }] } };
      if (name === 'get_window_state') return captureResult();
      if (name === 'check_permissions') return { structuredContent: { x11: true, xsend_event: true } };
      return { structuredContent: { effect: 'unverifiable' } };
    });
    const registry = createMachineLiveStreamCaptureRegistry();
    const routes = createComputerRoutes({
      machineId: 'machine',
      registry,
      executablePath: '/managed/cua-driver',
      defaultDisplayId: ':73',
      requesterHost: {
        custodianAccountId: 'owner',
        installationId: 'installation',
        readHomeServerIdentityId: async () => 'home',
        prepareNativeOperation: async () => { throw new Error('Unneeded'); },
      },
    });
    const machineAdmission = {
      actorAccountId: 'requester',
      custodianAccountId: 'owner',
      role: 'manage' as const,
      machineId: 'machine',
      installationId: 'installation',
      encryptionMode: 'plain' as const,
    };
    const human = { authority: 'present_user' as const, machineAdmission };
    const voice = { ...human, authority: 'account_automation' as const, surface: 'voice' as const };
    const request = { machineId: 'machine' };
    try {
      expect(await routes.dispatch('computer.target.select', { ...request, target: cuaTarget, access }, human))
        .toMatchObject({ selectedTarget: cuaTarget, access });
      const sourceId = registry.list()[0]!.sourceId;
      const share = { ...request, sourceId };

      expect(await routes.dispatch('computer.target.get', request, { ...voice, surface: 'ui' }))
        .toMatchObject({ selectedTarget: cuaTarget, access });
      expect(await routes.dispatch('computer.capture', share, { ...voice, surface: 'ui' }))
        .toMatchObject({ ok: false, errorCode: 'computer_session_required' });
      // An Agent without a Session is refused, whatever the person has selected.
      expect(await routes.dispatch('computer.target.get', request, { ...voice, surface: 'agent' }))
        .toMatchObject({ ok: false, errorCode: 'computer_session_required' });
      expect(await routes.dispatch('computer.target.get', request, voice))
        .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    } finally {
      await routes.dispose();
    }
  });
});
