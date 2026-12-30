import * as React from 'react';

import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * A value that a press changes at once. While one write is on its way the next presses wait, and only the last of them
 * is sent. What was asked for stands until the saved value itself moves. `write` says in words why it was refused.
 */
export function useLastWrite<T extends string | number | null>(saved: T, write: ((value: T) => Promise<string | null>) | null) {
    const [asked, setAsked] = React.useState<Readonly<{ value: T; saved: T }> | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    const wanted = React.useRef<T>(saved);
    const sending = React.useRef(false);
    const fail = (reason: string) => { setAsked(null); setProblem(reason); };
    const send = async (target: NonNullable<typeof write>) => {
        sending.current = true;
        try {
            for (let sent: T | undefined; sent !== wanted.current;) {
                sent = wanted.current;
                const refused = await target(sent);
                if (refused !== null) return fail(refused);
            }
        } finally {
            sending.current = false;
        }
    };
    return {
        value: asked !== null && asked.saved === saved ? asked.value : saved,
        problem,
        set: write === null ? undefined : (value: T) => {
            wanted.current = value;
            setAsked({ value, saved });
            setProblem(null);
            if (!sending.current) fireAndForget(send(write), { tag: 'useLastWrite.set', onError: () => fail(t('errors.operationFailed')) });
        },
    };
}
