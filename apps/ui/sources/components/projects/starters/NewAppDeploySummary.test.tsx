import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { DeploymentDraftFrame } from '@/components/projects/deployments/DeploymentEnvironmentDraft';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

const { NewAppDeploySummary } = await import('./NewAppDeploySteps');
const { Icon } = await import('@/components/ui/icons/Icon');

function makeFrame(
  overrides: Partial<DeploymentDraftFrame> = {},
): DeploymentDraftFrame {
  return {
    step: 'configure',
    runsOn: null,
    source: null,
    appName: 'invoices',
    refused: false,
    created: false,
    handedOff: false,
    handoff: null,
    secondary: null,
    primary: {
      title: 'Review',
      disabled: false,
      loading: false,
      testID: 'project-deployments.draft.review',
    },
    press: () => {},
    back: () => {},
    toWhere: () => {},
    ...overrides,
  };
}

describe('NewAppDeploySummary marks (DESIGN-LAB-COMPARE-1129 item 4)', () => {
  afterEach(() => {
    standardCleanup();
  });

  it('renders the canonical repository glyph on Source for a repository source and omits it for non-repository sources', async () => {
    const repoScreen = await renderScreen(
      <NewAppDeploySummary
        phone={false}
        source={{ title: 'acme/invoices', note: 'GitHub', kind: 'repository' }}
        frame={makeFrame({
          step: 'where',
          source: { title: 'acme/invoices', note: 'GitHub', repository: true },
        })}
        onChangeSource={() => {}}
      />,
    );
    const sourceRow = repoScreen.findHostByTestId('newApp.deploy.summary.source');
    expect(sourceRow).not.toBeNull();
    const repoIcons = sourceRow!.findAllByType(Icon).map((node) => node.props.name);
    expect(repoIcons).toContain('git-branch');
    await repoScreen.unmount();

    const frameOnlyRepoScreen = await renderScreen(
      <NewAppDeploySummary
        phone={false}
        source={{ title: 'acme/invoices', note: 'GitHub' }}
        frame={makeFrame({
          step: 'where',
          source: { title: 'acme/invoices', note: 'GitHub', repository: true },
        })}
        onChangeSource={() => {}}
      />,
    );
    const frameOnlyIcons = frameOnlyRepoScreen
      .findHostByTestId('newApp.deploy.summary.source')!
      .findAllByType(Icon)
      .map((node) => node.props.name);
    expect(frameOnlyIcons).toContain('git-branch');
    await frameOnlyRepoScreen.unmount();

    const plainScreen = await renderScreen(
      <NewAppDeploySummary
        phone={false}
        source={{ title: 'Your description', note: 'suggestions' }}
        frame={null}
        onChangeSource={() => {}}
      />,
    );
    const plainIcons = plainScreen
      .findHostByTestId('newApp.deploy.summary.source')!
      .findAllByType(Icon);
    expect(plainIcons).toHaveLength(0);
    await plainScreen.unmount();
  });

  it('renders the canonical PluginMark on Runs on for a platform target and the machine glyph for a machine target', async () => {
    const platformScreen = await renderScreen(
      <NewAppDeploySummary
        phone={false}
        source={{ title: 'acme/invoices', note: 'GitHub', kind: 'repository' }}
        frame={makeFrame({
          step: 'configure',
          runsOn: {
            kind: 'platform',
            title: 'Cloudflare Pages',
            pluginId: 'happier.deploy.cloudflare',
          },
        })}
        onChangeSource={() => {}}
      />,
    );
    const runsOnRow = platformScreen.findHostByTestId('newApp.deploy.summary.runsOn');
    expect(runsOnRow).not.toBeNull();
    const marks = runsOnRow!.findAll(
      (node) =>
        node.props?.pluginId === 'happier.deploy.cloudflare' &&
        node.props?.title === 'Cloudflare Pages' &&
        node.props?.size === 'glyph',
    );
    expect(marks.length).toBeGreaterThan(0);
    await platformScreen.unmount();

    const machineScreen = await renderScreen(
      <NewAppDeploySummary
        phone={false}
        source={{ title: 'acme/invoices', note: 'GitHub', kind: 'repository' }}
        frame={makeFrame({
          step: 'configure',
          runsOn: { kind: 'machine', title: 'hetzner-fsn1' },
        })}
        onChangeSource={() => {}}
      />,
    );
    const machineRow = machineScreen.findHostByTestId('newApp.deploy.summary.runsOn');
    expect(machineRow).not.toBeNull();
    expect(machineRow!.findAll((node) => node.props?.pluginId != null)).toHaveLength(0);
    expect(machineRow!.findAllByType(Icon).map((node) => node.props.name)).toContain('hard-drives');
    await machineScreen.unmount();
  });
});
