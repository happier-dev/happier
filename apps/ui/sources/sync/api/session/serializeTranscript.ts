import { readWorkflowStepReportText } from '@/components/sessions/transcript/workflowStep/workflowStepReport';
import { isWithdrawnAssistantRow } from '@/sync/domains/messages/isWithdrawnAssistantRow';
import { readStoredSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import { sortTranscriptMessagesOldestFirst, type Message } from '@happier-dev/session-core/messages';

export type TranscriptExportFormat = 'markdown' | 'json';

type TranscriptRecord = Readonly<{
    id: string;
    createdAt: number;
    seq?: number;
    role: 'user' | 'assistant' | 'tool' | 'event';
    text?: string;
    attachments?: readonly Readonly<{ name: string; /** Absent when the file itself is no longer available. */ path?: string }>[];
    thinking?: true;
    tool?: Readonly<{
        name: string;
        input: unknown;
        result?: unknown;
        state: string;
        outputAvailability?: Readonly<{ status: 'expired'; days: number }> | Readonly<{ status: 'omitted' | 'unreadable' }>;
    }>;
    event?: unknown;
    children?: readonly TranscriptRecord[];
}>;

export type TranscriptExportOptions = Readonly<{
    /** Subagent transcripts nested under the tool call that started them; on unless turned off. */
    includeSubagents?: boolean;
    requestedToolOutput?: true;
}>;

function isExportableTranscriptMessage(message: Message): boolean {
    return !isWithdrawnAssistantRow(message) && (message.kind !== 'agent-event' || message.event.type !== 'allowed-action');
}

function transcriptChildren(message: Message, includeSubagents: boolean): readonly Message[] {
    return includeSubagents && message.kind === 'tool-call' ? message.children.filter(isExportableTranscriptMessage) : [];
}

function transcriptRecord(
    message: Message,
    includeSubagents: boolean,
    requestedToolOutput: boolean,
    format: TranscriptExportFormat,
): TranscriptRecord {
    const inlineImages = readStoredSessionMediaMessageMeta(message.meta)?.inlineImages ?? [];
    const identity = {
        ...(inlineImages.length ? { attachments: inlineImages.map(image => ({ name: image.name, ...(image.status === 'unavailable' ? {} : { path: image.path }) })) } : {}),
        id: message.realID ?? message.id,
        createdAt: message.createdAt,
        ...(message.seq === undefined ? {} : { seq: message.seq }),
    };
    switch (message.kind) {
        case 'user-text':
            return { ...identity, role: 'user', text: message.displayText ?? message.text };
        case 'agent-text':
            return { ...identity, role: 'assistant', text: format === 'markdown' ? readWorkflowStepReportText(message) : message.text, ...(message.isThinking ? { thinking: true } : {}) };
        case 'tool-call': {
            const { name, input, result, state, toolOutputAvailability } = message.tool;
            const outputAvailability = toolOutputAvailability?.status === 'available'
                ? { status: requestedToolOutput ? 'unreadable' as const : 'omitted' as const }
                : toolOutputAvailability;
            const children = transcriptChildren(message, includeSubagents);
            return {
                ...identity,
                role: 'tool',
                tool: {
                    name, input, result, state,
                    ...(outputAvailability ? { outputAvailability } : {}),
                },
                ...(children.length ? { children: children.map(child => transcriptRecord(child, includeSubagents, requestedToolOutput, 'json')) } : {}),
            };
        }
        case 'agent-event':
            return { ...identity, role: 'event', event: message.event };
    }
}

function markdownBlock(record: TranscriptRecord): string {
    if (record.text !== undefined) {
        const references = record.attachments?.map(({ name, path }) => `- ${JSON.stringify(name)}${path === undefined ? '' : ` (${JSON.stringify(path)})`}`).join('\n');
        return `## ${record.role === 'user' ? 'User' : record.thinking ? 'Assistant (thinking)' : 'Assistant'}\n\n${record.text}${references ? `\n\nAttachments\n${references}` : ''}`;
    }
    const body = JSON.stringify(record, null, 2);
    let longest = 0;
    for (const run of body.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
    const fence = '`'.repeat(Math.max(3, longest + 1));
    const label = record.tool ? `Tool: ${record.tool.name}` : 'Event';
    return `## ${label}\n\n${fence}json\n${body}\n${fence}`;
}

export function serializeTranscript(
    messages: readonly Message[],
    format: TranscriptExportFormat,
    options: TranscriptExportOptions = {},
): string {
    const includeSubagents = options.includeSubagents !== false;
    const records = sortTranscriptMessagesOldestFirst(messages.filter(isExportableTranscriptMessage))
        .map(message => transcriptRecord(message, includeSubagents, options.requestedToolOutput === true, format));
    return format === 'json'
        ? `${JSON.stringify(records, null, 2)}\n`
        : records.map(markdownBlock).join('\n\n') + (records.length ? '\n' : '');
}
