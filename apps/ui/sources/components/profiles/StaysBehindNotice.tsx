import * as React from 'react';
import type { PortableCrewOmittedRoleRowV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import type { PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';

import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { DraftSource } from './draftSource';
import { portableSetupOmissionLabel } from './portableSetupOmissionLabel';

/** What an unsaved Preset or Crew leaves with the Session or Run it was made from, said before Save. */
export function StaysBehindNotice({ removed, omittedRoleRows, from, testID }: Readonly<{
    removed: readonly PortableStartOmissionV1[];
    /** Agents whose Role could not be read: the Crew below doesn't have them. */
    omittedRoleRows?: readonly PortableCrewOmittedRoleRowV1[];
    from?: DraftSource;
    testID: string;
}>) {
    const ofRun = from !== undefined && 'runId' in from;
    const jobs = omittedRoleRows?.map(({ row }) => row.job.trim()).filter(Boolean) ?? [];
    return <>
        {omittedRoleRows?.length ? <AttentionBanner testID={`${testID}.agents`} tone="warning" placement="page-section"
            title={t('crews.agentsLeftOut', { count: omittedRoleRows.length })}
            description={[joinList(jobs), t('crews.agentsLeftOutHint')].filter(Boolean).join(' · ')} /> : null}
        <ItemGroup>
            <Item testID={testID} mode="info" showChevron={false} subtitleLines={0} icon={<Icon name="lock" />}
                title={t(ofRun ? 'crews.staysBehindRun' : 'crews.staysBehind')}
                subtitle={[t(ofRun ? 'crews.staysBehindRunWork' : 'crews.staysBehindConversation'), ...removed.map(portableSetupOmissionLabel)].join(' · ')} />
        </ItemGroup>
    </>;
}
