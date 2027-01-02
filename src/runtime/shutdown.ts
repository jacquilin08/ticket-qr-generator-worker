export type ShutdownStep = readonly [name: string, run: () => Promise<unknown>];

export interface ShutdownOptions {
  readonly steps: readonly ShutdownStep[];
  readonly timeoutMs: number;
  readonly onError: (step: string, error: unknown) => void;
}

/**
 * Returns an idempotent shutdown function. It runs the steps in order and resolves to
 * `true` only when all of them succeed within the time limit.
 */
export function createShutdown(options: ShutdownOptions): () => Promise<boolean> {
  let running: Promise<boolean> | null = null;

  const runSteps = async (): Promise<boolean> => {
    let clean = true;
    for (const [name, run] of options.steps) {
      try {
        await run();
      } catch (error) {
        clean = false;
        options.onError(name, error);
      }
    }
    return clean;
  };

  return () => {
    running ??= new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        options.onError('timeout', new Error('Shutdown timed out.'));
        resolve(false);
      }, options.timeoutMs);
      void runSteps().then((clean) => {
        clearTimeout(timer);
        resolve(clean);
      });
    });
    return running;
  };
}
