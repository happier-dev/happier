import * as React from 'react';

import type { MachineSleepInhibitionStatusV1 } from '@happier-dev/protocol';

import { useNowMs } from '@/hooks/time/useNowMs';
import { Modal } from '@/modal';
import { machineExtendSleepInhibition } from '@/sync/ops';
import {
    resolveExtendedSleepInhibitionStatus,
    resolveSleepInhibitionPresentation,
    type SleepInhibitionPresentation,
} from '@/sync/domains/machines/sleepInhibitionPresentation';
import { t } from '@/text';

type ExtensionResult = Readonly<{
    machineId: string;
    status: MachineSleepInhibitionStatusV1;
}>;

export type MachineSleepInhibitionController = Readonly<{
    presentation: SleepInhibitionPresentation | null;
    extending: boolean;
    extend: (minutes: number) => Promise<void>;
}>;

/**
 * Settings-side owner of the live keep-awake window. The heartbeat is the
 * durable source, but its roughly minute cadence would leave an extension tap
 * looking ignored, so the RPC response is presented immediately. Once a
 * heartbeat already contains the same or a later window it becomes the source
 * again. Expiry is evaluated against the shared minute clock, matching the
 * daemon's own release boundary.
 */
export function useMachineSleepInhibition(params: Readonly<{
    machineId: string;
    serverId?: string | null;
    telemeteredStatus: MachineSleepInhibitionStatusV1 | null;
}>): MachineSleepInhibitionController {
    const nowMs = useNowMs();
    const [extension, setExtension] = React.useState<ExtensionResult | null>(null);
    const [extending, setExtending] = React.useState(false);

    const status = resolveExtendedSleepInhibitionStatus({
        machineId: params.machineId,
        telemeteredStatus: params.telemeteredStatus,
        extension,
    });
    const presentation = resolveSleepInhibitionPresentation(status, nowMs);

    const extend = React.useCallback(async (minutes: number) => {
        if (extending) return;
        setExtending(true);
        try {
            const next = await machineExtendSleepInhibition(params.machineId, minutes, {
                serverId: params.serverId ?? null,
            });
            setExtension({ machineId: params.machineId, status: next });
        } catch (error) {
            Modal.alert(
                t('common.error'),
                error instanceof Error ? error.message : t('machine.notifications.sleepExtendFailed'),
            );
        } finally {
            setExtending(false);
        }
    }, [extending, params.machineId, params.serverId]);

    return { presentation, extending, extend };
}
