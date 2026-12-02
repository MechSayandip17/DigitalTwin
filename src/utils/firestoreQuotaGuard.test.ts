import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isQuotaExhaustedError,
  isDailyWriteQuotaError,
  isDailyReadQuotaError,
  computeNextDailyQuotaResetMs,
  computeQuotaCooldownMs,
  QuotaCircuitBreaker,
  WriteDeduplicator,
} from './firestoreQuotaGuard';

test('isQuotaExhaustedError detects Firestore RESOURCE_EXHAUSTED error shapes accurately', () => {
  assert.equal(isQuotaExhaustedError({ code: 'resource-exhausted', message: 'Quota limit exceeded' }), true);
  assert.equal(
    isQuotaExhaustedError(
      new Error(
        "8 RESOURCE_EXHAUSTED: Quota limit exceeded. Cause - Quota exceeded for quota metric 'Free daily write units per project (free tier database)'"
      )
    ),
    true
  );
  assert.equal(isQuotaExhaustedError('Free daily read units per project exceeded'), true);
  assert.equal(isQuotaExhaustedError({ code: 'permission-denied', message: 'Missing permissions' }), false);
  assert.equal(isQuotaExhaustedError(new Error('Client is offline')), false);
  assert.equal(isQuotaExhaustedError(null), false);
});

test('isDailyWriteQuotaError and isDailyReadQuotaError distinguish write vs read daily quotas', () => {
  const writeStreamErr =
    "GrpcConnection RPC 'Write' stream 0x57b7b241 error. Code: 8 Message: 8 RESOURCE_EXHAUSTED: Quota limit exceeded. Cause - Quota exceeded for quota metric 'Free daily write units per project (free tier database)'";
  const readQuotaErr =
    "Quota exceeded for quota metric 'Free daily read units per project (free tier database)'";

  assert.equal(isDailyWriteQuotaError(writeStreamErr), true);
  assert.equal(isDailyReadQuotaError(writeStreamErr), false);
  assert.equal(isDailyReadQuotaError(readQuotaErr), true);
  assert.equal(isDailyWriteQuotaError(readQuotaErr), false);
});

test('computeNextDailyQuotaResetMs and computeQuotaCooldownMs pause daily free-tier errors until next 08:05 UTC reset', () => {
  // 2026-12-01T20:55:00Z -> next reset is 2026-12-02T08:05:00Z
  const eveningUtc = Date.UTC(2026, 11, 1, 20, 55, 0, 0);
  const expectedNextDayReset = Date.UTC(2026, 11, 2, 8, 5, 0, 0);
  assert.equal(computeNextDailyQuotaResetMs(eveningUtc), expectedNextDayReset);

  // 2026-12-02T03:00:00Z -> next reset is same UTC day at 08:05:00Z
  const earlyUtc = Date.UTC(2026, 11, 2, 3, 0, 0, 0);
  assert.equal(computeNextDailyQuotaResetMs(earlyUtc), expectedNextDayReset);

  const dailyWriteErr = "Free daily write units per project (free tier database) per day";
  const cooldown = computeQuotaCooldownMs(dailyWriteErr, eveningUtc, 15 * 60 * 1000);
  assert.equal(cooldown, expectedNextDayReset - eveningUtc);

  // Generic transient error uses fallback cooldown
  assert.equal(computeQuotaCooldownMs('RESOURCE_EXHAUSTED transient spike', eveningUtc, 15 * 60 * 1000), 15 * 60 * 1000);
});

test('QuotaCircuitBreaker trips once, blocks writes during cooldown, and recovers after cooldown', () => {
  const breaker = new QuotaCircuitBreaker(60_000);
  const t0 = 1_000_000;

  assert.equal(breaker.canAttempt(t0), true);
  assert.equal(breaker.trip('8 RESOURCE_EXHAUSTED', t0), true);
  assert.equal(breaker.trip('8 RESOURCE_EXHAUSTED again', t0 + 1000), false);

  assert.equal(breaker.canAttempt(t0 + 30_000), false);
  const status = breaker.getStatus(t0 + 30_000);
  assert.equal(status.quotaExceeded, true);
  assert.equal(status.remainingCooldownMs, 31_000);
  assert.equal(status.tripCount, 2);

  // After cooldown expires, circuit closes again
  assert.equal(breaker.canAttempt(t0 + 61_000), true);
  assert.equal(breaker.getStatus(t0 + 61_000).quotaExceeded, false);
});

test('WriteDeduplicator throttles frequent ticks while allowing lifecycle force syncs', () => {
  const dedup = new WriteDeduplicator(30_000);
  const t0 = 5_000_000;

  assert.equal(dedup.shouldWrite('sim:iiests-mech', 'day1:run:10', { now: t0 }), true);
  dedup.markWritten('sim:iiests-mech', 'day1:run:10', t0);

  // Within 30s, even changed counters do not trigger redundant cloud writes unless forced
  assert.equal(dedup.shouldWrite('sim:iiests-mech', 'day1:run:11', { now: t0 + 2500 }), false);
  assert.equal(dedup.shouldWrite('sim:iiests-mech', 'day1:run:12', { now: t0 + 25_000 }), false);

  // After 30s with changed signature -> allowed
  assert.equal(dedup.shouldWrite('sim:iiests-mech', 'day1:run:15', { now: t0 + 30_000 }), true);

  // Forced lifecycle milestone (e.g., PAUSE / RESET / ADVANCE_DAY) -> allowed immediately if signature changed
  assert.equal(
    dedup.shouldWrite('sim:iiests-mech', 'day1:paused:12', { force: true, now: t0 + 3000 }),
    true
  );

  // Identical forced write within 1.5s is still deduplicated
  dedup.markWritten('sim:iiests-mech', 'day1:paused:12', t0 + 3000);
  assert.equal(
    dedup.shouldWrite('sim:iiests-mech', 'day1:paused:12', { force: true, now: t0 + 3500 }),
    false
  );
});
