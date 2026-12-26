import { describe, expect, it } from 'vitest';
import { createScmOperationUnknownOutcome, SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import type { ProjectStarterCreateResumeV1 } from '@happier-dev/protocol/projects/starters/createV1';

import {
  buildStarterCreateInput,
  createStarterIntentKeys,
  deriveRepositoryName,
  readStarterCreateOutcome,
} from './newAppDraft';

const draft = {
  starterId: 'static-website',
  description: '  An order page for my bakery.  ',
  name: 'Rye & Co. orders',
  machineId: 'm1',
};
const facts = {
  serverId: 'home',
  homeDir: '/home/alice',
  owner: 'alice',
  requestKey: 'k1',
  providerKind: 'github' as const,
};

describe('New app draft (projects.starters.create operands)', () => {
  it('derives a repository and folder name people would type themselves', () => {
    expect(deriveRepositoryName('Rye & Co. orders')).toBe('rye-co-orders');
    expect(deriveRepositoryName('  Café   Menü!! ')).toBe('cafe-menu');
    expect(deriveRepositoryName('***')).toBe('');
  });

  it('builds the reviewed operands only once every one of them is known', () => {
    expect(buildStarterCreateInput(draft, facts)).toEqual({
      serverId: 'home',
      machineId: 'm1',
      requestKey: 'k1',
      starterId: 'static-website',
      description: draft.description,
      destinationParentPath: '/home/alice/src',
      destinationDirectoryName: 'rye-co-orders',
      repository: {
        providerKind: 'github',
        owner: 'alice',
        name: 'rye-co-orders',
        visibility: 'private',
      },
    });
    expect(
      buildStarterCreateInput({ ...draft, description: '   ' }, facts),
    ).toBeNull();
    expect(
      buildStarterCreateInput({ ...draft, machineId: null }, facts),
    ).toBeNull();
    expect(
      buildStarterCreateInput(draft, { ...facts, owner: null }),
    ).toBeNull();
    expect(buildStarterCreateInput({ ...draft, name: '!!' }, facts)).toBeNull();
    const addressed = buildStarterCreateInput({ ...draft, starterSourceId: 'workshop-catalog' }, facts);
    expect(addressed?.source).toEqual({ kind: 'starter', starterId: draft.starterId, sourceId: 'workshop-catalog' });
    expect(addressed?.starterId).toBeUndefined();
  });

  it('publishes on the chosen forge, and a scratch setup creates with no starter', () => {
    expect(buildStarterCreateInput(draft, { ...facts, providerKind: 'bitbucket',
      provider: { id: 'happier.scm.forge.bitbucket/bitbucket', baseUrl: 'https://bitbucket.org' } })?.repository).toMatchObject({
      providerKind: 'bitbucket', providerId: 'happier.scm.forge.bitbucket/bitbucket', providerBaseUrl: 'https://bitbucket.org' });
    const scratch = buildStarterCreateInput({ ...draft, starterId: null, scratch: true }, facts);
    expect(scratch?.source).toEqual({ kind: 'scratch' });
    expect(scratch?.starterId).toBeUndefined();
    expect(buildStarterCreateInput({ ...draft, starterId: null }, facts)).toBeNull();
  });

  it('reads the Action result into one state with its one next step', () => {
    const created = {
      kind: 'created',
      projectId: 'p',
      sourceId: 's',
      repositoryUrl: 'https://github.com/alice/rye-co-orders',
      starterId: 'static-website',
      commit: 'c',
      workspace: { serverId: 'home', machineId: 'm1', workspaceId: 'checkout', rootPath: '/home/alice/src/rye-co-orders' },
      sessionHandoff: {
        machineId: 'm1',
        directory: '/home/alice/src/rye-co-orders',
        initialMessage: 'An order page.',
      },
    };
    expect(readStarterCreateOutcome(created)).toMatchObject({
      kind: 'created',
      handoff: created.sessionHandoff,
    });
    expect(
      readStarterCreateOutcome({
        kind: 'failed',
        phase: 'admission',
        code: 'scm_account_required',
      }),
    ).toEqual({ kind: 'needsScmAccount' });
    expect(
      readStarterCreateOutcome({
        kind: 'partial',
        phase: 'checkout',
        code: 'machine_unreachable',
        repositoryUrl: 'https://github.com/alice/rye-co-orders',
      }),
    ).toMatchObject({
      kind: 'failed',
      phase: 'checkout',
      repositoryCreated: true,
    });
    expect(
      readStarterCreateOutcome({
        kind: 'failed',
        phase: 'publish',
        code: 'outcome_unknown',
      }),
    ).toMatchObject({ kind: 'outcomeUnknown' });
    expect(readStarterCreateOutcome({ unexpected: true })).toMatchObject({
      kind: 'failed',
      code: 'invalid_result',
    });
  });

  it('keeps one create intent per reviewed draft: a retry reuses it, a changed name mints a new one', () => {
    let n = 0;
    const keyFor = createStarterIntentKeys(() => `k${++n}`);
    const reviewed = { starterId: 's', description: 'd', name: 'rye-orders', machineId: 'm1', owner: 'alice' };
    expect(keyFor(reviewed)).toBe('k1');
    expect(keyFor({ ...reviewed })).toBe('k1');
    expect(keyFor({ ...reviewed, name: 'rye-orders-2' })).toBe('k2');
  });

  it('reads the owner\'s remediation label as the next step', () => {
    expect(readStarterCreateOutcome({ kind: 'failed', phase: 'publish', code: 'remote_conflict',
      remediation: { kind: 'retry', label: 'Choose another name' } }))
      .toMatchObject({ kind: 'failed', remediation: 'Choose another name' });
  });

  it('explains a missing folder with the existing SCM recovery when no remediation was supplied', () => {
    const outcome = readStarterCreateOutcome({ kind: 'failed', phase: 'account', code: 'ROOT_NOT_FOUND' });
    expect(outcome).toMatchObject({ kind: 'failed', code: 'ROOT_NOT_FOUND', phase: 'account',
      remediation: expect.stringMatching(/folder.*choose another folder/i) });
  });
});

it.each([
  { phase: 'source', code: 'source_backend_unavailable', sourceId: undefined },
  { phase: 'source', code: 'outcome_unknown', sourceId: undefined },
  { phase: 'project', code: 'source_backend_unavailable', sourceId: 'source-already-created' },
])('retains the published checkout continuation when $phase returns $code', ({ phase, code, sourceId }) => {
  const resume = {
    directory: '/home/alice/src/rye-co-orders',
    repositoryUrl: 'https://github.com/alice/rye-co-orders',
    repository: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/rye-co-orders', cloneUrl: 'https://github.com/alice/rye-co-orders.git' },
      protocol: 'https',
    },
    commit: '6c7a360ddb4a0d75be06044bf8a914f260ff10c7',
    ...(sourceId ? { sourceId } : {}),
  } satisfies ProjectStarterCreateResumeV1;
  const outcome = readStarterCreateOutcome({
    kind: 'partial', phase, code,
    repositoryUrl: resume.repositoryUrl, resume,
  });
  expect(outcome).toMatchObject({ kind: 'failed', phase, repositoryCreated: true, resume });
});

