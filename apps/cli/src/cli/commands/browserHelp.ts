export async function printBrowserFamilyHelp(args: readonly string[]): Promise<void> {
  if (args[1] === 'help' && !args.includes('--help') && !args.includes('-h')) {
    const { renderPublishedActionCliRootHelp } = await import('@/cli/actions/publishedHelp');
    console.log(renderPublishedActionCliRootHelp('browser'));
  } else if (args[1] === 'sandbox') {
    printBrowserSandboxHelp();
  } else if (args[1] === 'native-host') {
    printBrowserNativeHostHelp();
  } else {
    await printBrowserHelp();
  }
}

export async function printBrowserHelp(): Promise<void> {
  const { renderPublishedActionCliRootHelp } = await import('@/cli/actions/publishedHelp');
  console.log(`${renderPublishedActionCliRootHelp('browser')}\n  happier browser sandbox install [--print]\n    Allow the managed Chromium executable to use its Linux sandbox (sudo).\n  happier browser native-host\n    Run the stdio Native Messaging host bridge for the Happier browser extension.`);
}

export function printBrowserSandboxHelp(): void {
  console.log('happier browser sandbox install [--print]\nInstalls an executable-scoped AppArmor userns profile with one sudo action. --print displays the profile without applying it.');
}

export function printBrowserNativeHostHelp(): void {
  console.log('happier browser native-host\nRuns the stdio Chrome Native Messaging host bridge connecting the Happier browser extension to the local daemon.');
}
