import type { DeploymentVersionChoiceView } from './deploymentVersionViews';

/** The versions as a test compared them: what people had before it comes first and is today's. */
export function comparedVersionChoices(choices: readonly DeploymentVersionChoiceView[], versions: readonly Readonly<{ version: string }>[]): readonly DeploymentVersionChoiceView[] {
    return testVersionChoices(choices, versions.map(({ version }) => version));
}

export function testVersionChoices(choices: readonly DeploymentVersionChoiceView[], versionIds: readonly string[]): readonly DeploymentVersionChoiceView[] {
    if (!versionIds.length || (choices.length === versionIds.length && choices.every((choice, index) =>
        choice.id === versionIds[index] && choice.original === (index === 0)))) return choices;
    return versionIds.map((id, index) => {
        const choice = choices.find(candidate => candidate.id === id);
        const original = index === 0;
        return choice ? { ...choice, original } : { id, original, name: null, sentence: null, value: { kind: 'text', text: id }, picture: null };
    });
}
