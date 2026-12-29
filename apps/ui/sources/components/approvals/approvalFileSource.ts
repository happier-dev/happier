import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { FilesystemWriteFileInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';

export function readApprovalFileSource(request: Pick<ApprovalRequest, 'actionId' | 'actionArgs'>) {
    if (request.actionId !== 'daemon.filesystem.writeFile') return null;
    // Read raw validated operands, never the human-readable/quoted approval projection.
    const input = FilesystemWriteFileInputSchema.safeParse(request.actionArgs);
    if (!input.success) return null;
    const { rootPath, path, workspace } = input.data;
    return { rootPath, path, ...(workspace ? { workspace } : {}) };
}
