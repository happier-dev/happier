/** Admitted requests consume the route's local lifetime; its push owner withdraws it. */
export async function isRetainedManagedProviderInvocationCurrent(
  input: Readonly<{ readsRetainedAuthorityCurrent(): boolean }>,
): Promise<boolean> {
  try {
    return input.readsRetainedAuthorityCurrent();
  } catch {
    return false;
  }
}
