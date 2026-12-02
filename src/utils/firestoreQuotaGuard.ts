export interface QuotaStatus {
  quotaExceeded: boolean;
  trippedUntilMs: number;
  remainingCooldownMs: number;
  tripCount: number;
  lastReason: string | null;
}

/**
 * Detects Firestore quota-exhausted errors across both Web SDK and Node/gRPC SDK error shapes.
 */
export function isQuotaExhaustedError(error: unknown): boolean {
  if (!error) return false;
  const errAny = error as any;
  const code = typeof errAny?.code === 'string' ? errAny.code.toLowerCase() : '';
  if (code === 'resource-exhausted' || code === '8') {
    return true;
  }

  const msg =
    typeof error === 'string'
      ? error
      : typeof errAny?.message === 'string'
      ? errAny.message
      : String(error);

  const lower = msg.toLowerCase();
  return (
    lower.includes('resource_exhausted') ||
    lower.includes('resource-exhausted') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('free daily write units per project') ||
    lower.includes('free daily read units per project')
  );
}

/**
 * Returns true if the error specifically indicates Firestore daily write quota exhaustion.
 */
export function isDailyWriteQuotaError(error: unknown): boolean {
  if (!isQuotaExhaustedError(error)) return false;
  const msg =
    typeof error === 'string'
      ? error
      : typeof (error as any)?.message === 'string'
      ? (error as any).message
      : String(error);
  const lower = msg.toLowerCase();
  return (
    lower.includes('free daily write units per project') ||
    lower.includes("rpc 'write' stream") ||
    lower.includes('write units')
  );
}

/**
 * Returns true if the error specifically indicates Firestore daily read quota exhaustion.
 */
export function isDailyReadQuotaError(error: unknown): boolean {
  if (!isQuotaExhaustedError(error)) return false;
  const msg =
    typeof error === 'string'
      ? error
      : typeof (error as any)?.message === 'string'
      ? (error as any).message
      : String(error);
  const lower = msg.toLowerCase();
  return (
    lower.includes('free daily read units per project') ||
    lower.includes('read units')
  );
}

/**
 * Returns timestamp (ms) of the next UTC midnight + 5 min buffer.
 */
export function computeNextUtcMidnightMs(now: number = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5, 0, 0);
}

/**
 * Returns timestamp (ms) of the next Firebase daily quota reset (08:05 UTC = midnight PST + 5m buffer).
 */
export function computeNextDailyQuotaResetMs(now: number = Date.now()): number {
  const d = new Date(now);
  const todayReset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 5, 0, 0);
  if (now < todayReset - 60_000) {
    return todayReset;
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 8, 5, 0, 0);
}

/**
 * Computes an appropriate circuit-breaker cooldown duration for a Firestore quota error.
 * Daily free-tier database quota errors pause until the next daily reset (midnight PT)
 * so the app does not repeatedly hammer an exhausted database all day.
 */
export function computeQuotaCooldownMs(
  error: unknown,
  now: number = Date.now(),
  fallbackCooldownMs: number = 15 * 60 * 1000
): number {
  const msg =
    typeof error === 'string'
      ? error
      : typeof (error as any)?.message === 'string'
      ? (error as any).message
      : String(error ?? '');
  const lower = msg.toLowerCase();
  const isDailyFreeTier =
    lower.includes('free daily write units per project') ||
    lower.includes('free daily read units per project') ||
    lower.includes('free tier database') ||
    lower.includes('per day');

  if (isDailyFreeTier) {
    const nextResetMs = computeNextDailyQuotaResetMs(now);
    return Math.max(fallbackCooldownMs, nextResetMs - now);
  }
  return fallbackCooldownMs;
}

/**
 * Circuit breaker that stops queuing doomed Firestore writes once RESOURCE_EXHAUSTED is encountered.
 */
export class QuotaCircuitBreaker {
  private trippedUntilMs = 0;
  private tripCount = 0;
  private lastReason: string | null = null;
  private readonly defaultCooldownMs: number;

  constructor(defaultCooldownMs: number = 15 * 60 * 1000) {
    this.defaultCooldownMs = defaultCooldownMs;
  }

  canAttempt(now: number = Date.now()): boolean {
    return now >= this.trippedUntilMs;
  }

  /**
   * Trips the circuit breaker. Returns true ONLY if it transitioned from open/ready -> tripped
   * (so callers can log the quota warning once without spamming console logs).
   */
  trip(reason?: string, now: number = Date.now(), cooldownMs?: number): boolean {
    const wasReady = this.canAttempt(now);
    const effectiveCooldown = cooldownMs ?? this.defaultCooldownMs;
    const nextUntil = now + Math.max(1000, effectiveCooldown);
    if (nextUntil > this.trippedUntilMs) {
      this.trippedUntilMs = nextUntil;
    }
    this.tripCount += 1;
    if (reason) {
      this.lastReason = reason;
    }
    return wasReady;
  }

  hydrateTrippedUntil(untilMs: number, reason?: string): void {
    if (Number.isFinite(untilMs) && untilMs > this.trippedUntilMs) {
      this.trippedUntilMs = untilMs;
      if (reason) this.lastReason = reason;
    }
  }

  reset(): void {
    this.trippedUntilMs = 0;
    this.lastReason = null;
  }

  getStatus(now: number = Date.now()): QuotaStatus {
    const remainingCooldownMs = Math.max(0, this.trippedUntilMs - now);
    return {
      quotaExceeded: remainingCooldownMs > 0,
      trippedUntilMs: this.trippedUntilMs,
      remainingCooldownMs,
      tripCount: this.tripCount,
      lastReason: this.lastReason,
    };
  }
}

interface ThrottleRecord {
  lastWrittenAt: number;
  lastSignature: string;
}

/**
 * Deduplicates and rate-limits high-frequency Firestore state/report writes so
 * continuous 100ms-2.5s simulation ticks don't exhaust Spark daily write quotas.
 */
export class WriteDeduplicator {
  private records = new Map<string, ThrottleRecord>();
  private readonly defaultMinIntervalMs: number;

  constructor(defaultMinIntervalMs: number = 30_000) {
    this.defaultMinIntervalMs = defaultMinIntervalMs;
  }

  shouldWrite(
    key: string,
    signature: string,
    options?: { force?: boolean; minIntervalMs?: number; now?: number }
  ): boolean {
    const now = options?.now ?? Date.now();
    const minInterval = options?.minIntervalMs ?? this.defaultMinIntervalMs;
    const prev = this.records.get(key);

    if (!prev) {
      return true;
    }

    if (options?.force) {
      // Even when forced, skip identical back-to-back writes within 1.5s
      if (prev.lastSignature === signature && now - prev.lastWrittenAt < 1500) {
        return false;
      }
      return true;
    }

    const elapsed = now - prev.lastWrittenAt;
    if (elapsed < minInterval) {
      return false;
    }

    // If interval elapsed, only write if signature meaningfully changed OR heartbeat interval (3x) passed
    if (prev.lastSignature === signature && elapsed < minInterval * 3) {
      return false;
    }

    return true;
  }

  markWritten(key: string, signature: string, now: number = Date.now()): void {
    this.records.set(key, {
      lastWrittenAt: now,
      lastSignature: signature,
    });
  }

  clear(key?: string): void {
    if (key) {
      this.records.delete(key);
    } else {
      this.records.clear();
    }
  }
}
