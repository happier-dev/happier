import { useRouter } from 'expo-router';

import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { PlanTaskSave } from './PlanTaskSave';
import type { usePlanTaskSave } from './usePlanTaskSave';

/** The Tasks part of an offered plan, with what the person can do about them. */
export function OfferedPlanTasks({ save, count, fromEarlierPlan }: Readonly<{
    save: ReturnType<typeof usePlanTaskSave>;
    count: number;
    fromEarlierPlan?: boolean;
}>) {
    const source = useOptionalSessionTranscriptSource();
    const router = useRouter();
    // A Run's own page has no transcript around it. A transcript without navigation opens nothing.
    const navigate = source ? source.navigate : (href: string) => router.push(href as never);
    const { openHref } = save;
    return <PlanTaskSave
        state={fromEarlierPlan && save.state.kind === 'saved' ? { ...save.state, fromEarlierPlan } : save.state}
        count={count}
        jobTitle={count > 1 ? save.jobTitle : undefined}
        onOpen={openHref && navigate ? () => navigate(openHref) : undefined}
        onCheck={async () => { await save.check(); }}
        onSaveAsNew={async () => { await save.saveAsNew(); }}
        onCompare={save.compare}
        onUseNewVersion={async () => { await save.useNewVersion(); }}
        onLeaveChange={save.leaveChange}
    />;
}
