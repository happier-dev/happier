import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  MachineReachabilityObservationV1Schema,
  MachineReachabilityPlanV1Schema,
  MachineReachabilityPostureV1Schema,
} from '@happier-dev/protocol';

import { MachinePagePinnedBarContext, createMachinePagePinnedBarSlot } from '@/components/machines/page/machinePagePinnedBar';
import { renderScreen } from '@/dev/testkit';
import { Modal, ModalProvider } from '@/modal';

import { MachineNetworkView, type MachineNetworkViewModel } from './MachineNetworkSection';
import { presentMachineNetwork } from './networkSurface';
import type { MachineNetworkReview } from './useMachineNetworkReview';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

describe('Machine → Network: what the person pressed for is in view', () => {
  const selection = { provider: { kind: 'builtin' as const, id: 'tailscale' }, config: {}, credentialRefs: [] };
  const posture = MachineReachabilityPostureV1Schema.parse({
    revision: 3,
    management: { providers: [], publicSsh: { kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0'] } },
    defaultServiceIngress: { kind: 'none' },
  });
  const observation = MachineReachabilityObservationV1Schema.parse({
    revision: 7, management: { daemon: 'ready', providers: [], publicSsh: 'open' }, ingress: [],
    privateNetworks: [{ provider: selection.provider, networkIdentity: 'tail3c1', displayName: 'tail3c1', dnsName: 'shop-prod.tail3c1.ts.net', addresses: ['100.101.7.12'],
      state: 'ready', interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: true }],
  });
  const change = { kind: 'privateNetwork' as const, intent: 'leave' as const, selection };
  const leavePlan = MachineReachabilityPlanV1Schema.parse({ reviewedPlanDigest: 'b'.repeat(64), basis: {
    machineId: 'shop-prod', installationId: 'installation-a', currentSelections: [selection], currentPostureRevision: 3,
    change, occurrences: [], recipePlans: [] } });
  const approval = { artifactId: 'network-approval', onExecuted: async () => 'ignored' as const };
  const settled: MachineNetworkReview = { kind: 'settled', result: {
    status: 'applied', machineId: 'shop-prod', metadataVersion: 4, posture, selections: [], observation } };
  const refused: MachineNetworkReview = { kind: 'failed', plan: null,
    failure: { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' } };

  async function open(phone: boolean, review: MachineNetworkReview) {
    const slot = createMachinePagePinnedBarSlot();
    const reveal = vi.fn();
    const onApply = vi.fn();
    const onCancel = vi.fn();
    const read = { kind: 'settled' } as const;
    const network: MachineNetworkViewModel = { read, approval: null, refresh: vi.fn(async () => {}),
      ...presentMachineNetwork({ facts: { posture, selections: [], observation }, read, reachable: true }) };
    const element = (next: MachineNetworkReview) => (
      <ModalProvider>
        <MachinePagePinnedBarContext.Provider value={phone ? slot : null}>
          <MachineNetworkView network={network} machineName="shop-prod" online onOpenSecurity={vi.fn()} controls={{
            review: next, draft: null, onDraft: vi.fn(), onPrepare: vi.fn(), onPrepareChange: vi.fn(), onApply, onCancel, onOpenApproval: vi.fn() }} />
        </MachinePagePinnedBarContext.Provider>
      </ModalProvider>
    );
    const screen = await renderScreen(element(review), { createNodeMock: ({ props }) =>
      props.testID === 'machine-network-review-foot' ? { scrollIntoView: reveal } : null });
    const onPage = (testID: string) => screen.findByTestId('machine-network')?.findAll((node) => node.props.testID === testID).length !== 0;
    const shown = (testID: string) => screen.findAllByTestId(testID).length > 0;
    return { screen, slot, reveal, onApply, onCancel, onPage, shown, show: (next: MachineNetworkReview) => screen.update(element(next)) };
  }

  it('opens a phone review with its warning beside its button, keeps a refusal there and shows the result on the page', async () => {
    const page = await open(true, { kind: 'idle' });
    await page.show({ kind: 'preparing', change, approval: null });
    await page.show({ kind: 'review', plan: leavePlan });
    expect(page.shown('machine-network-tailnet-warning')).toBe(true);
    expect(page.onPage('machine-network-tailnet-warning')).toBe(false);
    // Nothing to confirm stands on the page while its warning is elsewhere.
    expect(page.slot.get()).toBeNull();
    await page.screen.pressByTestIdAsync('machine-network-apply');
    expect(page.onApply).toHaveBeenCalledOnce();
    await page.screen.pressByTestIdAsync('machine-network-cancel');
    expect(page.onCancel).toHaveBeenCalledOnce();

    await page.show(refused);
    expect(page.shown('machine-network-review-failed')).toBe(true);
    expect(page.onPage('machine-network-review-failed')).toBe(false);
    expect(page.reveal).not.toHaveBeenCalled();

    await page.show(settled);
    expect(page.onPage('machine-network-settled')).toBe(true);
    expect(page.reveal).toHaveBeenCalledOnce();
  });

  it('closing the phone review cancels it, but a tap outside never loses a change that is being made', async () => {
    const page = await open(true, { kind: 'review', plan: leavePlan });
    const sheet = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
    expect(sheet?.onDismissRequest?.('shared')).toBe(true);
    sheet?.onRequestClose?.();
    expect(page.onCancel).toHaveBeenCalledOnce();
    await page.show({ kind: 'applying', plan: leavePlan, approval: null });
    expect(sheet?.onDismissRequest?.('shared')).toBe(false);
    await page.show({ kind: 'idle' });
    expect(page.shown('machine-network-tailnet-warning')).toBe(false);
  });

  it('keeps a phone review on the page once it waited for an approval', async () => {
    const page = await open(true, { kind: 'preparing', change, approval: null });
    await page.show({ kind: 'preparing', change, approval });
    expect(page.onPage('machine-network-approval')).toBe(true);
    await page.show({ kind: 'review', plan: leavePlan });
    expect(page.onPage('machine-network-tailnet-warning')).toBe(true);
    expect(page.reveal).toHaveBeenCalledTimes(2);
  });

  it('brings each step of a wide review into view, and nothing while it only applies', async () => {
    const page = await open(false, { kind: 'idle' });
    expect(page.reveal).not.toHaveBeenCalled();
    await page.show({ kind: 'preparing', change, approval: null });
    expect(page.reveal).toHaveBeenCalledTimes(1);
    await page.show({ kind: 'review', plan: leavePlan });
    expect(page.onPage('machine-network-tailnet-warning')).toBe(true);
    expect(page.reveal).toHaveBeenCalledTimes(2);
    await page.show({ kind: 'applying', plan: leavePlan, approval: null });
    expect(page.reveal).toHaveBeenCalledTimes(2);
    await page.show(refused);
    expect(page.onPage('machine-network-review-failed')).toBe(true);
    expect(page.reveal).toHaveBeenCalledTimes(3);
  });
});
