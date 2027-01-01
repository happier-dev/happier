import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { ApprovalFieldsPresentation } from './approvalFieldRows';

/** What Home says about pictures that more people could see than the Session has. */
type DesignBuildReview = NonNullable<TargetActionApprovalRequestV1['designBuildReview']>;
type Reader = DesignBuildReview['readers'][number];

const isTeam = ({ kind }: Reader) => kind === 'team' || kind === 'group';

function nameReader(reader: Reader): string[] {
    const { name } = reader;
    if (name === null) return [];
    return [reader.kind === 'team' || reader.kind === 'group' ? t('approvals.designBuildPictures.everybodyAt', { name, count: reader.memberCount })
        : reader.kind === 'guest' ? t('approvals.designBuildPictures.guest', { name }) : name];
}

/** The question before pictures of a build are kept with a design that more people can open. */
export function presentDesignBuildReview(review: DesignBuildReview): Readonly<{ title: string; fields: ApprovalFieldsPresentation }> {
    // “Everybody at …” starts the sentence.
    const named = [...review.readers].sort((a, b) => Number(isTeam(b)) - Number(isTeam(a))).flatMap(nameReader);
    // The person who asks may not see every name, and only the first ones are listed. A Team counts as its people.
    const more = review.readers.reduce((sum, reader) => sum + (reader.name !== null ? 0 : reader.memberCount ?? 1),
        review.readerCount - review.readers.length);
    const readers = more > 0 ? [...named, t(named.length ? 'approvals.designBuildPictures.more' : 'approvals.designBuildPictures.people', { count: more })] : named;
    return {
        title: review.designTitle ? t('approvals.designBuildPictures.title', { title: review.designTitle }) : t('approvals.designBuildPictures.titleUnnamed'),
        fields: { rows: [
            { kind: 'value', path: 'designBuild.readers', title: t('approvals.designBuildPictures.readers'), value: joinList(readers), lead: true },
            { kind: 'value', path: 'designBuild.pictures', title: '',
                value: t('approvals.designBuildPictures.detail', { count: review.pictureCount, built: review.buildNumber, sizes: joinList(review.sizeNames) }) },
        ], unrepresentable: null },
    };
}
