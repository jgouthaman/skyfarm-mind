// Who is making the current request and for which feature, so llmGateway.ts
// can attribute tokens without every agent passing a user id down to it.
//
// server.ts opens one context per request and apiAuth.ts's resolveUserId
// fills in the user once the session is verified. The AsyncLocalStorage
// itself is created in server.ts and shared through globalThis: this file is
// reachable from modules that also get bundled for the browser, where
// node:async_hooks doesn't exist.

export interface UsageContext {
  feature: string;
  userId: string | null;
}

interface ContextStore {
  getStore(): UsageContext | undefined;
}

const KEY = Symbol.for("torqwings.usageContext");
const holder = globalThis as unknown as Record<symbol, ContextStore | undefined>;

export function registerUsageContextStore(store: ContextStore): void {
  holder[KEY] = store;
}

export function getUsageContext(): UsageContext | undefined {
  return holder[KEY]?.getStore();
}
