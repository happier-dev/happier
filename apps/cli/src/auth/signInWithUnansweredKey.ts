import { presentNewRecoveryKey } from '@/auth/presentNewRecoveryKey';
import { promptInput } from '@/terminal/prompts/promptInput';

/**
 * The Home may have created the Account without its answer arriving. The new key is itself a way to sign in, so ask
 * with it; this never creates an Account. Without a `signedIn` the Home has none for this key, or the person gave up. While the
 * Home cannot be reached the key is shown before the first question, because the person may close the terminal instead of answering.
 */
export async function signInWithUnansweredKey<SignedIn>(secret: Uint8Array, home: Readonly<{
  name: 'Home' | 'sign-in service';
  /** Signs in to an existing Account with the key. Fails with the code `account-not-found` when there is none. */
  signIn: () => Promise<SignedIn>;
  signal?: AbortSignal;
  write?: (line: string) => void;
  prompt?: typeof promptInput;
}>): Promise<Readonly<{ signedIn: SignedIn | null; keyShown: boolean }>> {
  const write = home.write ?? ((line: string) => console.log(line));
  let keyShown = false;
  for (;;) {
    try {
      return { signedIn: await home.signIn(), keyShown };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'account-not-found') return { signedIn: null, keyShown };
      if (!keyShown) {
        write(`The ${home.name} did not answer, so your Account may already exist. If it does, this key opens it:`);
        presentNewRecoveryKey(secret, write);
        keyShown = true;
      }
      // A cancelled question is the same answer as no.
      const again = await (home.prompt ?? promptInput)('Check again [Y/n]? ', { signal: home.signal })
        .catch(() => 'n');
      if (/^n(?:o)?$/iu.test(again.trim())) return { signedIn: null, keyShown };
    }
  }
}
