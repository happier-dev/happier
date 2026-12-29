import type { ProgressNotification, ServerContext } from '@/mcp/sdk/server';
import { logger } from '@/ui/logger';

const MCP_TOOL_PROGRESS_KEEPALIVE_INTERVAL_MS = 15_000;

export function startMcpToolProgress(context: ServerContext | undefined, signal = context?.mcpReq?.signal) {
    const request = context?.mcpReq;
    const progressToken = request?._meta?.progressToken;
    const notify = request?.notify;
    if ((typeof progressToken !== 'string' && typeof progressToken !== 'number') || !notify || signal?.aborted) {
        return;
    }

    let keepalives = 0;
    let stopped = false;
    const stop = () => {
        stopped = true;
        clearInterval(timer);
        signal?.removeEventListener('abort', stop);
    };
    const send = (metadata?: ProgressNotification['params']['_meta']) => {
        if (stopped) return;
        void notify({
            method: 'notifications/progress',
            params: { progressToken, progress: ++keepalives, ...(metadata ? { _meta: metadata } : {}) },
        }).catch((error) => {
            stop();
            logger.debug('[happierMCP] Failed to send tool progress', error);
        });
    };
    const timer = setInterval(send, MCP_TOOL_PROGRESS_KEEPALIVE_INTERVAL_MS);
    timer.unref?.();
    signal?.addEventListener('abort', stop, { once: true });

    return {
        send,
        stop,
        async forward(progress: Omit<ProgressNotification['params'], 'progressToken'>) {
            if (stopped) return;
            clearInterval(timer);
            // Once the tool reports its own progress, preserve its units and the ordering on this request.
            await notify({ method: 'notifications/progress', params: {
                ...progress,
                progressToken,
                progress: progress.progress + keepalives,
                ...(progress.total === undefined ? {} : { total: progress.total + keepalives }),
            } });
        },
    };
}
