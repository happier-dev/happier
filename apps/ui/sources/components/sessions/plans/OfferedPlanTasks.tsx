import { useCallback } from 'react';
import { useRouter } from 'expo-router';

import { usePluginPageLaunchInputStaging } from '@/components/plugins/pages/pluginPageNavigation';
import { parsePluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { buildPluginSurfaceDestinationId } from '@/components/plugins/surfaces/pluginSurfaceDestinations';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import type { PlanCardProps } from './PlanCard';
import { PlanTaskChoices } from './PlanTaskChoices';
import { PlanTaskSave } from './PlanTaskSave';
import type { usePlanTaskSave } from './usePlanTaskSave';

/** Opens a page from where the plan stands. */
export function usePlanPageNavigation(): ((page: string) => void) | undefined {
    const source = useOptionalSessionTranscriptSource();
    const router = useRouter();
    const navigateApp = useCallback((page: string) => router.push(page as never), [router]);
    // A Run's own page has no transcript around it. A transcript without navigation opens nothing.
    return source ? source.navigate ?? undefined : navigateApp;
}

export function useOpenPlanPage(href: string | null): (() => void) | undefined {
    const navigate = usePlanPageNavigation();
    return href && navigate ? () => navigate(href) : undefined;
}

export function useOpenSavedPlanTasks(
    save: Pick<ReturnType<typeof usePlanTaskSave>, 'account' | 'openHref' | 'saved' | 'trackerDestination'>,
    navigate: ((page: string) => void) | undefined,
) {
    const stage = usePluginPageLaunchInputStaging();
    const { account, openHref, trackerDestination } = save;
    const jobTaskId = save.saved?.jobTaskId;
    const open = useCallback(() => {
        if (!navigate || !openHref) return;
        if (jobTaskId && trackerDestination && account?.isCurrent()) {
            const route = parsePluginAppPageRoutePath(openHref);
            if (route) stage({
                pageId: buildPluginSurfaceDestinationId(route.pluginId, route.localId),
                subPath: route.subPath,
                input: { savedPlanTrackerCopy: { jobTaskId, destination: trackerDestination } },
            });
        }
        navigate(openHref);
    }, [account, jobTaskId, navigate, openHref, stage, trackerDestination]);
    return navigate && openHref ? open : undefined;
}

function OpenSavedTasks({ save }: Readonly<{ save: ReturnType<typeof usePlanTaskSave> }>) {
    const navigate = usePlanPageNavigation();
    const open = useOpenSavedPlanTasks(save, navigate);
    return open ? <RoundButton testID="plan-task-save-open" size="small" display="secondary" title={t('session.planOutput.openSavedTasks')} onPress={open} /> : null;
}

/** The saved Tasks as the card's last row says them while the plan still waits. */
export function savedPlanTasks(save: ReturnType<typeof usePlanTaskSave> | null | undefined): PlanCardProps['saved'] {
    return save?.state.kind === 'saved' ? { count: save.state.count, open: <OpenSavedTasks save={save} /> } : undefined;
}

/** The question which of the person's Tasks a plan's Task is, as the save's row asks it. */
export function planTaskChoiceProps(save: ReturnType<typeof usePlanTaskSave>, serverId: string | null | undefined, testID: string) {
    return save.taskChoice ? {
        choices: <PlanTaskChoices choices={save.taskChoice.choices} serverId={serverId} testID={`${testID}-choice`} onChoose={task => void save.chooseTask(task)} />,
        onCancelChoice: save.cancelTaskChoice,
    } : {};
}

/** The Tasks part of an offered plan, with what the person can do about them. */
export function OfferedPlanTasks({ save, titles, fromEarlierPlan, onSaveAsNew }: Readonly<{
    save: ReturnType<typeof usePlanTaskSave>;
    titles: readonly string[];
    fromEarlierPlan?: boolean;
    onSaveAsNew?: (() => Promise<void>) | null;
}>) {
    const navigate = usePlanPageNavigation();
    const open = useOpenSavedPlanTasks(save, navigate);
    const openChange = useOpenPlanPage(save.changeHref);
    return <PlanTaskSave
        state={fromEarlierPlan && save.state.kind === 'saved' ? { ...save.state, fromEarlierPlan } : save.state}
        count={titles.length}
        savedCount={save.saved?.tasks.length}
        titles={titles}
        onOpen={open}
        onCheck={async () => { await save.check(); }}
        onSaveAsNew={onSaveAsNew === undefined ? async () => { await save.saveAsNew(); } : onSaveAsNew ?? undefined}
        onCompare={openChange}
        {...planTaskChoiceProps(save, save.account?.scope.serverId, 'plan-task-save')}
    />;
}
