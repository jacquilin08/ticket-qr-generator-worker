export interface PollLoop {
  /** Stops scheduling and waits for the running iteration. */
  stop(): Promise<void>;
}

/** Runs `task` repeatedly, never overlapping with itself. */
export function startPollLoop(
  task: () => Promise<unknown>,
  intervalMs: number,
  onError: (error: unknown) => void,
): PollLoop {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();

  const tick = (): void => {
    current = (async () => {
      try {
        await task();
      } catch (error) {
        onError(error);
      }
      if (!stopped) {
        timer = setTimeout(tick, intervalMs);
      }
    })();
  };
  tick();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
