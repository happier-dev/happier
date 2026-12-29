
export const USAGE = `Usage: happier auth api-tokens create --label <label> [--expires-at <ISO date>] [--encryption] [--authorize-unattended-team-access] | list | revoke <tokenId> | revoke-all [--yes] [--json]
When asked to approve creation in the Happier app Inbox, keep this command open. It shows the new token once.
When revocation requires approval, the command returns a pending receipt. The token still works until you approve the request in the Happier app Inbox.`;

