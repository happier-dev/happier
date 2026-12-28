import * as React from 'react';

import { SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { storage } from '@/sync/domains/state/storage';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { AttachmentsUploadConfig } from '@/sync/domains/transfers/ops/uploadSessionAttachment';
import { DEFAULT_ATTACHMENT_UPLOAD_MAX_FILE_BYTES_V1 } from '@happier-dev/protocol/transfers/attachments/attachmentLimitsV1';

type AttachmentUploadSettings = Pick<Settings, 'attachmentsUploadsUploadLocation' | 'attachmentsUploadsWorkspaceRelativeDir'
    | 'attachmentsUploadsVcsIgnoreStrategy' | 'attachmentsUploadsVcsIgnoreWritesEnabled' | 'attachmentsUploadsMaxFileBytes'>;

export function resolveAttachmentsUploadConfig(settings: AttachmentUploadSettings): AttachmentsUploadConfig {
    const uploadLocation = settings.attachmentsUploadsUploadLocation === 'os_temp' ? 'os_temp' : 'workspace';
    const workspaceRelativeDir = typeof settings.attachmentsUploadsWorkspaceRelativeDir === 'string'
        && settings.attachmentsUploadsWorkspaceRelativeDir.trim().length > 0
        ? settings.attachmentsUploadsWorkspaceRelativeDir.trim() : SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT;
    const vcsIgnoreStrategy = settings.attachmentsUploadsVcsIgnoreStrategy === 'gitignore' || settings.attachmentsUploadsVcsIgnoreStrategy === 'none'
        ? settings.attachmentsUploadsVcsIgnoreStrategy : 'git_info_exclude';
    return { uploadLocation, workspaceRelativeDir, vcsIgnoreStrategy,
        vcsIgnoreWritesEnabled: settings.attachmentsUploadsVcsIgnoreWritesEnabled !== false,
        maxFileBytes: typeof settings.attachmentsUploadsMaxFileBytes === 'number' && Number.isFinite(settings.attachmentsUploadsMaxFileBytes)
            ? Math.max(1024, Math.floor(settings.attachmentsUploadsMaxFileBytes)) : DEFAULT_ATTACHMENT_UPLOAD_MAX_FILE_BYTES_V1 };
}

export function readAttachmentsUploadConfig(): AttachmentsUploadConfig {
    return resolveAttachmentsUploadConfig(storage.getState().settings);
}

const attachmentUploadSettings = [
    'attachmentsUploadsUploadLocation',
    'attachmentsUploadsWorkspaceRelativeDir',
    'attachmentsUploadsVcsIgnoreStrategy',
    'attachmentsUploadsVcsIgnoreWritesEnabled',
    'attachmentsUploadsMaxFileBytes',
] as const satisfies readonly (keyof AttachmentUploadSettings)[];

export function useAttachmentsUploadConfig(scope?: ServerAccountScope | null): AttachmentsUploadConfig {
    const { settings } = useScopedAccountSettingsValues(scope, attachmentUploadSettings);
    return React.useMemo(() => resolveAttachmentsUploadConfig(settings ?? settingsDefaults), [settings]);
}
