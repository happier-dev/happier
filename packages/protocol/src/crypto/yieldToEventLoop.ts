// Let other event-loop work run between units of synchronous crypto.
export function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}
