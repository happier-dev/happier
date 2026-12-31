import * as React from 'react';

import { useWritableDiscussions } from '@/components/discussions/useWritableDiscussions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { CheckSourceGroup, CheckSourceRow } from './CheckSourceRows';

export type CheckedDiscussion = Readonly<{ id: string; title: string }>;

/** The person's Discussions, each a list of the questions somebody asks them there. */
export function CheckDiscussionRows(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    /** What the person searches for, in lower case. */
    wanted: string;
    onCount: (shown: number) => void;
    onPick: (discussion: CheckedDiscussion) => void;
}>) {
    const { wanted, onCount } = props;
    const { discussions } = useWritableDiscussions(props.lifetime.scope);
    const shown = discussions.flatMap(({ id, title }) => title?.toLocaleLowerCase().includes(wanted) ? [{ id, title }] : []);
    React.useEffect(() => { onCount(shown.length); }, [onCount, shown.length]);
    return shown.length === 0 ? null : <CheckDiscussionGroup discussions={shown} onPick={props.onPick} />;
}

export function CheckDiscussionGroup({ discussions, onPick }: Readonly<{ discussions: readonly CheckedDiscussion[]; onPick: (discussion: CheckedDiscussion) => void }>) {
    return <CheckSourceGroup title={t('session.collaboration.discussion.title')} testID="check-number.discussions">
        {discussions.map(discussion => <CheckSourceRow key={discussion.id} testID={`check-number.discussion.${discussion.id}`} title={discussion.title} icon="chat-circle"
            subtitle={t('projects.deployments.monitoring.metric.askedForYou')} onPress={() => onPick(discussion)} />)}
    </CheckSourceGroup>;
}