it('keeps acknowledged work visible when a continuation retry loses its transport', () => {
  const resume: ProjectStarterCreateResumeV1 = {
    directory: '/home/alice/src/rye-co-orders', repositoryUrl: 'https://github.com/alice/rye-co-orders',
    repository: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/rye-co-orders' }, protocol: 'https',
    },
    commit: '6c7a360ddb4a0d75be06044bf8a914f260ff10c7', sourceId: 'source-already-created',
  };
  const partial = readStarterCreateOutcome({ kind: 'partial', phase: 'project', code: 'project_unavailable',
    repositoryUrl: resume.repositoryUrl, resume });
  if (partial.kind !== 'failed') throw new Error('Expected a retryable partial');
  const failedRetry = readStarterCreateOutcome({ kind: 'failed', code: 'transport_lost' }, partial.resume);
  expect(failedRetry).toMatchObject({ kind: 'failed', repositoryCreated: true, resume });
});


it('retains the repository address for an uncertain publish after a checkout was acknowledged', () => {
  const repositoryUrl = 'https://github.com/alice/rye-orders';
  const commit = '6c7a360ddb4a0d75be06044bf8a914f260ff10c7';
  const resume = {
    directory: '/home/alice/rye-orders',
    repositoryUrl,
    publishPending: true,
    commit,
    repository: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/rye-orders' },
      protocol: 'https',
    },
  } satisfies ProjectStarterCreateResumeV1;

  expect(readStarterCreateOutcome({
    kind: 'partial',
    phase: 'publish',
    code: SCM_OPERATION_ERROR_CODES.REMOTE_NETWORK_FAILED,
    outcome: createScmOperationUnknownOutcome({ kind: 'remote_ref', remote: 'origin', branch: 'main', expectedOid: commit }),
    resume,
  })).toEqual({ kind: 'outcomeUnknown', repositoryUrl, resume });
  expect(readStarterCreateOutcome({ kind: 'failed', code: 'outcome_unknown' }, resume))
    .toEqual({ kind: 'outcomeUnknown', repositoryUrl, resume });
});

it.each([
  ['REMOTE_REJECTED', { kind: 'failed', repositoryCreated: false }],
  ['COMMAND_OUTCOME_UNKNOWN', { kind: 'outcomeUnknown', repositoryUrl: null }],
] as const)('keeps the existing checkout for Retry after %s without claiming there is a repository', (code, expected) => {
  const resume = { directory: '/home/alice/rye-orders', publishPending: true } satisfies ProjectStarterCreateResumeV1;
  expect(readStarterCreateOutcome({ kind: 'partial', phase: 'publish', code, resume }))
    .toMatchObject({ ...expected, resume });
});
