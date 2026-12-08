export async function printBrowserFamilyHelp(args: readonly string[]): Promise<void> {
  if (args[1] === 'help' && !args.includes('--help') && !args.includes('-h')) {
    const { renderPublishedActionCliRootHelp } = await import('@/cli/actions/publishedHelp');
    console.log(renderPublishedActionCliRootHelp('browser'));
  } else if (args[1] === 'sandbox') {
    printBrowserSandboxHelp();
  } else {
    await printBrowserHelp();
  }
}

export async function printBrowserHelp(): Promise<void> {
  const { renderPublishedActionCliRootHelp } = await import('@/cli/actions/publishedHelp');
  console.log(`${renderPublishedActionCliRootHelp('browser')}\n  happier browser sandbox install [--print]\n    Allow the managed Chromium executable to use its Linux sandbox (sudo).`);
}

export function printBrowserSandboxHelp(): void {
  console.log('happier browser sandbox install [--print]\nInstalls an executable-scoped AppArmor userns profile with one sudo action. --print displays the profile without applying it.');
}
