/**
 * @file background.ts
 * @description Runs follow-up work (notifications) after a response without
 *   making the request wait or fail. Errors are logged; the scheduler picks
 *   up anything that didn't happen (posts not yet announced, queued deliveries).
 */
export function inBackground(label: string, fn: () => Promise<unknown>): void {
  setImmediate(() => {
    fn().catch((e) => console.error(`[background] ${label}`, e instanceof Error ? e.message : e));
  });
}
