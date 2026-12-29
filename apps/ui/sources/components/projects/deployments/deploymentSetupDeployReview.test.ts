import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
import { DeploymentApprovalReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';

import {
  readDeployReviewNews,
  readPlatformDeploySubject,
  setupShowedDeployReview,
  type DeploySetupFacts,
} from './deploymentSetupDeployReview';

const SHOWN: DeploySetupFacts = {
  environmentId: 'env-1',
  targetLinkId: 'link-1',
  machineId: 'builder',
  sourceMethod: 'upload',
  ref: 'main',
  renderedProviderAccount: { providerAccountId: 'team', credentialAccountId: 'credential' },
};
const input = {
  serverId: 'srv',
  environmentId: 'env-1',
  targetLinkId: 'link-1',
  sourceMethod: 'upload',
};
const plugin = { pluginId: 'happier.deploy.vercel', localId: 'runtime' };

/** The carried review a platform host returns for Deploy (contributedDeploymentTargetForHost prepare), as the executor wraps it. */
function platformPreview(
  overrides: Readonly<{
    review?: Record<string, unknown>;
    platform?: Record<string, unknown>;
    preview?: Record<string, unknown>;
    stepMachineId?: string;
  }> = {},
) {
  return {
    actionId: 'deployments.deploy',
    actionArgs: input,
    summary: 'Deploy main at 4ce40d5.',
    deploymentReview: {
      summary: 'Deploy main at 4ce40d5.',
      sourceIntent: {
        kind: 'repository',
        projectSourceId: 'source-1',
        sourceRevision: 1,
        sha: '4ce40d5'.padEnd(40, '0'),
      },
      sourceMethod: 'upload',
      platform: {
        targetLinkRevision: 1,
        credentialPrincipal: {
          kind: 'account',
          accountId: 'owner',
          purpose: { consumer: plugin, purpose: 'manage' },
          target: {
            kind: 'account',
            account: { service: plugin, accountId: 'credential' },
          },
        },
        providerIdentity: {
          providerAccountId: 'team',
          providerResourceId: 'field-guide-site',
          providerEnvironment: 'production',
        },
        providerEnvironment: {
          kind: 'native',
          selection: { kind: 'production' },
        },
        ...overrides.platform,
      },
      controllerMachineId: 'builder',
      ...overrides.review,
    },
    hostReviewedChildren: {
      children: [
        {
          action: plugin,
          role: 'deploy.source',
          input: {
            machineId: overrides.stepMachineId ?? 'builder',
            projectSourceId: 'source-1',
          },
        },
        { action: plugin, role: 'deploy.observe' },
      ],
    },
    ...overrides.preview,
  };
}
const REPOSITORY = { kind: 'github', deployment: 'https://github.com', repository: 'hapier-qa/field-guide-site' };
/** A Machine target's inspected review (deploymentReviewV1), as a Compose deploy carries it. */
const machineReview = () => DeploymentApprovalReviewV1Schema.parse({ inspection: 'complete',
  environment: { id: 'env-1', name: 'Production' },
  revision: { kind: 'stored', contentRevision: 2, composeDigest: `sha256:${'c'.repeat(64)}` },
  machineId: 'builder',
  services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null },
    restartPolicy: 'unless-stopped', healthcheck: 'configured', ports: [], mounts: [] }],
  risks: [{ kind: 'privileged', service: 'web' }],
  target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } });
const ask = (preview: unknown, actionInput: unknown = input) =>
  setupShowedDeployReview(
    { actionId: 'deployments.deploy', input: actionInput, preview },
    SHOWN,
  );

