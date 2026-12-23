import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';

type PortableCrewV1 = NonNullable<NonNullable<PluginManifest['contributes']>['crews']>[number]['copy'];

function sessionRole(name: string, text: string, workspaceWrites: 'allow' | 'deny'): PortableCrewV1['roles'][number] {
    return {
        name, instructions: [{ kind: 'inline', id: 'guidance', scope: 'session', text }],
        runsAs: { kind: 'session' }, workspaceWrites, secondOpinion: 'off', enabled: true,
    };
}

export const bundledCrewContributions: Record<string, { copy: PortableCrewV1 }> = {
    'dev-crew': { copy: {
        v: 1,
        crew: {
            name: 'Dev crew',
            description: 'Build a change and ask an independent reviewer to check it.',
            lead: { rowId: 'row-1', as: 'session', roleId: 'role-1', job: 'Plan the change and coordinate the work.' },
            members: [
                { rowId: 'row-2', as: 'session', roleId: 'role-2', job: 'Implement and verify the change.' },
                { rowId: 'row-3', as: 'session', roleId: 'role-3', job: 'Review the change for correctness before it ships.' },
            ],
        },
        roles: [
            sessionRole('Orchestrator', 'Agree on the outcome, then ask Builder to implement and Reviewer to check the result.', 'allow'),
            sessionRole('Builder', 'Make the smallest coherent change and report how you verified it.', 'allow'),
            sessionRole('Reviewer', 'Look for correctness regressions. Report evidence and keep the workspace read-only.', 'deny'),
        ],
        presets: [],
    } },
    'release-review': { copy: {
        v: 1,
        crew: {
            name: 'Release review',
            description: 'Review the release notes and flag anything that could hold up the release.',
            lead: { rowId: 'row-1', as: 'session', roleId: 'role-1', job: 'Decide what needs a closer look.' },
            members: [{ rowId: 'row-2', as: 'subagent', label: 'Check the notes', job: 'Compare the notes with the changes that are shipping.' }],
        },
        roles: [sessionRole('Release lead', 'Group the user-facing changes and flag release blockers.', 'deny')],
        presets: [],
    } },
};
