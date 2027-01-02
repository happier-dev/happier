import * as React from 'react';
import {
    resolveCodingPromptBehaviorV1,
    type CodingPromptBehaviorOverridesV1,
} from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';

import { getSessionTitleGeneratorChoices, readSessionTitleGeneratorChoice } from '@/components/settings/llmTasks/sessionTitleGeneratorChoices';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

const INHERIT = '__account__';

export function SlimProfilePromptBehaviorFields(props: Readonly<{
    scope?: ServerAccountScope | null;
    value: CodingPromptBehaviorOverridesV1 | undefined;
    onChange: (value: CodingPromptBehaviorOverridesV1 | undefined) => void;
}>) {
    const accountBehavior = resolveCodingPromptBehaviorV1({
        codingPromptBehaviorV1: useScopedAccountSetting(props.scope, 'codingPromptBehaviorV1'),
    });
    const [openMenu, setOpenMenu] = React.useState<'title' | 'responses' | 'helpers' | null>(null);

    const update = React.useCallback((patch: Partial<CodingPromptBehaviorOverridesV1>) => {
        const next = { ...props.value, ...patch };
        const compact = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
        props.onChange(Object.keys(compact).length > 0 ? compact as CodingPromptBehaviorOverridesV1 : undefined);
    }, [props]);

    const titleOverride = props.value?.sessionTitleUpdates;
    const titleChoices = getSessionTitleGeneratorChoices();
    const accountTitleChoice = readSessionTitleGeneratorChoice(accountBehavior);
    const accountTitleLabel = titleChoices.find(choice => choice.id === accountTitleChoice)?.title ?? '';
    const legacyTitleLabel = titleOverride === 'initial'
        ? t('settingsSession.promptPersonalization.askAgentToRenameSessionsInitialTitle')
        : titleOverride === 'ongoing'
            ? t('settingsSession.promptPersonalization.askAgentToRenameSessionsOngoingTitle')
            : null;
    const responseOverride = props.value?.responseOptions;
    const helpersOverride = props.value?.workingWithHelpersGuidance;
    const accountHelpersLabel = t(accountBehavior.workingWithHelpersGuidance ? 'common.enabled' : 'common.disabled');

    return <ItemGroup
        title={t('settingsSession.promptPersonalization.title')}
        description={t('settingsSession.promptPersonalization.footer')}
    >
        <DropdownMenu
            open={openMenu === 'title'}
            onOpenChange={(open) => setOpenMenu(open ? 'title' : null)}
            variant="selectable"
            search={false}
            showCategoryTitles={false}
            matchTriggerWidth
            connectToTrigger
            rowKind="item"
            selectedId={legacyTitleLabel ? null : titleOverride ?? INHERIT}
            itemTrigger={{
                title: t('settingsBackgroundTasks.sessionTitleGenerator'),
                subtitle: titleOverride === undefined
                    ? t('profiles.defaultPermissions.accountDefaultSubtitle', { label: accountTitleLabel })
                    : undefined,
                showSelectedSubtitle: false,
                detailFormatter: (selected) => legacyTitleLabel ?? selected?.title ?? null,
                itemProps: { testID: 'profile-prompt-title-updates-trigger', accessoryLayout: 'adaptive' },
            }}
            items={[
                {
                    id: INHERIT,
                    title: t('profiles.defaultPermissions.useAccountDefault'),
                    subtitle: t('profiles.defaultPermissions.currently', { label: accountTitleLabel }),
                },
                ...titleChoices.map(choice => ({ ...choice, testID: `profile-prompt-title-generator:${choice.id}` })),
            ]}
            onSelect={(id) => {
                const choice = titleChoices.find(option => option.id === id);
                if (id === INHERIT || choice) update({ sessionTitleUpdates: choice?.id });
                setOpenMenu(null);
            }}
        />
        <DropdownMenu
            open={openMenu === 'responses'}
            onOpenChange={(open) => setOpenMenu(open ? 'responses' : null)}
            variant="selectable"
            search={false}
            showCategoryTitles={false}
            matchTriggerWidth
            connectToTrigger
            rowKind="item"
            selectedId={responseOverride ?? INHERIT}
            itemTrigger={{
                title: t('settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsTitle'),
                subtitle: responseOverride
                    ? t(responseOverride === 'agent'
                        ? 'settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsEnabledSubtitle'
                        : 'settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsDisabledSubtitle')
                    : t('profiles.defaultPermissions.accountDefaultSubtitle', {
                        label: t(accountBehavior.responseOptions === 'agent' ? 'common.enabled' : 'common.disabled'),
                    }),
                showSelectedSubtitle: false,
                itemProps: { testID: 'profile-prompt-response-options-trigger' },
            }}
            items={[
                {
                    id: INHERIT,
                    title: t('profiles.defaultPermissions.useAccountDefault'),
                    subtitle: t('profiles.defaultPermissions.currently', {
                        label: t(accountBehavior.responseOptions === 'agent' ? 'common.enabled' : 'common.disabled'),
                    }),
                },
                {
                    id: 'agent',
                    title: t('common.enabled'),
                    subtitle: t('settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsEnabledSubtitle'),
                },
                {
                    id: 'disabled',
                    title: t('common.disabled'),
                    subtitle: t('settingsSession.promptPersonalization.askAgentToSuggestReplyOptionsDisabledSubtitle'),
                },
            ]}
            onSelect={(id) => {
                update({ responseOptions: id === INHERIT ? undefined : id as 'agent' | 'disabled' });
                setOpenMenu(null);
            }}
        />
        <DropdownMenu
            open={openMenu === 'helpers'}
            onOpenChange={(open) => setOpenMenu(open ? 'helpers' : null)}
            variant="selectable"
            search={false}
            showCategoryTitles={false}
            matchTriggerWidth
            connectToTrigger
            rowKind="item"
            selectedId={helpersOverride === undefined ? INHERIT : helpersOverride ? 'on' : 'off'}
            itemTrigger={{
                title: t('settingsSession.promptPersonalization.workingWithHelpersGuidanceTitle'),
                subtitle: helpersOverride === undefined
                    ? t('profiles.defaultPermissions.accountDefaultSubtitle', { label: accountHelpersLabel })
                    : t('settingsSession.promptPersonalization.workingWithHelpersGuidanceDescription'),
                showSelectedSubtitle: false,
                itemProps: { testID: 'profile-prompt-working-with-helpers-trigger' },
            }}
            items={[
                {
                    id: INHERIT,
                    title: t('profiles.defaultPermissions.useAccountDefault'),
                    subtitle: t('profiles.defaultPermissions.currently', { label: accountHelpersLabel }),
                },
                { id: 'on', title: t('common.enabled') },
                { id: 'off', title: t('common.disabled') },
            ]}
            onSelect={(id) => {
                update({ workingWithHelpersGuidance: id === INHERIT ? undefined : id === 'on' });
                setOpenMenu(null);
            }}
        />
    </ItemGroup>;
}
