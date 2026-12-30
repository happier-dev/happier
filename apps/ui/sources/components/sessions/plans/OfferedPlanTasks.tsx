import { useRouter } from 'expo-router';

import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import type { PlanCardProps } from './PlanCard';
import { PlanTaskSave } from './PlanTaskSave';
import type { usePlanTaskSave } from './usePlanTaskSave';

function useOpenSavedTasks({ openHref }: Pick<ReturnType<typeof usePlanTaskSave>, 'openHref'>): (() => void) | undefined {
    const source = useOptionalSessionTranscriptSource();
    const router = useRouter();
    // A Run's own page has no transcript around it. A transcript without navigation opens nothing.
    const navigate = source ? source.navigate : (href: string) => router.push(href as never);
    return openHref && navigate ? () => navigate(openHref) : undefined;
}

function OpenSavedTasks({ save }: Readonly<{ save: ReturnType<typeof usePlanTaskSave> }>) {
    const open = useOpenSavedTasks(save);
    return open ? <RoundButton testID="plan-task-save-open" size="small" display="secondary" title={t('session.planOutput.openSavedTasks')} onPress={open} /> : null;
}

/** The saved Tasks as the card's last row says them while the plan still waits. */
export function savedPlanTasks(save: ReturnType<typeof usePlanTaskSave> | null | undefined): PlanCardProps['saved'] {
    return save?.state.kind === 'saved' ? { count: save.state.count, open: <OpenSavedTasks save={save} /> } : undefined;
}

/** The Tasks part of an offered plan, with what the person can do about them. */
export function OfferedPlanTasks({ save, titles, fromEarlierPlan }: Readonly<{
    save: ReturnType<typeof usePlanTaskSave>;
    titles: readonly string[];
    fromEarlierPlan?: boolean;
}>) {
    const open = useOpenSavedTasks(save);
    return <PlanTaskSave
        state={fromEarlierPlan && save.state.kind === 'saved' ? { ...save.state, fromEarlierPlan } : save.state}
        count={titles.length}
        titles={titles}
        onOpen={open}
        onCheck={async () => { await save.check(); }}
        onSaveAsNew={async () => { await save.saveAsNew(); }}
        onCompare={save.compare}
        onUseNewVersion={async () => { await save.useNewVersion(); }}
        onLeaveChange={save.leaveChange}
    />;
}
