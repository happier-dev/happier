import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { MachineRepairSheetView } = await import('./MachineRepairSheet');
const { t } = await import('@/text');

afterEach(() => standardCleanup());

const PUBLIC_KEY = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA${'A'.repeat(42)}`;
const HOST_KEY = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB${'B'.repeat(42)}`;
const HINT = 'alwaysOnLookAfter.repair.brokerHostKeyHint';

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
