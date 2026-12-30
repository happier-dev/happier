import * as React from 'react';
import type { ScmComparisonSource } from '@happier-dev/protocol/scm/comparison';

import { presentSessionAddressSelection } from '@/components/sessions/transcript/messageSelection/presentSessionAddressSelection';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

type ImplementationOptions = Readonly<{ perFolder: boolean; checkFix: boolean }>;

type OptionProps = Readonly<{
    source?: ScmComparisonSource;
    folderCount: number;
    initialCheckFix: boolean;
    onChange: (options: ImplementationOptions) => void;
}>;

export function ReviewImplementationOptions(props: OptionProps) {
    const [perFolder, setPerFolder] = React.useState(false);
    const [checkFix, setCheckFix] = React.useState(props.initialCheckFix);
    const source = props.source?.kind;
    const allowGrouping = props.folderCount > 1
        && (source === 'branch' || source === 'commit' || source === 'revisionRange' || source === 'pullRequest');
    const changeCheckFix = (value: boolean) => {
        setCheckFix(value);
        props.onChange({ checkFix: value, perFolder });
    };
    const changePerFolder = (value: boolean) => {
        setPerFolder(value);
        props.onChange({ checkFix, perFolder: value });
    };
    const groupingLabel = t('reviewWalkthrough.detail.implementPerFolder');
    const checkerLabel = t('reviewWalkthrough.detail.implementCheckFix');
    return <ItemGroup header="none">
        {allowGrouping ? <Item testID="review-implement:per-folder" title={groupingLabel}
            onPress={() => changePerFolder(!perFolder)}
            rightElement={<Switch accessibilityLabel={groupingLabel} value={perFolder} onValueChange={changePerFolder} />} /> : null}
        <Item testID="review-implement:check-fix" title={checkerLabel}
            onPress={() => changeCheckFix(!checkFix)}
            rightElement={<Switch testID="review-implement:check-fix-switch" accessibilityLabel={checkerLabel}
                value={checkFix} onValueChange={changeCheckFix} />} />
    </ItemGroup>;
}

export function presentReviewImplementationDestination(input: Omit<OptionProps, 'onChange'> & Readonly<{
    serverId: string;
    title: string;
    sessionCandidates?: readonly ActionSessionAddressV1[];
    sessionOnly?: boolean;
}>) {
    let options: ImplementationOptions = { perFolder: false, checkFix: !input.sessionOnly && input.initialCheckFix };
    const picker = presentSessionAddressSelection(input.serverId, undefined, {
        excludedSessionId: '', capability: 'submitAgentInput', allowNewSession: true, title: input.title,
        newSessionContent: input.sessionOnly ? undefined : <ReviewImplementationOptions source={input.source} folderCount={input.folderCount}
            initialCheckFix={input.initialCheckFix} onChange={(changed) => { options = changed; }} />,
    }, input.sessionCandidates);
    return {
        close: picker.close,
        result: picker.result.then(selection => selection?.kind === 'newSession' ? { ...selection, ...options } : selection),
    };
}
