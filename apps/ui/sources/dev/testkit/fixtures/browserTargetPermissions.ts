import { BrowserTargetPermissionPolicyV1Schema } from '@happier-dev/protocol/browser/policy/v1';

/** The Browser policy owner's own default permission set, so a new required field reaches fixtures without edits. */
export function createBrowserTargetPermissionsFixture() {
    return BrowserTargetPermissionPolicyV1Schema.parse({});
}
