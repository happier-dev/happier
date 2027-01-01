import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { WorkTaskSaveRun, WorkTasksToSave, WorkTasksToSaveInput } from './workTasksToSave';

/** Where "Save as tasks" was pressed: the side pane's menu, the menu of Work over the whole width, or "Hand over the rest". */
export type WorkTasksPlace = 'pane' | 'page' | 'handOver';

export type WorkTasksPress = Readonly<{
    number: number; place: WorkTasksPlace; sessionId: string; serverId: string | null; account: ServerAccountScopeLifetime;
    offer: WorkTasksToSave & Pick<WorkTasksToSaveInput, 'projection'>;
    workflowRuns: readonly WorkTaskSaveRun[];
}>;

type WorkTasksPressState = Readonly<{
    press: WorkTasksPress | null;
    setPress: React.Dispatch<React.SetStateAction<WorkTasksPress | null>>;
    /** False while a save is running, or its answer is unknown: it is settled before another one begins. */
    finished: React.RefObject<boolean>;
}>;

const WorkTasksPressContext = React.createContext<WorkTasksPressState | null>(null);

/** One "Save as tasks" for a Session's Work, however many places draw that Work. */
export function WorkTasksPressProvider(props: React.PropsWithChildren) {
    const [press, setPress] = React.useState<WorkTasksPress | null>(null);
    const finished = React.useRef(true);
    const value = React.useMemo(() => ({ press, setPress, finished }), [press]);
    return <WorkTasksPressContext.Provider value={value}>{props.children}</WorkTasksPressContext.Provider>;
}

/** Null where there is no Work to save. */
export function useWorkTasksPress(): WorkTasksPressState | null {
    return React.useContext(WorkTasksPressContext);
}
