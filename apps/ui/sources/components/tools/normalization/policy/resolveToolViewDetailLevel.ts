import { isUserShellToolInput } from '@/sync/domains/messages/userShellToolInput';

export type ToolViewDetailLevel = 'title' | 'compact' | 'summary' | 'full';

export function resolveToolViewDetailLevel(params: {
    toolName: string;
    toolInput: unknown;
    detailLevelDefault: ToolViewDetailLevel;
    detailLevelDefaultLocalControl: ToolViewDetailLevel;
    detailLevelByToolName: Record<string, ToolViewDetailLevel> | null | undefined;
}): ToolViewDetailLevel {
    const override = params.detailLevelByToolName?.[params.toolName];
    if (override === 'title' || override === 'compact' || override === 'summary' || override === 'full') {
        return override;
    }

    if (isUserShellToolInput(params.toolInput)) {
        return params.detailLevelDefault === 'full' ? 'full' : 'summary';
    }

    const sessionMode = (params.toolInput as any)?._happier?.sessionMode ?? (params.toolInput as any)?._happy?.sessionMode;
    if (sessionMode === 'local_control') {
        return params.detailLevelDefaultLocalControl;
    }

    return params.detailLevelDefault;
}
