export function loadPiPoolMoveVendorModules() {
  return Promise.all([
    import('pi-coding-agent-0821'),
    import('pi-ai-0821/providers/all'),
  ]);
}
