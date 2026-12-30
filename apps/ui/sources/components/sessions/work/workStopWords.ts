import { t } from '@/text';
import type { WorkStopScope } from './selectedWorkStop';

/** "Now, in the middle of it. The 2 helpers it started go on.": said under Stop, before it is pressed. */
export function describeWorkStopConsequence(scope: WorkStopScope): string {
    const { smallHelpers, backgroundCommands } = scope;
    const facts: string[] = [t('stepIn.now')];
    // Nobody tried it with this agent: said once, after what is certain.
    const ownUnknown = smallHelpers?.effect === 'unknown' && backgroundCommands?.effect === 'unknown';
    if (!ownUnknown) {
        if (smallHelpers) facts.push(smallHelpers.effect === 'unknown' ? t('stepIn.smallHelpers.unknown')
            : t(`stepIn.smallHelpers.${smallHelpers.effect}`, { count: smallHelpers.count ?? 0 }));
        if (backgroundCommands) facts.push(t(`stepIn.backgroundCommands.${backgroundCommands.effect}`));
    }
    const helpersBelow = scope.sessionsBelow + scope.runsBelow;
    if (helpersBelow > 0) facts.push(t('stepIn.helpersBelow', { count: helpersBelow }));
    if (ownUnknown) facts.push(t('stepIn.ownUnknown'));
    return facts.length > 1 ? facts.map(fact => `${fact}.`).join(' ') : t('stepIn.now');
}
