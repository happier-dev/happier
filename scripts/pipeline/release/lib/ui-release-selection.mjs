// @ts-check

/**
 * UI target selection includes web unless explicitly excluded or scoped to native only.
 * @param {{ deployTargets: string[]; uiExpoAction: string; desktopMode: string; publishUiWeb: boolean }} input
 */
export function shouldPublishUiWeb(input) {
  const nativeOnly = ['native', 'native_submit'].includes(input.uiExpoAction)
    && input.desktopMode === 'none';
  return input.deployTargets.includes('ui') && input.publishUiWeb && !nativeOnly;
}
