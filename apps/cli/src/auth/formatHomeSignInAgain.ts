export function formatHomeSignInAgain(command: string): string {
  return `This computer must be signed in again. Run: ${command} auth login --force`;
}
