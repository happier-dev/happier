import * as React from 'react';

import { capitalizeExperimentWords } from '@/components/experiments/experimentCopy';
import type { ExperimentAnswerSource, ExperimentVisitorsAway } from '@/components/experiments/experimentStartDraft';
import { readExperimentStart } from '@/components/experiments/experimentStartInputs';
import { lengthWords } from '@/components/experiments/ExperimentVisitorFields';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { BesideSelect } from '@/components/workflows/triggers/TriggerPopover';
import { t } from '@/text';
import { StyleSheet } from 'react-native-unistyles';

import { CheckStartsWhenOn } from './CheckLookInto';
import type { HomeCheckImprove } from './homeCheckLook';

const FAR = ['suggest', 'versions', 'visitors'] as const;
type Far = (typeof FAR)[number];
const FAR_WORDS = {
    suggest: { title: 'viewChecks.farSuggest', line: 'viewChecks.farSuggestLine' },
    versions: { title: 'viewChecks.farVersions', line: 'viewChecks.farVersionsLine' },
    visitors: { title: 'viewChecks.farVisitors', line: 'viewChecks.farVisitorsLine' },
} as const;

/** How far a check may go to improve its number, and what was set up for it. The experiment's own window asks for the rest. */
export function CheckImproveSetup(props: Readonly<{
    /** Null until it is set up. */
    saved: HomeCheckImprove | null;
    /** What comes of it stands with the check, not in its message: an encrypted Account's Home names neither. */
    apart: boolean;
    computer: string;
    /** Why no visitors can answer here; null when they can. */
    noVisitors: 'no_site' | ExperimentVisitorsAway | null;
    /** An Agent was asked how it can be measured, and nothing is set up until that is known. */
    asked: boolean;
    busy: boolean;
    /** Only to suggest something is what an Agent that looks into it does. */
    onSuggest: () => void;
    onSetUp: (answerFrom?: ExperimentAnswerSource) => void;
}>) {
    const { saved, noVisitors, onSetUp } = props;
    const styles = stylesheet;
    const draft = React.useMemo(() => saved ? readExperimentStart(saved.inputs)?.draft ?? null : null, [saved]);
    const visitors = draft?.answerFrom === 'visitors' ? draft.visitors : undefined;
    const far: Far = visitors ? 'visitors' : 'versions';
    const stays = draft?.mustStay.join(', ');
    return <>
        <Text variant="meta" style={styles.quiet}>{t(props.apart ? 'viewChecks.improveOrderApart' : 'viewChecks.improveOrder')}</Text>
        <ItemGroup header="none" testID="view-check.improve">
            <BesideSelect testID="view-check.improve.far" title={t('viewChecks.howFar')} selectedId={far}
                items={FAR.map(id => {
                    const why = id === 'visitors' && !visitors ? noVisitors : null;
                    return { id, title: t(FAR_WORDS[id].title), disabled: why !== null,
                        subtitle: why === 'no_site' ? t('viewChecks.noVisitors') : why ? t(`experimentVisitors.start.problems.${why}`) : t(FAR_WORDS[id].line) };
                })}
                onSelect={id => {
                    if (id === 'suggest') props.onSuggest();
                    else if (id !== far || !saved) onSetUp(id === 'visitors' ? 'visitors' : 'measurement');
                }} />
            {draft ? <Item testID="view-check.improve.enough" mode="info" title={t('experiments.enoughTitle')} wrapDetail
                detail={capitalizeExperimentWords([t(`experiments.comparators.${draft.comparator}`), draft.goodEnough, draft.unit].join(' ').trim())} /> : null}
            {visitors ? <>
                <Item testID="view-check.improve.who" mode="info" title={t('viewChecks.whoSees')} detail={t('viewChecks.visitorShare', { share: 100 - visitors.shares[0]! })} />
                <Item testID="view-check.improve.long" mode="info" title={t('viewChecks.howLong')} detail={capitalizeExperimentWords(lengthWords(visitors.roundDays))} />
            </> : null}
            {draft ? <Item testID="view-check.improve.stays" mode="info" title={t('experiments.mustStay')} detail={stays || t('viewChecks.nothingNamed')} wrapDetail /> : null}
            <Item testID="view-check.improve.experiment" mode="info" title={draft?.objective || t('viewChecks.experiment')} subtitle={t('viewChecks.experimentLine')} showDivider={false}
                rightElement={<RoundButton testID="view-check.improve.set-up" size="small" display="secondary" title={t(saved ? 'viewChecks.change' : 'viewChecks.setUp')} loading={props.busy} onPress={() => onSetUp()} />} />
        </ItemGroup>
        <Text testID="view-check.improve.far-line" variant="meta" style={styles.quiet}>{t(FAR_WORDS[far].line)}</Text>
        {props.asked && !saved ? <Text testID="view-check.improve.asked" variant="meta" accessibilityLiveRegion="polite" style={styles.quiet}>{t('viewChecks.askedAgent')}</Text> : null}
        <CheckStartsWhenOn testID="view-check.improve.computer" computer={props.computer} />
    </>;
}

const stylesheet = StyleSheet.create(theme => ({
    quiet: { color: theme.colors.text.secondary },
}));
