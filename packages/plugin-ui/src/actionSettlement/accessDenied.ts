export const PLUGIN_UI_ACCESS_DENIED_CODES: ReadonlySet<string> = new Set([
  'denied',
  'permission_denied',
  'deployment_access_denied',
  'credential_scope_denied',
  'action_forbidden',
  'plugin_resource_path_denied',
]);

export function isPluginUiAccessDeniedCode(code: string): boolean {
  return PLUGIN_UI_ACCESS_DENIED_CODES.has(code);
}
