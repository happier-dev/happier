import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { DeployFlowSceneModal, parseDeployFlowScene } = await import('./DeployFlowSceneSpecimen');
const { LookedAfterByField: CaretakerField } = await import('@happier-dev/plugin-ui/components');

/** The Machines "Looked after by" offers, the app's own first. */
const readCaretakerNames = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen.findAllByType(CaretakerField)[0]?.props.machines.map((machine: { name: string }) => machine.name);

afterEach(async () => {
  await standardCleanup();
  homes.reset();
});

describe('DeployFlowSceneSpecimen', () => {
  it('parses all supported deploy flow scenes and defaults unknown values to f-c1', () => {
    expect(parseDeployFlowScene(undefined)).toBe('f-c1');
    expect(parseDeployFlowScene('unknown')).toBe('f-c1');
    for (const scene of ['f-c1', 'f-d1', 'f-e1', 'f-e3', 'f-e6', 'f-e7', 'f-e9', 'f-e12', 'f-e14', 'f-e15', 'f-e16'] as const) {
      expect(parseDeployFlowScene(scene)).toBe(scene);
    }
  });

  it('mounts f-c1 with the primary Where radio target list and f-d1 without crashing on lifetime.onRetire', async () => {
    const setChrome = vi.fn();
    const where = await renderScreen(
      <DeployFlowSceneModal scene="f-c1" onClose={vi.fn()} setChrome={setChrome} />,
    );
    expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'card',
      header: 'question',
      screenKey: 'f-c1',
      title: 'Where should storefront run?',
    }));
    const whereText = where.getTextContent();
    expect(whereText).toContain('A machine you have');
    expect(whereText).toContain('Last used');
    expect(whereText).toContain('vps-1');
    expect(whereText).toContain('Online');
    expect(whereText).toContain('A new server');
    expect(whereText).toContain('Your own server');
    expect(whereText).toContain('Vercel');
    expect(whereText).toContain('Cloudflare Workers');
    expect(whereText).toContain('Railway');
    expect(whereText).toContain('Compare plans');
    expect(whereText).toContain('More platforms');
    await where.unmount();

    setChrome.mockClear();
    const serverId = await homes.addHome({
      name: 'maya-mbp',
      serverUrl: 'https://deploy-specimen-d1.test',
      accountId: 'account-owner',
      serverIdentityId: `srv_${'5'.repeat(32)}`,
      currentAccount: true,
    });
    const escapedManagedListCalls: unknown[] = [];
    const escapedHomeWrites: string[] = [];
    homes.answer(serverId, 'POST /v1/machines/managed/actions/list', {
      select: async (body) => {
        escapedManagedListCalls.push(body);
        return { status: 200, body: { machines: [] } };
      },
    });
    homes.answer(serverId, 'POST /v1/machines/machine-vps-1/content-key/transition', {
      select: async () => {
        escapedHomeWrites.push('POST /v1/machines/machine-vps-1/content-key/transition');
        return { status: 200, body: { ok: true } };
      },
    });
    const setup = await renderScreen(
      <DeployFlowSceneModal scene="f-d1" onClose={vi.fn()} setChrome={setChrome} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        const text = setup.getTextContent();
        expect(text).toContain('Looked after by');
        expect(readCaretakerNames(setup)).toEqual(['vps-1', 'maya-mbp']);
        expect(text).toContain('Restarts');
      }, { timeout: 10_000 });
    });
    // Overlay must intercept POST /v1/machines/managed/actions/list and GET /v1/machines, and fail closed on Home writes (R8 fix 1).
    expect(escapedManagedListCalls).toHaveLength(0);
    const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
    const machinesResponse = await runtimeFetch('https://deploy-specimen-d1.test/v1/machines', { method: 'GET' });
    expect(machinesResponse.status).toBe(200);
    const machinesPayload = (await machinesResponse.json()) as Array<{ id: string; metadata: string }>;
    expect(machinesPayload.map((row) => row.id)).toEqual(['machine-vps-1', 'machine-maya-mbp']);
    const vpsMetadata = Buffer.from(machinesPayload[0]!.metadata, 'base64').toString('utf8');
    expect(vpsMetadata).toContain('"host":"vps-1"');
    expect(vpsMetadata).toContain('"platform":"linux"');
    expect(vpsMetadata).not.toContain('tester.local');
    const blockedWrite = await runtimeFetch('https://deploy-specimen-d1.test/v1/machines/machine-vps-1/content-key/transition', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(blockedWrite.status).toBe(403);
    expect(escapedHomeWrites).toHaveLength(0);
    // Machine field reserves a 16x16 provider mark box without a grey "H" fallback letter while the bundled brand resolves (R8 fix 3, R9 fix 2).
    const providerMarkBox = setup.findByTestId('project-deployments.draft.machine.providerMark');
    expect(providerMarkBox).not.toBeNull();
    expect(providerMarkBox?.props.style).toEqual(expect.objectContaining({ width: 16, height: 16 }));
    expect(providerMarkBox?.findAllByType(await import('@/components/ui/text/Text').then((m) => m.Text))).toHaveLength(0);
    // Restarts dropdown restores both option descriptions (R9 fix 3).
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const restartsMenu = setup.findAllByType(DropdownMenu).find((node) => node.props.testID === 'project-deployments.draft.retention.menu');
    expect(restartsMenu).toBeDefined();
    expect(restartsMenu?.props.matchTriggerWidth).toBe(true);
    const restartItems = restartsMenu?.props.items as Array<{ id: string; subtitle?: string }>;
    expect(restartItems.find((item) => item.id === 'alwaysOn')?.subtitle).toContain('never stops on its own');
    expect(restartItems.find((item) => item.id === 'keep')?.subtitle).toContain('down while the machine is stopped');
    // Looked after by opens on the app's own Machine, not the Home (R7 fix 2); the person can choose another one,
    // and derives Happier Cloud pricing from the canonical HAPPIER_CLOUD_PLANS_CATALOG_V1 (R10 item 3).
    const { Dropdown } = await import('@happier-dev/plugin-ui/components');
    const { HAPPIER_CLOUD_PLANS_CATALOG_V1 } = await import('@happier-dev/protocol/plans/happierCloudPlansCatalog');
    const proPlan = HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans.find((plan) => plan.id === 'pro')!;
    const proMonthlyPrice = proPlan.prices.find((price) => price.interval === 'month')!;
    const lookedAfterField = setup.findByType(CaretakerField);
    expect(lookedAfterField.props.value).toEqual({ kind: 'machine', machineId: 'machine-vps-1' });
    expect(lookedAfterField.props.offer.homeName).toBe('Happier Cloud');
    expect(lookedAfterField.props.offer.kind).toBe('hosted');
    if (lookedAfterField.props.offer.kind === 'hosted') {
      expect(lookedAfterField.props.offer.price?.amountMinor).toBe(proMonthlyPrice.amountMinor);
      expect(lookedAfterField.props.offer.extraServerPrice?.amountMinor).toBe(
        HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.extraManagedServer.amountMinor,
      );
    }
    const lookedAfterDropdown = lookedAfterField.findByType(Dropdown);
    const homeGroup = lookedAfterDropdown.props.groups
      ?.find((group) => group.id === 'home');
    const homeItem = homeGroup?.items.find((item) => item.id === 'home');
    expect(homeItem?.price).toBe('+$4/mo');
    expect(homeItem?.price).not.toBe('$12/mo');
    expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'card',
      header: 'question',
      screenKey: 'f-d1',
    }));
    const lastChrome = setChrome.mock.calls.at(-1)?.[0];
    const footerChildren = React.Children.toArray(lastChrome?.footer?.props?.children);
    const primaryButton = footerChildren[0] as React.ReactElement<{ title?: string; disabled?: boolean }> | undefined;
    expect(primaryButton?.props?.title).toBe('Deploy');
    expect(primaryButton?.props?.disabled).toBe(false);
    const setupText = setup.getTextContent();
    expect(setupText).not.toContain('Needs an online Machine to continue');
    expect(setupText).not.toContain('Couldn’t check whether this Machine can host deploys');
    expect(setupText).not.toContain('Review setup');
    expect(setupText).not.toContain('no extra cost');
    expect(setupText).not.toContain('The machine never stops on its own');
    expect(setupText).not.toContain('fathom/storefront');
    expect(setupText).toContain('vps-1');
    expect(setupText).toContain('Online');
    expect(setupText).toContain('Looked after by');
    expect(setupText).toContain('Restarts');
    expect(setupText).toContain('Environment');
    expect(setupText).toContain('Who may deploy');
    expect(setupText).not.toContain('main (default)');
    expect(setupText).toContain('Railpack');
    expect(setupText).toContain('Railpack found Next.js 15');
    expect(setupText).toContain('More build settings');
    expect(setup.findByTestId('project-deployments.draft.hostUnchecked')).toBeNull();
    expect(setup.findByTestId('project-deployments.draft.result')).toBeNull();
    expect(setup.findByTestId('project-deployments.draft.retention.trigger')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.pair.build')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.pair.railpack')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.pair.target')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.pair.environment')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.pair.restarts')).not.toBeNull();
    expect(setup.findByTestId('project-deployments.draft.railpack.moreSettings')).not.toBeNull();
    const { HappierField } = await import('@happier-dev/plugin-ui/presentation');
    const fieldLabels = setup.findAllByType(HappierField).map((node) => node.props.label);
    expect(fieldLabels).toEqual(expect.arrayContaining([
      'Branch',
      'Build with',
      'Start command',
      'Port',
      'Machine',
      'Looked after by',
      'Environment',
      'Who may deploy',
      'Restarts',
      'Production',
    ]));
    await setup.unmount();
  });

  it('serves e2ee-encrypted machine rows for f-d1 on an e2ee Account and keeps them online past t+120s', async () => {
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { isMachineOnlineV1 } = await import('@happier-dev/protocol/machines/machineReachabilityV1');
    const { isMachineOnline } = await import('@/utils/sessions/machineUtils');
    const { storage } = await import('@/sync/domains/state/storage');
    const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { t } = await import('@/text');

    // Step B title and subtitle match lab f-b1 (R9 fix 5, R10 item 2).
    expect(t('newApp.startTitle')).toBe('What do you want to deploy?');
    expect(t('newApp.startDescription')).toBe('Your code, something already built, or an app from the catalog.');

    const accountId = 'account-e2ee-owner';
    const credentials = {
      token: createAccountTokenForTests(accountId, { currentAccount: true }),
      secret: Buffer.alloc(32, 7).toString('base64url'),
    };
    const serverId = await homes.addHome({
      name: 'e2ee-home',
      serverUrl: 'https://deploy-specimen-d1-e2ee.test',
      accountId,
      serverIdentityId: `srv_${'6'.repeat(32)}`,
      accountEncryptionMode: 'e2ee',
      credentials,
      currentAccount: true,
    });
    const escapedHomeWrites: string[] = [];
    homes.answer(serverId, 'POST /v1/machines/machine-vps-1/content-key/transition', {
      select: async () => {
        escapedHomeWrites.push('transition');
        return { status: 200, body: { ok: true } };
      },
    });

    const setup = await renderScreen(
      <DeployFlowSceneModal scene="f-d1" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        const text = setup.getTextContent();
        expect(text).toContain('vps-1');
        expect(readCaretakerNames(setup)).toEqual(['vps-1', 'maya-mbp']);
        expect(text).toContain('Restarts');
      }, { timeout: 10_000 });
    });

    const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
    const machinesResponse = await runtimeFetch('https://deploy-specimen-d1-e2ee.test/v1/machines', { method: 'GET' });
    expect(machinesResponse.status).toBe(200);
    const rows = (await machinesResponse.json()) as Array<{
      id: string;
      metadata: string;
      dataEncryptionKey: string | null;
      active: boolean;
      activeAt: number;
      presenceProtocolVersion?: 1;
      access?: { resourceMode?: string };
    }>;
    expect(rows.map((row) => row.id)).toEqual(['machine-vps-1', 'machine-maya-mbp']);
    // Must be encrypted for e2ee Accounts (not plain) so syncMachines never shows "Locked machine".
    const futureMs = Date.now() + 120_000;
    for (const row of rows) {
      expect(row.dataEncryptionKey).toBeNull();
      expect(row.access?.resourceMode).toBe('e2ee');
      expect(row.presenceProtocolVersion).toBe(1);
      // Must stay online well past the 60s grace window (t+120s), both on wire and in hydrated store.
      expect(isMachineOnlineV1(row, futureMs)).toBe(true);
      const hydrated = storage.getState().machines[row.id];
      expect(hydrated).toBeDefined();
      expect(isMachineOnline(hydrated!, futureMs)).toBe(true);
    }

    // Verify metadata decrypts cleanly with the Account's real encryption codec.
    const account = await captureLazyActionAccountContext(serverId);
    try {
      const { encryption } = await account.resolveAccountEncryption();
      expect(encryption).not.toBeNull();
      const codec = await encryption!.openEncryption(null);
      const [vpsMeta] = await codec.decrypt([decodeBase64(rows[0]!.metadata, 'base64')]);
      const [mayaMeta] = await codec.decrypt([decodeBase64(rows[1]!.metadata, 'base64')]);
      expect(vpsMeta).toEqual(expect.objectContaining({ host: 'vps-1', displayName: 'vps-1', platform: 'linux' }));
      expect(mayaMeta).toEqual(expect.objectContaining({ host: 'maya-mbp', displayName: 'maya-mbp', platform: 'darwin' }));
    } finally {
      account.dispose();
    }

    const blockedWrite = await runtimeFetch('https://deploy-specimen-d1-e2ee.test/v1/machines/machine-vps-1/content-key/transition', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(blockedWrite.status).toBe(403);
    expect(escapedHomeWrites).toHaveLength(0);
    await setup.unmount();
  });

  it('mounts f-e12 framed in ModalCardFrame without duplicate header or footer and with all three error lines tinted', async () => {
    const setChrome = vi.fn();
    const partial = await renderScreen(
      <DeployFlowSceneModal scene="f-e12" onClose={vi.fn()} setChrome={setChrome} />,
    );
    expect(setChrome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'card',
      header: 'question',
      screenKey: 'f-e12',
      title: 'Couldn’t deploy storefront',
    }));
    expect(partial.findByTestId('deploy-scene.partial')).not.toBeNull();
    expect(partial.findByTestId('deploy-scene.partial.title')).toBeNull();
    expect(partial.findByTestId('deploy-scene.partial.footer')).toBeNull();
    const partialLog = partial.findByTestId('deploy-scene.partial.log');
    const partialLogStyle = [partialLog?.props.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
    expect(partialLogStyle.some((part) => part.gap === 0 && part.paddingVertical === 10 && part.paddingHorizontal === 20)).toBe(true);
    for (const index of [1, 2, 3]) {
      const logLine = partial.findByTestId(`deploy-scene.partial.log.error.${index}`);
      expect(logLine?.props.numberOfLines).toBe(1);
      const flatStyle = [logLine?.props.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
      expect(flatStyle.some((part) => part.fontSize === 12)).toBe(true);
      expect(flatStyle.some((part) => part.lineHeight === 18)).toBe(true);
    }
    expect(partial.getTextContent()).toContain('Created on Vercel');
    expect(partial.getTextContent()).toContain('Saved in Happier');
    expect(partial.getTextContent()).toContain('Stays until');
    await partial.unmount();
  });

  it('mounts f-e1, f-e3, f-e6, f-e7, f-e9 without duplicate inner header and with real log lines', async () => {
    const { t } = await import('@/text');
    const cases: ReadonlyArray<Readonly<{ scene: 'f-e1' | 'f-e3' | 'f-e6' | 'f-e7' | 'f-e9'; expectedLog: string; head: Readonly<{ title: string; subtitle?: string }> }>> = [
      { scene: 'f-e1', expectedLog: 'Compiled successfully in 16.9s', head: { title: t('newApp.deploy.liveDeploying', { name: 'storefront' }), subtitle: t('newApp.deploy.liveMachineDeploys', { builder: 'vps-ams', what: 'main', version: 'b81e0d4' }) } },
      { scene: 'f-e3', expectedLog: 'Cancel requested by you', head: { title: t('projects.deployments.deployCanceledLine'), subtitle: t('projects.deployments.deployCanceledBody', { name: 'Production' }) } },
      { scene: 'f-e6', expectedLog: 'connection to vps-ams lost', head: { title: t('newApp.deploy.liveDeploying', { name: 'storefront' }) } },
      { scene: 'f-e7', expectedLog: 'Running "vercel build"', head: { title: t('newApp.deploy.liveDeploying', { name: 'storefront' }) } },
      { scene: 'f-e9', expectedLog: 'Health: database unreachable', head: { title: t('projects.deployments.receipt.couldntDeployApp', { app: 'storefront' }) } },
    ];
    for (const entry of cases) {
      const setChrome = vi.fn();
      const screen = await renderScreen(
        <DeployFlowSceneModal scene={entry.scene} onClose={vi.fn()} setChrome={setChrome} />,
      );
      await act(async () => {
        await vi.waitFor(() => {
          expect(screen.getTextContent()).toContain(entry.expectedLog);
        }, { timeout: 10_000 });
      });
      expect(screen.findByTestId('project-deployments.environment.run.title')).toBeNull();
      // The sheet's head is what the card reports about its own run, never a title the specimen types (UI-FIDELITY-R5 D11).
      expect(setChrome.mock.calls.at(-1)?.[0]).toMatchObject(entry.head);
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.overviewStatus.runLogWaiting'));
      expect(screen.getTextContent()).not.toContain('Nothing changed.');
      await screen.unmount();
    }
  });

  it('mounts f-e14, f-e15, f-e16 with populated live URL / DNS pending and Version, Commit, Deployed facts', async () => {
    const live = await renderScreen(
      <DeployFlowSceneModal scene="f-e14" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(live.getTextContent()).toContain('storefront-fathom.vercel.app');
      }, { timeout: 10_000 });
    });
    const liveText = live.getTextContent();
    expect(liveText).toContain('b81e0d4');
    expect(liveText).toContain('fix(api): retry the Stripe webhook once');
    expect(liveText).toContain('Just now · took 2 min');
    expect(liveText).not.toContain('by you');
    expect(liveText).not.toContain('Serving now');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { Icon } = await import('@/components/ui/icons/Icon');
    const openButton = live.findAllByType(RoundButton).find((node) => node.props.testID === 'newApp.deploy.live.open');
    expect(openButton?.props.display).toBe('secondary');
    expect(openButton?.props.size).toBe('small');
    expect(openButton?.findAllByType(Icon).some((node) => node.props.name === 'arrow-square-out')).toBe(true);
    await live.unmount();

    const noAddress = await renderScreen(
      <DeployFlowSceneModal scene="f-e15" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(noAddress.getTextContent()).toContain('b81e0d4');
      }, { timeout: 10_000 });
    });
    const noAddressText = noAddress.getTextContent();
    expect(noAddressText).toContain('vps-ams');
    expect(noAddressText).toContain('Add an address');
    expect(noAddressText).toContain('fix(api): retry the Stripe webhook once');
    expect(noAddressText).toContain('Just now · took 3 min');
    expect(noAddressText).not.toContain('by you');
    await noAddress.unmount();

    const dnsPending = await renderScreen(
      <DeployFlowSceneModal scene="f-e16" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(dnsPending.getTextContent()).toContain('shop.fathom.dev');
      }, { timeout: 10_000 });
    });
    const dnsText = dnsPending.getTextContent();
    expect(dnsText).toContain('storefront-fathom.vercel.app');
    expect(dnsText).toContain('DNS pending');
    expect(dnsText).toContain('Check again');
    const checkAgainButton = dnsPending.findByTestId('newApp.deploy.live.checkAgain');
    expect(checkAgainButton).not.toBeNull();
    expect(dnsText).toContain('b81e0d4');
    expect(dnsText).toContain('fix(api): retry the Stripe webhook once');
    await dnsPending.unmount();
  });

  it('numbers log band lines from real offsets (f-e1: 4..9, f-e6: 21..23) and wires Fix 9 live result controls', async () => {
    const { NativeLogLines } = await import('@/components/machines/services/MachineServiceLogs');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const e1 = await renderScreen(
      <DeployFlowSceneModal scene="f-e1" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(e1.getTextContent()).toContain('Compiled successfully in 16.9s');
      }, { timeout: 10_000 });
    });
    const e1Props = e1.findByType(NativeLogLines).props as React.ComponentProps<typeof NativeLogLines>;
    expect(e1Props.lines.map((line) => line.number)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(e1Props.tailReserved).toBe(false);
    expect(e1Props.tailTone).toBe('secondary');
    expect(e1Props.tailDimOldest).toBe(false);
    await e1.unmount();

    const e6 = await renderScreen(
      <DeployFlowSceneModal scene="f-e6" onClose={vi.fn()} setChrome={vi.fn()} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(e6.getTextContent()).toContain('connection to vps-ams lost');
      }, { timeout: 10_000 });
    });
    const e6Props = e6.findByType(NativeLogLines).props as React.ComponentProps<typeof NativeLogLines>;
    expect(e6Props.lines.map((line) => line.number)).toEqual([21, 22, 23]);
    expect(e6Props.tailReserved).toBe(false);
    await e6.unmount();

    const setChrome = vi.fn();
    const e16 = await renderScreen(
      <DeployFlowSceneModal scene="f-e16" onClose={vi.fn()} setChrome={setChrome} />,
    );
    await act(async () => {
      await vi.waitFor(() => {
        expect(e16.getTextContent()).toContain('shop.fathom.dev');
      }, { timeout: 10_000 });
    });
    // Check again uses ghost small RoundButton (DEPLOY-R5-ACCEPT-1206 fix 6).
    const checkAgainButtons = e16
      .findAllByType(RoundButton)
      .filter((node) => node.props.testID === 'newApp.deploy.live.checkAgain');
    expect(checkAgainButtons).toHaveLength(1);
    expect(checkAgainButtons[0]?.props.size).toBe('small');
    expect(checkAgainButtons[0]?.props.display).toBe('ghost');
    // The card's own Deploy log link is the only one: the sheet's footer never says it a second time (UI-FIDELITY-R5 D11).
    const lastChrome = setChrome.mock.calls.at(-1)?.[0];
    expect(lastChrome?.footer?.props?.lead).toBeUndefined();
    expect(lastChrome?.footer?.props?.noteAction).toBeUndefined();
    await e16.unmount();
  });
});
