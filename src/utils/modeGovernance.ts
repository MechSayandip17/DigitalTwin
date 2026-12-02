import type { PlantOperationalConfig } from '../types/factory';
import type { TwinEnvironment } from '../types/auth';

export interface ModePermissions {
  canStep: boolean;
  canChangeSpeed: boolean;
  canDirectChangeConveyor: boolean;
  canDirectApplyLayout: boolean;
  canDirectChangeConfig: boolean;
  canSelectDate: boolean;
  canPauseOrReset: boolean;
}

export interface ProductionClockAnchor {
  wallTimeMs: number;
  simulatedSecondsOfDay: number;
  timeSeconds: number;
  isRunning: boolean;
  simulationSpeed: number;
  simulatedDate: string;
  simulatedDayCount: number;
  stateVersion: number;
}

/**
 * Formats a Date object as YYYY-MM-DD in local calendar time.
 */
export function getTodayCalendarDateString(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the previous calendar day (YYYY-MM-DD) relative to todayStr.
 */
export function getYesterdayDateString(todayStr: string = getTodayCalendarDateString()): string {
  const parts = todayStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return getTodayCalendarDateString(d);
  }
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  dt.setDate(dt.getDate() - 1);
  return getTodayCalendarDateString(dt);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates and enforces calendar date selection rules per operational mode:
 * - PRODUCTION: No date selection allowed; strictly locked to today's calendar date.
 * - HISTORICAL: Strictly previous dates only (< todayStr).
 * - SIMULATION: Any valid calendar date (past, present, or future).
 */
export function validateModeDate(
  mode: TwinEnvironment,
  requestedDate: string,
  todayStr: string = getTodayCalendarDateString()
): { valid: boolean; effectiveDate: string; reason?: string } {
  if (mode === 'PRODUCTION') {
    if (requestedDate !== todayStr) {
      return {
        valid: false,
        effectiveDate: todayStr,
        reason: `Live Production mode is strictly locked to today's calendar date (${todayStr}).`,
      };
    }
    return { valid: true, effectiveDate: todayStr };
  }

  if (!ISO_DATE_RE.test(requestedDate)) {
    return {
      valid: false,
      effectiveDate: mode === 'HISTORICAL' ? getYesterdayDateString(todayStr) : todayStr,
      reason: 'Invalid calendar date format. Expected YYYY-MM-DD.',
    };
  }

  if (mode === 'HISTORICAL') {
    if (requestedDate >= todayStr) {
      return {
        valid: false,
        effectiveDate: getYesterdayDateString(todayStr),
        reason: `Historical Replay only permits dates strictly prior to today (${todayStr}).`,
      };
    }
    return { valid: true, effectiveDate: requestedDate };
  }

  // SIMULATION mode allows any valid date
  return { valid: true, effectiveDate: requestedDate };
}

/**
 * Computes exact UI & control permissions for the current operational mode and user role.
 * - In PRODUCTION mode, non-admin operators cannot step forward, cannot change speed,
 *   and must submit admin proposals for Conveyor Mode, Shift & Logistics, and Custom Layout changes.
 * - In SIMULATION & HISTORICAL modes, all operators have full interactive control.
 */
export function getModePermissions(
  mode: TwinEnvironment,
  isAdmin: boolean
): ModePermissions {
  if (mode === 'PRODUCTION') {
    return {
      canStep: isAdmin,
      canChangeSpeed: isAdmin,
      canDirectChangeConveyor: isAdmin,
      canDirectApplyLayout: isAdmin,
      canDirectChangeConfig: isAdmin,
      canSelectDate: false,
      canPauseOrReset: isAdmin,
    };
  }

  // SIMULATION and HISTORICAL allow full experimentation
  return {
    canStep: true,
    canChangeSpeed: true,
    canDirectChangeConveyor: true,
    canDirectApplyLayout: true,
    canDirectChangeConfig: true,
    canSelectDate: true,
    canPauseOrReset: true,
  };
}

/**
 * Strips transient live-clock and runtime counter fields from a config proposal so that
 * approving a Shift & Logistics / Conveyor proposal later never rewinds the live clock,
 * overwrites live completion counts, or resets active truck arrival flags unintentionally.
 */
export function sanitizeConfigProposal(
  proposal: Partial<PlantOperationalConfig> | undefined | null,
  mode: TwinEnvironment = 'PRODUCTION'
): Partial<PlantOperationalConfig> {
  if (!proposal || typeof proposal !== 'object') return {};

  const sanitized: Partial<PlantOperationalConfig> = { ...proposal };

  // Never let a queued proposal overwrite live runtime clock or production totals
  delete sanitized.simulatedSecondsOfDay;
  delete sanitized.simulatedDayCount;
  delete sanitized.completedToday;
  delete sanitized.completedCumulative;
  delete sanitized.arrearsUnits;
  delete sanitized.isShiftOpen;
  delete sanitized.shiftClosedForDayCount;

  // In Live Production mode, never allow a proposal to change the locked calendar date
  if (mode === 'PRODUCTION') {
    delete sanitized.simulatedDate;
  }

  return sanitized;
}

/**
 * Computes the authoritative synchronized Live Production clock at a given server wall time.
 * Every device receiving the same anchor and calibrated serverNowMs calculates the exact
 * same simulatedSecondsOfDay and timeSeconds with zero cross-device drift.
 */
export function computeAuthoritativeClock(
  anchor: ProductionClockAnchor,
  serverNowMs: number
): {
  simulatedSecondsOfDay: number;
  timeSeconds: number;
  isRunning: boolean;
  simulationSpeed: number;
  simulatedDayCount: number;
  simulatedDate: string;
} {
  const speed = Number.isFinite(anchor.simulationSpeed) && anchor.simulationSpeed > 0
    ? anchor.simulationSpeed
    : 1;
  if (!anchor.isRunning) {
    return {
      simulatedSecondsOfDay: anchor.simulatedSecondsOfDay,
      timeSeconds: anchor.timeSeconds,
      isRunning: false,
      simulationSpeed: speed,
      simulatedDayCount: anchor.simulatedDayCount || 1,
      simulatedDate: anchor.simulatedDate,
    };
  }
  const elapsedWallSeconds = Math.max(0, (serverNowMs - anchor.wallTimeMs) / 1000);
  const elapsedSimSeconds = elapsedWallSeconds * speed;
  return {
    simulatedSecondsOfDay: anchor.simulatedSecondsOfDay + elapsedSimSeconds,
    timeSeconds: anchor.timeSeconds + elapsedSimSeconds,
    isRunning: true,
    simulationSpeed: speed,
    simulatedDayCount: anchor.simulatedDayCount || 1,
    simulatedDate: anchor.simulatedDate,
  };
}
