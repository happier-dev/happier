import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';

type PortableCrewV1 = NonNullable<NonNullable<PluginManifest['contributes']>['crews']>[number]['copy'];

function sessionRole(name: string, text: string, workspaceWrites: RoleWorkspaceWritesV1): PortableCrewV1['roles'][number] {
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
            members: [{ rowId: 'row-2', as: 'subagent', label: 'Reviewer', job: 'Compare the notes with the changes that are shipping.' }],
        },
        roles: [sessionRole('Release lead', 'Group the user-facing changes and flag release blockers.', 'deny')],
        presets: [],
    } },
    'bug-squad': { copy: {
        v: 1,
        crew: {
            name: 'Bug squad',
            description: 'Reproduce a bug, fix it, and verify the fix with a test.',
            lead: { rowId: 'row-1', as: 'session', roleId: 'role-1', job: 'Agree on the expected behavior and coordinate the fix.' },
            members: [
                { rowId: 'row-2', as: 'session', roleId: 'role-2', job: 'Find the shortest reliable reproduction.' },
                { rowId: 'row-3', as: 'session', roleId: 'role-3', job: 'Write a regression test and fix the bug.' },
            ],
        },
        roles: [
            sessionRole('Orchestrator', 'Ask Scout for a reproduction and have Builder verify the fix against it.', 'deny'),
            sessionRole('Scout', 'Reproduce the bug and report the inputs, expected result, and observed result.', 'deny'),
            sessionRole('Builder', 'Make the regression test fail for the reproduced bug, then fix the cause and run the test again.', 'allow'),
        ],
        presets: [],
    } },
    research: { copy: {
        v: 1,
        crew: {
            name: 'Research',
            description: 'Compare options and write a short brief with sources.',
            lead: { rowId: 'row-1', as: 'session', roleId: 'role-1', job: 'Agree on the question and synthesize the findings.' },
            members: [
                { rowId: 'row-2', as: 'session', roleId: 'role-2', job: 'Find primary sources and compare the options.' },
                { rowId: 'row-3', as: 'session', roleId: 'role-3', job: 'Trace the main claims to their sources and flag uncertainty.' },
            ],
        },
        roles: [
            sessionRole('Orchestrator', 'Ask Scout for evidence and Reviewer to check the claims. Write a brief that explains the tradeoffs.', 'deny'),
            sessionRole('Scout', 'Find primary sources for each option and record where the evidence is limited.', 'deny'),
            sessionRole('Reviewer', 'Check that the sources support the claims and flag any open questions.', 'deny'),
        ],
        presets: [],
    } },
};