describe('setupShowedDeployReview (Deploy an app: Setup is the review, R6 D4)', () => {
  it.each([null, undefined, 'deploy', 1, false, []].map(preview => ({ preview })))('asks about a non-object preview ($preview)', ({ preview }) => {
    const request = { actionId: 'deployments.deploy', input, preview };
    expect(readDeployReviewNews(request, SHOWN)).toEqual([{ kind: 'other' }]);
    expect(setupShowedDeployReview(request, SHOWN)).toBe(false);
  });

  it('accepts only the exact provider notice rendered before this press', () => {
    const notice = 'Uploads build on the controller using the pinned toolchain.';
    const preview = (reviewNotice: string) => platformPreview({
      platform: { preparedNative: { projectName: 'field-guide-site', reviewNotice } },
    });
    const request = (reviewNotice: string) => ({ actionId: 'deployments.deploy', input, preview: preview(reviewNotice) });
    const shown = { ...SHOWN, renderedProviderNotice: notice };
    expect(setupShowedDeployReview(request(notice), shown)).toBe(true);
    expect(setupShowedDeployReview(request(notice), SHOWN)).toBe(false);
    expect(setupShowedDeployReview(request(`${notice} New provider conditions apply.`), shown)).toBe(false);
  });

  it('names every fact Setup did not show, so the inline ask can say each one (R7 #2, SEC-BATCH-7 L1/L2)', () => {
    const notice = 'Uploads build on the controller using the pinned toolchain.';
    const read = (preview: unknown, shown: DeploySetupFacts = SHOWN) =>
      readDeployReviewNews({ actionId: 'deployments.deploy', input, preview }, shown);
    const withNotice = platformPreview({ platform: { preparedNative: { projectName: 'field-guide-site', reviewNotice: notice } } });
    expect(read(withNotice)).toEqual([{ kind: 'providerNotice', notice }]);
    expect(read(withNotice, { ...SHOWN, renderedProviderNotice: notice })).toEqual([]);
    expect(read(platformPreview())).toEqual([]);
    // A new notice no longer hides a kept production branch, missing Git access or a step on another Machine.
    const several = platformPreview({
      stepMachineId: 'elsewhere',
      platform: {
        repositoryAccess: { status: 'needsGitAccess', repository: REPOSITORY },
        preparedNative: { projectName: 'field-guide-site', reviewNotice: notice,
          productionBranchOutcome: { status: 'set', branch: 'release' } },
      },
    });
    expect(read(several)).toEqual([
      { kind: 'otherMachine', machineIds: ['elsewhere'] },
      { kind: 'repositoryAccess' },
      { kind: 'providerNotice', notice },
      { kind: 'productionBranch' },
    ]);
    expect(read(platformPreview({ review: { controllerMachineId: 'other' } }))).toEqual([{ kind: 'controller', machineId: 'other' }]);
    // A Machine's own inspected review (services, risks, ports) is its own fact.
    expect(read({ actionId: 'deployments.deploy', actionArgs: input, deploymentReview: machineReview() }).map(fact => fact.kind))
      .toEqual(['machineReview']);
    // Only what this reader cannot attribute stays generic.
    expect(read({ ...platformPreview(), unknownFact: true })).toEqual([{ kind: 'other' }]);
  });

  it('Setup’s press answers a platform deploy whose every fact was on Setup: the link it made, its Machine, delivery and branch', () => {
    expect(ask(platformPreview())).toBe(true);
    // Steps alone, all on the Machine Setup named, read the same.
    expect(
      ask({ hostReviewedChildren: platformPreview().hostReviewedChildren }),
    ).toBe(true);
    expect(
      ask(
        platformPreview({
          platform: {
            preparedNative: {
              projectName: 'field-guide-site',
              productionBranchOutcome: { status: 'set', branch: 'main' },
            },
          },
        }),
      ),
    ).toBe(true);
  });

  it('a fact Setup never showed asks inline', () => {
    // Another Environment or link than the one this press made.
    expect(
      ask(platformPreview(), { ...input, targetLinkId: 'other-link' }),
    ).toBe(false);
    // A step or the controller on another Machine.
    expect(ask(platformPreview({ stepMachineId: 'elsewhere' }))).toBe(false);
    expect(
      ask(platformPreview({ review: { controllerMachineId: 'elsewhere' } })),
    ).toBe(false);
    // Another delivery than Setup's.
    expect(
      ask(platformPreview({ review: { sourceMethod: 'gitIntegration' } })),
    ).toBe(false);
    // The provider's own notice, a production branch it kept, missing Git access.
    expect(
      ask(
        platformPreview({
          platform: {
            preparedNative: {
              projectName: 'field-guide-site',
              reviewNotice: 'Vercel may bill this.',
            },
          },
        }),
      ),
    ).toBe(false);
    expect(
      ask(
        platformPreview({
          platform: {
            preparedNative: {
              projectName: 'field-guide-site',
              productionBranchOutcome: {
                status: 'defaultKept',
                branch: 'trunk',
                requestedBranch: 'main',
                failureCause: { errorCode: 'provider_refused' },
              },
            },
          },
        }),
      ),
    ).toBe(false);
    expect(
      ask(
        platformPreview({
          platform: {
            repositoryAccess: {
              status: 'needsGitAccess',
              repository: REPOSITORY,
            },
          },
        }),
      ),
    ).toBe(false);
    // A fact the host never carried before, and a plan it could not read.
    expect(ask(platformPreview({ review: { billing: 'usage' } }))).toBe(false);
    expect(
      ask(
        platformPreview({
          preview: { hostReviewedChildren: { children: [{ role: 'x' }] } },
        }),
      ),
    ).toBe(false);
    // A preview this reader cannot read at all.
    expect(ask({ kind: 'deployment-steps', facts: ['Upload the reviewed compiled Worker'] })).toBe(false);
  });

  it('a Machine’s inspected review (services, risks) always asks: it exists only once the Environment is saved; another Action never counts', () => {
    expect(
      ask({ deploymentReview: machineReview() }),
    ).toBe(false);
    expect(
      readDeployReviewNews(
        { actionId: 'deployments.deploy', input, preview: { deploymentReview: machineReview() } },
        SHOWN,
      ),
    ).toEqual([{ kind: 'machineReview' }]);
    expect(
      setupShowedDeployReview(
        { actionId: 'deployments.environments.create', input, preview: null },
        SHOWN,
      ),
    ).toBe(false);
  });

  it('requires every carried platform account id (both identity and credential) to match what Setup rendered (ORCH-TOP 23:22Z)', () => {
    const request = { actionId: 'deployments.deploy', input, preview: platformPreview() };
    const withoutAccount: DeploySetupFacts = {
      environmentId: SHOWN.environmentId,
      targetLinkId: SHOWN.targetLinkId,
      machineId: SHOWN.machineId,
      sourceMethod: SHOWN.sourceMethod,
      ref: SHOWN.ref,
    };
    expect(readDeployReviewNews(request, withoutAccount)).toEqual([{ kind: 'providerAccount' }]);
    expect(setupShowedDeployReview(request, withoutAccount)).toBe(false);
    // Identity matches shown, but credential principal differs -> MUST ask (no unseen credential auto-confirm).
    expect(readDeployReviewNews(request, {
      ...withoutAccount,
      renderedProviderAccount: { providerAccountId: 'team', credentialAccountId: 'other-credential' },
    })).toEqual([{ kind: 'providerAccount' }]);
    // Credential matches shown, but provider identity differs -> MUST ask.
    expect(readDeployReviewNews(request, {
      ...withoutAccount,
      renderedProviderAccount: { providerAccountId: 'other-team', credentialAccountId: 'credential' },
    })).toEqual([{ kind: 'providerAccount' }]);
    // Only one of the two ids rendered -> MUST ask.
    expect(readDeployReviewNews(request, {
      ...withoutAccount,
      renderedProviderAccount: { providerAccountId: 'team' },
    })).toEqual([{ kind: 'providerAccount' }]);
    // Both carried ids match what Setup rendered -> auto-confirms.
    expect(readDeployReviewNews(request, {
      ...withoutAccount,
      renderedProviderAccount: { providerAccountId: 'team', credentialAccountId: 'credential' },
    })).toEqual([]);
  });
});

