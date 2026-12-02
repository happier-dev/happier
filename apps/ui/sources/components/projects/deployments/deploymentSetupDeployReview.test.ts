import { describe, expect, it } from 'vitest';

import {
  readDeployReviewNews,
  setupShowedDeployReview,
  type DeploySetupFacts,
} from './deploymentSetupDeployReview';

const SHOWN: DeploySetupFacts = {
  environmentId: 'env-1',
  targetLinkId: 'link-1',
  machineId: 'builder',
  sourceMethod: 'upload',
  ref: 'main',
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
const ask = (preview: unknown, actionInput: unknown = input) =>
  setupShowedDeployReview(
    { actionId: 'deployments.deploy', input: actionInput, preview },
    SHOWN,
  );

describe('setupShowedDeployReview (Deploy an app: Setup is the review, R6 D4)', () => {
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

  it('names what Setup did not show, so the inline ask can say it in one line (R7 #2)', () => {
    const notice = 'Uploads build on the controller using the pinned toolchain.';
    const withNotice = platformPreview({ platform: { preparedNative: { projectName: 'field-guide-site', reviewNotice: notice } } });
    const read = (preview: unknown, shown: DeploySetupFacts = SHOWN) =>
      readDeployReviewNews({ actionId: 'deployments.deploy', input, preview }, shown);
    expect(read(withNotice)).toEqual({ kind: 'providerNotice', notice });
    expect(read(withNotice, { ...SHOWN, renderedProviderNotice: notice })).toBeNull();
    expect(read(platformPreview({ review: { controllerMachineId: 'other' } }))).toEqual({ kind: 'other' });
    expect(read(platformPreview())).toBeNull();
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
              repository: {
                provider: 'github',
                owner: 'hapier-qa',
                name: 'field-guide-site',
              },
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

  it('a Machine’s inspected review (services, risks) is always new; another Action never counts', () => {
    expect(
      ask({
        deploymentReview: {
          health: { kind: 'none' },
          inspection: 'complete',
          services: [],
          risks: [{ kind: 'privileged', service: 'web' }],
          target: {
            engine: 'native',
            requiresAwakeComputerAndDockerDesktop: false,
            domains: 'notDetermined',
          },
        },
      }),
    ).toBe(false);
    expect(
      setupShowedDeployReview(
        { actionId: 'deployments.environments.create', input, preview: null },
        SHOWN,
      ),
    ).toBe(false);
  });
});
