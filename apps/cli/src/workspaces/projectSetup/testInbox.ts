import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';

import WebSocket from 'ws';
import { z } from 'zod';
import type { ProjectTestInboxLaunchBindingV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import type { TestInboxCodeReadInputV1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import {
    formatProjectManagedServicePreviewAddress,
    readProjectManagedServicePreviewEndpoint,
} from '@/daemon/local/services/preview/projectEndpoint';
import type { ProjectLoopbackAddress } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import type { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';

const MAILPIT_SMTP_TARGET_PORT = 1025;
const MAILPIT_HTTP_TARGET_PORT = 8025;

const recipients = z.array(z.object({ Address: z.string() }));
const messageSummary = z.object({ ID: z.string(), To: recipients });
const searchPage = z.object({ messages: z.array(messageSummary).nullable(), total: z.number() });
const messageText = z.object({ To: recipients, Text: z.string() });
const newMessage = z.object({ Type: z.literal('new'), Data: z.object({ To: recipients }) });

function extractCode(text: string, pattern?: RegExp): string | undefined {
    if (pattern) {
        const match = pattern.exec(text);
        return (match?.[1] ?? match?.[0]) || undefined;
    }
    const labeled = /\b(?:code|otp|pin)\b[^\d\r\n]*([0-9]{4,8})\b/i.exec(text);
    const standalone = /^\s*([0-9]{4,8})\s*$/.exec(text);
    const signInLink = /\b(?:sign[ -]?in|log[ -]?in|magic link|verif(?:y|ication))\b[\s\S]*?(https?:\/\/[^\s<>"\]]+)/i.exec(text);
    return labeled?.[1] ?? standalone?.[1] ?? signInLink?.[1]?.replace(/[.,;)]+$/, '');
}

export async function readTestInboxCode(input: Readonly<{
    baseUrl: string;
    address: string;
    pattern?: string | RegExp;
    signal: AbortSignal;
}>): Promise<string> {
    input.signal.throwIfAborted();
    const pattern = typeof input.pattern === 'string' ? new RegExp(input.pattern) : input.pattern;
    const matchesAddress = (to: z.infer<typeof recipients>) =>
        to.some(({ Address }) => Address.toLowerCase() === input.address.toLowerCase());
    const unavailable = new AbortController();
    const signal = AbortSignal.any([input.signal, unavailable.signal]);
    const endpoint = new URL('/api/events', input.baseUrl);
    endpoint.protocol = 'ws:';
    const socket = new WebSocket(endpoint);
    const disconnected = () => unavailable.abort();
    socket.on('error', disconnected);
    socket.once('close', disconnected);

    let pending = true;
    let wake: (() => void) | undefined;
    socket.on('message', data => {
        let value: unknown;
        try {
            value = JSON.parse(data.toString());
        } catch {
            return;
        }
        const event = newMessage.safeParse(value);
        if (!event.success || !matchesAddress(event.data.Data.To)) return;
        pending = true;
        wake?.();
    });
    const readJSON = async (url: URL): Promise<unknown> => {
        const response = await fetch(url, { signal, redirect: 'error' });
        if (!response.ok) throw new Error('test_inbox_service_unavailable');
        return response.json();
    };
    const readNewest = async (): Promise<string | undefined> => {
        const url = new URL('/api/v1/search', input.baseUrl);
        // Mailpit's to: operator also matches substrings, so verify the exact recipient before reading a body.
        url.searchParams.set('query', `to:${input.address}`);
        let start = 0;
        for (;;) {
            url.searchParams.set('start', String(start));
            const page = searchPage.parse(await readJSON(url));
            const messages = page.messages ?? [];
            const newest = messages.find(message => matchesAddress(message.To));
            if (newest) {
                const message = messageText.parse(await readJSON(
                    new URL(`/api/v1/message/${encodeURIComponent(newest.ID)}`, input.baseUrl),
                ));
                return matchesAddress(message.To) ? extractCode(message.Text, pattern) : undefined;
            }
            start += messages.length;
            if (!messages.length || start >= page.total) return undefined;
        }
    };
    try {
        await once(socket, 'open', { signal });
        for (;;) {
            signal.throwIfAborted();
            if (pending) {
                pending = false;
                const code = await readNewest();
                if (code !== undefined) return code;
                continue;
            }
            await new Promise<void>(resolve => {
                const finish = () => {
                    signal.removeEventListener('abort', finish);
                    wake = undefined;
                    resolve();
                };
                wake = finish;
                signal.addEventListener('abort', finish, { once: true });
            });
        }
    } finally {
        socket.terminate();
    }
}

type TestInboxOwner = Pick<ReturnType<typeof createManagedServicesOwner>, 'resolveProjectServiceDeclaration'>;
type TestInboxProjectService = TestInboxCodeReadInputV1['projectService'];
type TestInboxRequester = Readonly<{ accountId: string; serverId: string }>;

function resolveProjectTestInbox(
    owner: TestInboxOwner,
    projectService: TestInboxProjectService,
    requester: TestInboxRequester,
) {
    const root = normalizeWorkspaceRootPathV1(projectService.rootPath);
    const handle = owner.resolveProjectServiceDeclaration(projectService.serviceId, candidate =>
        candidate.requester.accountId === requester.accountId && candidate.requester.serverId === requester.serverId
        && candidate.workspace.machineId === projectService.machineId && candidate.workspace.id === projectService.workspaceId
        && normalizeWorkspaceRootPathV1(candidate.workspace.rootPath) === root);
    const selection = handle?.kind === 'workspace' ? handle.declaration.selection : undefined;
    const serviceName = selection?.kind === 'manifest' ? selection.name : selection?.source.target ?? projectService.serviceId;
    const failure = (errorCode: string) => ({
        ok: false as const, error: errorCode === 'cancelled' ? errorCode : serviceName,
        errorCode, details: { serviceId: projectService.serviceId },
    });
    return { handle, failure };
}

export async function readProjectTestInboxCode(
    owner: TestInboxOwner,
    input: TestInboxCodeReadInputV1,
    requester: TestInboxRequester,
    signal: AbortSignal,
) {
    const { handle, failure } = resolveProjectTestInbox(owner, input.projectService, requester);
    const { address } = input;
    let pattern: RegExp | undefined;
    try {
        pattern = input.pattern === undefined ? undefined : new RegExp(input.pattern);
    } catch {
        return failure('test_inbox_invalid_pattern');
    }
    if (!handle || handle.kind !== 'workspace') return failure('test_inbox_service_missing');
    if (!handle.isCurrent() || !handle.isServing() || handle.retirementSignal.aborted) {
        return failure('test_inbox_service_unavailable');
    }
    const admittedSignal = AbortSignal.any([signal, handle.retirementSignal]);
    try {
        const endpoint = handle.snapshot().mode === 'native'
            ? (await handle.readOwnedLoopbackListeners?.(admittedSignal, MAILPIT_HTTP_TARGET_PORT))?.[0]
            : readProjectManagedServicePreviewEndpoint(handle);
        if (!endpoint) return failure('test_inbox_service_unavailable');
        const baseUrl = `http://${formatProjectManagedServicePreviewAddress({ ...endpoint, scheme: 'http' })}`;
        const code = await readTestInboxCode({ baseUrl, address, pattern, signal: admittedSignal });
        return { code };
    } catch {
        return failure(signal.aborted ? 'cancelled' : 'test_inbox_service_unavailable');
    }
}

async function readSmtpGreeting(address: ProjectLoopbackAddress, signal: AbortSignal): Promise<ProjectLoopbackAddress> {
    signal.throwIfAborted();
    // SMTP sends first. Finish the write side without sending commands so listeners
    // waiting for client input (such as HTTP) can close without a probe timeout.
    const socket = createConnection({ ...address, signal }, () => socket.end());
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    try {
        for await (const greeting of lines) {
            if (/^220 [^ ]+ Mailpit ESMTP Service ready$/.test(greeting)) return address;
            break;
        }
        throw new Error('test_inbox_service_unavailable');
    } finally {
        lines.close();
        socket.destroy();
    }
}

/** Resolves the Project mailbox once, at app launch, using the same custody as inbox reads. */
export async function prepareProjectTestInboxEnvironment(
    owner: TestInboxOwner,
    workspace: Omit<TestInboxProjectService, 'serviceId'>,
    binding: ProjectTestInboxLaunchBindingV1,
    requester: TestInboxRequester,
    signal: AbortSignal,
) {
    const { handle, failure } = resolveProjectTestInbox(owner, { ...workspace, serviceId: binding.serviceId }, requester);
    if (!handle || handle.kind !== 'workspace') return failure('test_inbox_service_missing');
    if (!handle.isCurrent() || !handle.isServing() || handle.retirementSignal.aborted) {
        return failure('test_inbox_service_unavailable');
    }

    const admittedSignal = AbortSignal.any([signal, handle.retirementSignal]);
    const probe = new AbortController();
    try {
        const targetPort = handle.snapshot().mode === 'native' ? MAILPIT_SMTP_TARGET_PORT : undefined;
        const addresses = await handle.readOwnedLoopbackListeners?.(admittedSignal, targetPort) ?? [];
        const probeSignal = AbortSignal.any([admittedSignal, probe.signal]);
        const address = await Promise.any(addresses.map(candidate => readSmtpGreeting(candidate, probeSignal)));
        admittedSignal.throwIfAborted();
        const endpoint = formatProjectManagedServicePreviewAddress({ scheme: 'http', ...address });
        return { ok: true as const, environment: { [binding.variable]: `smtp://${endpoint}` } };
    } catch {
        return failure(signal.aborted ? 'cancelled' : 'test_inbox_service_unavailable');
    } finally {
        probe.abort();
    }
}
