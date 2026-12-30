import { describe, expect, it, vi } from 'vitest';
import { GITHUB_PROJECT_READ_ACTIONS_V1 } from '@happier-dev/triage-protocol/ci/v1';

import { projectGithubHomeWidgetPins, readGithubHomeWidgetSnapshot } from './homeWidgetGithubData';
import { projectHomeWidgetSnapshot } from './homeWidgetData';

const scope = { serverId: 'home', accountId: 'viewer' };
const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' } as const;
const projects = [
    { key: 'project-a', workspaceRefId: 'workspace-project-a', title: 'App', repository },
    { key: 'project-b', workspaceRefId: 'workspace-project-b', title: 'Another Project', repository },
    { key: 'local', workspaceRefId: 'workspace-local', title: 'Local', repository: null },
];
const labels = { ci: 'GitHub Actions', release: 'GitHub Releases' };

describe('Project-bound GitHub Home Screen widgets', () => {
    it('lists both pins per GitHub Project even when Projects share a remote, qualified by Account', () => {
        const pins = projectGithubHomeWidgetPins(scope, projects, 'title_only', labels);
        expect(pins.map(pin => pin.subject.title)).toEqual(['App', 'App', 'Another Project', 'Another Project']);
        expect(pins.slice(0, 2).map(pin => projectHomeWidgetSnapshot(pin.subject, false).glyph))
            .toEqual(['checkmark.circle', 'arrow.triangle.branch']);
        expect(new Set(pins.map(pin => pin.subject.id)).size).toBe(4);
        expect(projectGithubHomeWidgetPins({ ...scope, accountId: 'other' }, projects, 'title_only', labels)[0]?.subject.id)
            .not.toBe(pins[0]?.subject.id);
    });

    it('reads the latest release through its own Action and protects the Project name on a status-only pin', async () => {
        const [pin] = projectGithubHomeWidgetPins(scope, projects.slice(0, 1), 'status_only', labels).filter(pin => pin.kind === 'release');
        const invoke = vi.fn(async () => ({ kind: 'value', value: null }));
        const result = await readGithubHomeWidgetSnapshot(pin!, invoke);
        expect(invoke.mock.calls).toEqual([[GITHUB_PROJECT_READ_ACTIONS_V1.readLatestRelease, { repository }]]);
        expect(result).toMatchObject({ title: labels.release, state: 'empty' });
    });

    it.each([false, true])('shows default HEAD failure and recent branch runs (renamed: %s)', async (renamed) => {
        const canonicalRepository = renamed ? { ...repository, repository: 'acme/renamed' } : repository;
        const [pin] = projectGithubHomeWidgetPins(scope, projects.slice(0, 1), 'title_only', labels);
        const headSha = 'a'.repeat(40);
        const run = { ref: { v: 1, repository: canonicalRepository, runId: '101' }, createdAtMs: 42,
            state: { phase: 'completed', outcome: 'failure', nativeLabel: 'failure', outcomeBucket: 'failed' } };
        const recentRuns = Array.from({ length: 100 }, (_, index) => ({
            ref: { v: 1, repository: canonicalRepository, runId: String(200 + index) }, createdAtMs: 200 - index,
            state: { phase: 'completed', outcome: 'success', nativeLabel: 'success', outcomeBucket: 'passed' },
        }));
        const invoke = vi.fn(async (id: string, input: unknown) =>
            id === GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget
                ? { kind: 'value', value: { repository, ...(renamed ? { canonicalRepository } : {}), branch: 'main', headSha } }
                : { kind: 'value', value: { rows: (input as { filters?: { headSha?: string } }).filters?.headSha ? [run] : recentRuns, continuation: null,
                    incomplete: null, omittedRowCount: 0, projectionTruncated: false } });
        const result = await readGithubHomeWidgetSnapshot(pin!, invoke);
        expect(invoke.mock.calls).toEqual([
            [GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget, { repository }],
            [GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, { repository: canonicalRepository, filters: { branch: 'main', headSha } }],
            [GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, { repository: canonicalRepository, filters: { branch: 'main' } }],
        ]);
        expect(projectHomeWidgetSnapshot(result, false)).toMatchObject({
            asOf: 42, state: 'ok', data: { status: 'failed', detail: 'main',
                history: Array.from({ length: 90 }, (_, index) => ({ t: 111 + index, state: 'ok' })) },
        });
    });

    it('keeps a provider access refusal as noAccess', async () => {
        const [pin] = projectGithubHomeWidgetPins(scope, projects, 'status_only', labels);
        await expect(readGithubHomeWidgetSnapshot(pin!, async () => ({
            kind: 'unavailable', failure: { class: 'permission', code: 'github-access-denied' },
        }))).resolves.toMatchObject({ state: 'noAccess', data: { status: 'unknown' } });
    });
});

it.each([[1, true, true, undefined], [2, true, false, undefined], [1, false, false, undefined], [0, true, false, undefined], [1, true, true, 'renamed'], [1, true, false, 'unrelated']] as const)(
    'only offers CI Retry for a complete head with one failed run (%s failures, complete %s)',
    async (count, complete, offered, address) => {
        const canonicalRepository = address ? { ...repository, repository: 'acme/renamed' } : repository;
        const runRepository = address === 'unrelated' ? repository : canonicalRepository;
        const [pin] = projectGithubHomeWidgetPins(scope, projects.slice(0, 1), 'include_preview', labels);
        const subject = await readGithubHomeWidgetSnapshot(pin!, async id =>
            id === GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget
                ? { kind: 'value', value: { repository, ...(address ? { canonicalRepository } : {}), branch: 'main', headSha: 'a'.repeat(40) } }
                : { kind: 'value', value: { rows: Array.from({ length: count }, (_, index) => ({
                    ref: { v: 1, repository: runRepository, runId: String(index + 101) }, createdAtMs: 42,
                    state: { phase: 'completed', outcome: 'failure', nativeLabel: 'failure', outcomeBucket: 'failed' },
                })), continuation: null, incomplete: null, omittedRowCount: 0, projectionTruncated: !complete } });
        const target = projectHomeWidgetSnapshot(subject, false).actions?.find(action => action.kind === 'retry')?.target;
        expect(Boolean(target)).toBe(offered);
        if (target) {
            const { resolveActivityInteractionCommand } = await import('@/activity/actions/resolveActivityInteractionCommand');
            const resolve = (homeWidgetReplayScopes = [scope], actionIdentifier = target) => resolveActivityInteractionCommand({ actionIdentifier, defaultActionIdentifier: '', data: {},
                surfaceName: 'HappierWidget.status', homeWidgetReplayScopes });
            const command = resolve();
            expect(command).toMatchObject({ kind: 'executeAction', target: scope,
                payload: { input: { repository: canonicalRepository, runId: '101' } } });
            expect(resolve([{ ...scope, accountId: 'other' }])).toEqual({
                kind: 'openHomeWidget', route: '/', fallbackReason: 'not_authenticated',
            });
            if (command.kind !== 'executeAction' || !command.homeWidgetAction) throw new Error('Expected the exact GitHub Action');
            const { settleHomeWidgetAction } = await import('@/activity/actions/homeWidgetActionOffer');
            const pending = settleHomeWidgetAction(command.homeWidgetAction, { ok: true, result: {
                kind: 'rejected', failure: { class: 'unknown', code: 'github_not_found' },
            } });
            expect(pending).toMatchObject({ phase: 'failed', errorCode: 'github_not_found', fallback: 'open' });
            expect(resolve([scope], pending?.target)).toMatchObject({ kind: 'openHomeWidget',
                route: expect.stringContaining('/projects/workspace-project-a/') });
        }
    });
