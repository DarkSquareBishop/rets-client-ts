import type { ResolvedClientConfig } from "./types.js";

type ReleaseFn = () => void;

const credentialLocks = new Map<string, Promise<void>>();

export async function withCredentialLock<T>(
  credentialKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = credentialLocks.get(credentialKey) ?? Promise.resolve();

  let release!: ReleaseFn;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  const gate = previous.then(() => current);
  credentialLocks.set(credentialKey, gate);

  await previous;

  try {
    return await fn();
  } finally {
    release();
    if (credentialLocks.get(credentialKey) === gate) {
      credentialLocks.delete(credentialKey);
    }
  }
}

export async function runWithSessionMode<T>(
  config: ResolvedClientConfig,
  loggedIn: boolean,
  login: () => Promise<void>,
  logout: () => Promise<void>,
  operation: () => Promise<T>,
): Promise<T> {
  const execute = async (): Promise<T> => {
    if (config.sessionMode === "per-request") {
      await login();
      try {
        return await operation();
      } finally {
        await logout();
      }
    }

    if (!loggedIn) {
      await login();
    }
    return operation();
  };

  if (config.sessionMode === "per-request") {
    return withCredentialLock(config.credentialKey, execute);
  }

  return execute();
}

export function resetCredentialLocksForTests(): void {
  credentialLocks.clear();
}
