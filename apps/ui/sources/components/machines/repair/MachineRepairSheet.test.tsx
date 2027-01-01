import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { MachineRepairSheetView } = await import('./MachineRepairSheet');
const { MachineRepairRowView } = await import('./MachineRepairRow');
const { t } = await import('@/text');

afterEach(() => standardCleanup());

const PUBLIC_KEY = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA${'A'.repeat(42)}`;
const HOST_KEY = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB${'B'.repeat(42)}`;
const HINT = 'alwaysOnLookAfter.repair.brokerHostKeyHint';

it.each([
    { state: 'host_key_changed', message: t('alwaysOnLookAfter.repair.identityChanged', { home: 'Homelab' }) },
    { state: 'authentication_failed', message: t('machineMaintenance.repairAuthenticationFailed') },
] as const)('shows $state from Home and offers to set up Broker repair while offline', async ({ state, message }) => {
    const nothing = () => undefined;
    const screen = await renderScreen(<MachineRepairRowView machineName="hetzner-vps" homeName="Homelab" online={false}
        read={{ kind: 'state', state: { state, broker: { installationId: 'installation' } } }} press={null}
        onRetry={nothing} onSetUp={nothing} onTurnOff={nothing} onRestart={nothing} onReboot={nothing} onOpenSetup={null} />);
    expect(screen.getTextContent()).toContain(message);
    const setUp = screen.root.findAll(node => node.props.testID === 'machine-detail.response.repair.setUp'
        && typeof node.props.onPress === 'function')[0]!;
    expect(setUp.props.disabled).toBe(false);
});

it.each([
    { outcome: 'service_failed', message: 'alwaysOnLookAfter.repair.serviceDownNoReboot', offers: 'machine-repair.submit' },
    { outcome: 'service_active', message: 'alwaysOnLookAfter.repair.serviceRuns', offers: 'machine-repair.done' },
] as const)('shows $outcome alongside the cleanup warning and offers $offers', async ({ outcome, message, offers }) => {
    const footers: React.ReactNode[] = [];
    const nothing = () => undefined;
    const phase = { kind: 'broker-command', command: 'install-command', publicKey: PUBLIC_KEY,
        refusal: null, pending: false, effect: { outcome, cleanupWarning: true } } as const;
    const screen = await renderScreen(<MachineRepairSheetView mode="install" machineName="hetzner-vps" homeName="Homelab" online
        replacesAccess={false} broker={{ installationId: 'installation' }} address="VPS.example.com" port="22"
        phase={phase} onAddress={nothing} onPort={nothing} onInstall={nothing}
        onRemove={nothing} onAdminAccess={nothing} onClose={nothing}
        setChrome={chrome => { if (chrome && 'footer' in chrome) footers.push(chrome.footer); }} />);
    expect(screen.getTextContent()).toContain(t(message));
    expect(screen.getTextContent()).toContain(t('alwaysOnLookAfter.repair.cleanupLeft', { home: 'Homelab' }));
    const footer = await renderScreen(<>{footers.at(-1)}</>);
    expect(['machine-repair.submit', 'machine-repair.done'].filter(id => footer.root.findAll(node => node.props.testID === id).length > 0)).toEqual([offers]);
});

it.each([
    { broker: { installationId: 'installation' }, message: 'alwaysOnLookAfter.repair.serviceDownNoReboot', reboot: false },
    { broker: undefined, message: 'alwaysOnLookAfter.repair.serviceDown', reboot: true },
] as const)('advises the reboot button only where the row has one ($reboot)', async ({ broker, message, reboot }) => {
    const nothing = () => undefined;
    const screen = await renderScreen(<MachineRepairRowView machineName="hetzner-vps" homeName="Homelab" online={false}
        read={{ kind: 'state', state: { state: 'ready', broker } }} press={{ command: 'restart', kind: 'settled', effect: { outcome: 'service_failed' } }}
        onRetry={nothing} onSetUp={nothing} onTurnOff={nothing} onRestart={nothing} onReboot={nothing} onOpenSetup={null} />);
    expect(screen.getTextContent()).toContain(t(message));
    expect(screen.root.findAll(node => node.props.testID === 'machine-detail.response.repair.reboot').length > 0).toBe(reboot);
});

it('says which line to paste, and offers the restart only with that line', async () => {
    const onActivate = vi.fn();
    const footers: React.ReactNode[] = [];
    const nothing = () => undefined;
    const screen = await renderScreen(<MachineRepairSheetView mode="install" machineName="hetzner-vps" homeName="Homelab" online replacesAccess={false}
        broker={{ installationId: 'installation' }} address="VPS.example.com" port="22"
        phase={{ kind: 'broker-command', command: 'install-command', publicKey: PUBLIC_KEY, refusal: null, pending: false }}
        onAddress={nothing} onPort={nothing} onInstall={nothing} onActivate={onActivate} onRemove={nothing} onAdminAccess={nothing} onClose={nothing}
        setChrome={chrome => { if (chrome && 'footer' in chrome) footers.push(chrome.footer); }} />);
    const paste = async (value: string) => act(async () => screen.root.findAll(node => node.props.testID === 'machine-repair.hostKey'
        && typeof node.props.onChangeText === 'function')[0]!.props.onChangeText(value));
    const restart = async () => {
        const footer = await renderScreen(<>{footers.at(-1)}</>);
        const button = footer.root.findAll(node => node.props.testID === 'machine-repair.submit' && typeof node.props.onPress === 'function')[0]!;
        if (!button.props.disabled) await act(async () => button.props.onPress());
    };
    const alerts = () => screen.root.findAll(node => node.props.issue === t(HINT));

    expect(screen.getTextContent()).toContain(t(HINT));
    expect(alerts()).toHaveLength(0);
    await paste(`[sudo] password for leeroy:\n${HOST_KEY}`);
    expect(alerts().length).toBeGreaterThan(0);
    await restart();
    expect(onActivate).not.toHaveBeenCalled();

    await paste(` ${HOST_KEY}\n`);
    expect(alerts()).toHaveLength(0);
    await restart();
    const target = onActivate.mock.calls[0]![0];
    expect(target).toMatchObject({ address: 'vps.example.com', port: 22, hostKey: HOST_KEY, publicKey: PUBLIC_KEY });
    expect(screen.getTextContent()).toContain(target.fingerprint);
});
