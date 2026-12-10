import { isCodexCloudRuntimeDescriptor } from '@happier-dev/plugins-codex/protocol/runtimeDescriptorV1';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

export function sessionUsesCodexCloud(ownerMetadata: unknown): boolean {
    return isCodexCloudRuntimeDescriptor(readRuntimeDescriptorV1FromMetadata(ownerMetadata));
}
