export interface RateGate {
    acquire(): Promise<void>;
}

export interface RateGateOptions {
    minSpacingMs: number;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
}

/**
 * Serializes callers through a queue and spaces each acquire by at least
 * minSpacingMs. Failures never poison the queue for later callers.
 */
export function createRateGate(options: RateGateOptions): RateGate {
    const { minSpacingMs, now, sleep } = options;
    let tail: Promise<void> = Promise.resolve();
    let lastAcquiredAt = -Infinity;

    return {
        acquire(): Promise<void> {
            const turn = tail.then(async () => {
                const elapsed = lastAcquiredAt === -Infinity
                    ? Infinity
                    : now() - lastAcquiredAt;
                const waitMs = minSpacingMs - elapsed;
                if (waitMs > 0) await sleep(waitMs);
                lastAcquiredAt = now();
            });
            tail = turn.then(() => undefined, () => undefined);
            return turn;
        },
    };
}
