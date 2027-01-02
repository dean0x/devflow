import { setTimeout as delay } from 'node:timers/promises';

export interface FileRetryOptions {
  readonly platform?: NodeJS.Platform;
  readonly delay?: (ms: number) => Promise<void>;
  readonly beforeAttempt?: () => Promise<void>;
}

/** Repeat one filesystem operation after a short Windows file hold. Checks do not retry. */
export async function retryWindowsFileOperation<T>(
  operation: () => Promise<T>,
  options: FileRetryOptions = {},
): Promise<T> {
  const { platform = process.platform, delay: wait = delay, beforeAttempt } = options;
  for (let retry = 0; platform === 'win32' && retry < 4; retry++) {
    await beforeAttempt?.();
    try {
      return await operation();
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error;
      await wait(100);
    }
  }
  await beforeAttempt?.();
  return operation();
}
