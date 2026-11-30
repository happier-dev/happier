import { describe, expect, it, vi } from 'vitest';
import { GITHUB_PROJECT_READ_ACTIONS_V1 } from '@happier-dev/triage-protocol/ci/v1';

import { projectGithubHomeWidgetPins, readGithubHomeWidgetSnapshot } from './homeWidgetGithubData';
import { projectHomeWidgetSnapshot } from './homeWidgetData';

const scope = { serverId: 'home', accountId: 'viewer' };
const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' } as const;
const projects = [
    { key: 'project-a', title: 'App', repository },
    { key: 'project-b', title: 'Another Project', repository },
    { key: 'local', title: 'Local', repository: null },
];
const labels = { ci: 'GitHub Actions', release: 'GitHub Releases' };

describe('Project-bound GitHub Home Screen widgets', () => {
    it('lists both pins per GitHub Project even when Projects share a remote, qualified by Account', () => {
        const pins = projectGithubHomeWidgetPins(scope, projects, 'title_only', labels);
        expect(pins.map(pin => pin.subject.title)).toEqual(['App', 'App', 'Another Project', 'Another Project']);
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

    it('shows default HEAD failure and recent branch runs through the existing CI list', async () => {
        const [pin] = projectGithubHomeWidgetPins(scope, projects.slice(0, 1), 'title_only', labels);
        const headSha = 'a'.repeat(40);
        const run = { ref: { v: 1, repository, runId: '101' }, createdAtMs: 42,
            state: { phase: 'completed', outcome: 'failure', nativeLabel: 'failure', outcomeBucket: 'failed' } };
        const page = { kind: 'value', value: { rows: [run], continuation: null, incomplete: null,
            omittedRowCount: 0, projectionTruncated: false } };
        const invoke = vi.fn(async (id: string, _input: unknown) => id === GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget
            ? { kind: 'value', value: { repository, branch: 'main', headSha } } : page);
        const result = await readGithubHomeWidgetSnapshot(pin!, invoke);
        expect(invoke.mock.calls).toEqual([
            [GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget, { repository }],
            [GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, { repository, filters: { branch: 'main', headSha } }],
            [GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, { repository, filters: { branch: 'main' } }],
        ]);
        expect(projectHomeWidgetSnapshot(result, false)).toMatchObject({
            asOf: 42, state: 'ok', data: { status: 'failed', detail: 'main', history: [{ t: 42, state: 'failed' }] },
        });
    });

    it('keeps a provider access refusal as noAccess', async () => {
        const [pin] = projectGithubHomeWidgetPins(scope, projects, 'status_only', labels);
        await expect(readGithubHomeWidgetSnapshot(pin!, async () => ({
            kind: 'unavailable', failure: { class: 'permission', code: 'github-access-denied' },
        }))).resolves.toMatchObject({ state: 'noAccess', data: { status: 'unknown' } });
    });
});
