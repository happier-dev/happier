import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';


export const USAGE = 'Usage: happier auth service status | use <endpoint> [--recovery-key] [--json] | logout';


export function describeAccountServiceKeyRequired(endpoint: string): string {
  return `That account needs its account key. Run \`${readCliToolName()} auth service use ${endpoint}\` and choose Use an account key.`;
}
