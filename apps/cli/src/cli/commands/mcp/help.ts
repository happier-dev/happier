export async function printMcpFamilyHelp(args: readonly string[]): Promise<void> {
  if (args[1] === 'serve' || args[1] === 'start') { printMcpServeUsage(); return; }
  const { printPublishedActionCliHelp } = await import('@/cli/actions/publishedHelp');
  const canonicalArgs = ['mcp', ...args.slice(1)];
  if (await printPublishedActionCliHelp(canonicalArgs, { exactOnly: true })) return;
  if (args[1] === 'servers') { await printMcpServersUsage(); return; }
  await printMcpUsage();
}

export function printMcpServeUsage(): void {
  console.log('happier mcp serve [--session <session-id>]');
  console.log('happier --server <saved-home> mcp serve [--session <session-id>]  # pin one Home for this process');
}

export async function printMcpUsage(): Promise<void> {
  const { renderPublishedActionCliRootHelp } = await import('@/cli/actions/publishedHelp');
  printMcpServeUsage();
  console.log(renderPublishedActionCliRootHelp('mcp'));
}

export async function printMcpServersUsage(): Promise<void> {
  const { renderPublishedActionCliRootHelp } = await import('@/cli/actions/publishedHelp');
  console.log(renderPublishedActionCliRootHelp('mcp', ['mcp', 'servers']));
}

