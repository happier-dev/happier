import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

import { createCliAccountKvJsonTransport } from '@/api/client/accountKvJsonTransport';
import type { StoredCredentials } from '@/persistence';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { recordRequesterMachineNotice, requesterMachineNoticeEnglish, requesterMachineNoticeKey, wasToldOfRequesterMachineUse } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';

type SettledRequesterNoticeState = 'pending' | 'claimed' | 'claimed_without_sign_in';

const settledNoticeStateByKey = new Map<string, SettledRequesterNoticeState>();
const inFlightNoticeByKey = new Map<string, { surface: 'cli' | 'agent'; sendsSignIn: boolean; promise: Promise<void> }>();

function buildNoticeScopeKey(input: Readonly<{ serverBaseUrl: string; token: string; machineId: string }>): string {
    const normalizedServer = input.serverBaseUrl.replace(/\/+$/, '');
    const tokenDigest = createHash('sha256').update(input.token).digest('hex');
    return `${normalizedServer}\0${tokenDigest}\0${input.machineId}`;
}

function readToldState(value: unknown): 'claimed' | 'claimed_without_sign_in' | undefined {
    return wasToldOfRequesterMachineUse(value, true) ? 'claimed' : wasToldOfRequesterMachineUse(value, false) ? 'claimed_without_sign_in' : undefined;
}

function isPendingNoticeValue(value: unknown): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Names each default account that goes along to somebody else's Machine. The person didn't type it, so it is said at every start. */
export function reportDefaultAccountUse(accounts: ConnectedServiceBindingsV2): void {
    for (const [service, binding] of Object.entries(accounts.bindingsByServiceId)) {
        if (binding.source !== 'connected' || binding.selection !== 'profile') continue;
        const line = requesterMachineNoticeEnglish.usesDefaultAccount({ account: binding.profileId, service });
        process.stderr.write(`${stripVTControlCharacters(line).replace(/\p{Cc}/gu, ' ')}\n`);
    }
}

/** Runs independently of credential delivery. A failed notice leaves the Action free to finish. */
export function reportRequesterMachineUse(input: Readonly<{
    credentials: StoredCredentials;
    serverBaseUrl: string;
    machineId: string;
    /** Asked only when the line is printed: the dispatch itself reads the Machine without its name. */
    readMachineName?: () => Promise<string | undefined>;
    /** Display name from Home's Machine access record, when available. */
    owner?: string | null;
    surface: 'cli' | 'agent';
    /** The Home made this Session start scoped: the line says what the owner sees, not that the sign-in is stored. */
    startsScoped?: boolean;
    /** That scoped start brought the sign-in made for the Machine. */
    sendsSignIn?: boolean;
}>): void {
    const scopeKey = buildNoticeScopeKey({
        serverBaseUrl: input.serverBaseUrl,
        token: input.credentials.token,
        machineId: input.machineId,
    });
    const sendsSignIn = !input.startsScoped || input.sendsSignIn === true;
    const settled = settledNoticeStateByKey.get(scopeKey);
    if (settled === 'claimed' || (settled === 'claimed_without_sign_in' && !sendsSignIn) || (settled === 'pending' && input.surface === 'agent')) {
        return;
    }
    const existingInFlight = inFlightNoticeByKey.get(scopeKey);
    if (existingInFlight) {
        if ((input.surface === 'agent' || existingInFlight.surface === 'cli') && (existingInFlight.sendsSignIn || !sendsSignIn)) {
            return;
        }
        // Wait for the in-flight write, then tell what it leaves untold.
        void existingInFlight.promise.then(() => {
            reportRequesterMachineUse(input);
        });
        return;
    }

    const pendingWork = (async () => {
        const { compareAndSet } = createCliAccountKvJsonTransport({
            credentials: input.credentials,
            serverBaseUrl: input.serverBaseUrl,
            key: requesterMachineNoticeKey(input.machineId),
            resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${input.credentials.token}` }),
        });
        const trackedCompareAndSet: Parameters<typeof recordRequesterMachineNotice>[0] = async (value, version) => {
            const result = await compareAndSet(value, version);
            const told = readToldState(result.success ? value : result.value);
            if (told || result.success) {
                settledNoticeStateByKey.set(scopeKey, told ?? 'pending');
            } else if (isPendingNoticeValue(result.value) && settledNoticeStateByKey.get(scopeKey) !== 'claimed') {
                settledNoticeStateByKey.set(scopeKey, 'pending');
            }
            return result;
        };
        const claimed = await recordRequesterMachineNotice(trackedCompareAndSet, { pending: input.surface === 'agent', sendsSignIn });
        if (!claimed) return;
        const machine = await input.readMachineName?.() || input.machineId;
        const title = input.owner
            ? requesterMachineNoticeEnglish.runsOn({ owner: input.owner, machine })
            : requesterMachineNoticeEnglish.runsOnSomeoneElses({ machine });
        const terminalTitle = stripVTControlCharacters(title).replace(/\p{Cc}/gu, ' ');
        const told = input.startsScoped
            ? input.sendsSignIn ? requesterMachineNoticeEnglish.scopedStartWithSignIn : requesterMachineNoticeEnglish.scopedStart : requesterMachineNoticeEnglish.toldOnce;
        process.stderr.write(`${terminalTitle}. ${told}\n`);
    })()
        .catch(() => { /* The notice is best effort and independent of the Action. */ })
        .finally(() => {
            if (inFlightNoticeByKey.get(scopeKey)?.promise === pendingWork) {
                inFlightNoticeByKey.delete(scopeKey);
            }
        });
    inFlightNoticeByKey.set(scopeKey, { surface: input.surface, sendsSignIn, promise: pendingWork });
}