describe('the platform deploy confirmation headline (R10 D11)', () => {
  it('names the commit and the linked resource from the carried review, and nothing for another preview', async () => {
    const { describePlatformDeployDecision } = await import('@/components/approvals/DeploymentReviewApprovalFacts');
    const named = readPlatformDeploySubject({ actionId: 'deployments.deploy',
      preview: platformPreview({ platform: { preparedNative: { projectName: 'field-guide-r10v' } } }) });
    expect(named?.resource).toBe('field-guide-r10v');
    const decision = describePlatformDeployDecision(named);
    expect(decision?.title).toContain('4ce40d5');
    expect(decision?.title).toContain('field-guide-r10v');
    expect(decision?.approve).toContain('4ce40d5');
    expect(readPlatformDeploySubject({ actionId: 'deployments.deploy', preview: { deploymentReview: machineReview() } })).toBeNull();
    expect(readPlatformDeploySubject({ actionId: 'deployments.rollback', preview: platformPreview() })).toBeNull();
  });
});

it('asks before uploading the exact reviewed folder even when Setup named the destination', () => {
  const sourceIntent = { kind: 'folder', workspaceId: 'ws', manifestFingerprint: 'sha256:' + 'a'.repeat(64),
    fileCount: 2, totalBytes: 240, excludedPaths: ['.env'] };
  const preview = platformPreview({ review: { sourceIntent } });
  expect(readDeployReviewNews({ actionId: 'deployments.deploy', input, preview }, SHOWN)).toContainEqual({ kind: 'folder' });
  expect(readPlatformDeploySubject({ actionId: 'deployments.deploy', preview })?.revision)
    .toMatchObject({ kind: 'folder', fileCount: 2, excludedPaths: ['.env'] });
});
