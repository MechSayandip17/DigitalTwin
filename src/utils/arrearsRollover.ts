export interface TruckArrearsInput {
  enabled?: boolean;
  unitsDelivered?: number;
}

export interface AdvanceDayArrearsInput {
  dailyTargetUnits?: number;
  completedCount?: number;
  arrearsUnits?: number;
  simulatedDayCount?: number;
  shiftClosedForDayCount?: number;
  trucks?: {
    rm1?: TruckArrearsInput;
    rm2?: TruckArrearsInput;
    rm3?: TruckArrearsInput;
  };
}

export interface AdvanceDayArrearsResult {
  newArrears: number;
  todayTarget: number;
  unfinishedToday: number;
  surplusFinished: number;
  isTruckInflowTurnedOff: boolean;
  alreadySettledAtShiftClose: boolean;
}

/**
 * Pure deterministic arrears carryover calculation for Advance to Next Day.
 * Guarantees:
 * 1) Never double-counts deficit or double-clears surplus when shiftClosedForDayCount === simulatedDayCount
 *    (i.e. shift already closed earlier on the same day).
 * 2) Respects disabled trucks (totalTruckInflow === 0), treating target as 0 and subtracting completed units from backlog.
 * 3) Respects surplus completion above dailyTargetUnits to pay down existing arrears.
 */
export function computeAdvanceDayArrears(
  input: AdvanceDayArrearsInput
): AdvanceDayArrearsResult {
  const completedCount = Math.max(0, Number(input.completedCount ?? 0));
  const currentArrears = Math.max(0, Number(input.arrearsUnits ?? 0));
  const configuredTarget = Number.isFinite(input.dailyTargetUnits)
    ? Number(input.dailyTargetUnits)
    : 120;

  const rm1Units =
    input.trucks?.rm1?.enabled === false ? 0 : (input.trucks?.rm1?.unitsDelivered ?? 120);
  const rm2Units =
    input.trucks?.rm2?.enabled === false ? 0 : (input.trucks?.rm2?.unitsDelivered ?? 120);
  const rm3Units =
    input.trucks?.rm3?.enabled === false ? 0 : (input.trucks?.rm3?.unitsDelivered ?? 120);

  const totalTruckInflow = rm1Units + rm2Units + rm3Units;
  const isTruckInflowTurnedOff = totalTruckInflow === 0;
  const todayTarget = isTruckInflowTurnedOff ? 0 : configuredTarget;

  const unfinishedToday = Math.max(0, todayTarget - completedCount);
  const surplusFinished = Math.max(0, completedCount - todayTarget);

  const currentDay = input.simulatedDayCount ?? 1;
  const alreadySettledAtShiftClose = input.shiftClosedForDayCount === currentDay;

  if (alreadySettledAtShiftClose) {
    return {
      newArrears: currentArrears,
      todayTarget,
      unfinishedToday,
      surplusFinished,
      isTruckInflowTurnedOff,
      alreadySettledAtShiftClose: true,
    };
  }

  let newArrears = currentArrears;
  if (isTruckInflowTurnedOff) {
    newArrears = Math.max(0, currentArrears - completedCount);
  } else {
    newArrears = Math.max(0, currentArrears + unfinishedToday - surplusFinished);
  }

  return {
    newArrears,
    todayTarget,
    unfinishedToday,
    surplusFinished,
    isTruckInflowTurnedOff,
    alreadySettledAtShiftClose: false,
  };
}

/**
 * Selects the fresher, authoritative state between persisted disk state and live client state
 * during START / PAUSE / ADVANCE_DAY control actions so pausing never rewinds to stale disk state.
 */
export function pickAuthoritativeControlBase(diskState: any, clientState: any): any | null {
  const hasValidClient =
    clientState &&
    typeof clientState === 'object' &&
    clientState.config &&
    clientState.stations &&
    Object.keys(clientState.stations).length > 0;

  const hasValidDisk =
    diskState &&
    typeof diskState === 'object' &&
    diskState.config &&
    diskState.stations &&
    Object.keys(diskState.stations).length > 0;

  if (!hasValidClient) {
    return diskState || null;
  }
  if (!hasValidDisk) {
    return clientState;
  }

  const clientDay = Number(clientState.config?.simulatedDayCount ?? clientState.dayCount ?? 1);
  const diskDay = Number(diskState.config?.simulatedDayCount ?? diskState.dayCount ?? 1);

  if (clientDay > diskDay) return clientState;
  if (diskDay > clientDay) {
    // Only prefer disk on higher day if disk was saved more recently than client's last sync/reset
    const clientWall = Number(clientState._savedWallTime || clientState._serverSavedTimestamp || 0);
    const diskWall = Number(diskState._serverSavedTimestamp || diskState.lastSavedTimestamp || 0);
    return clientWall > diskWall ? clientState : diskState;
  }

  // Same day: compare simulated time progress and wall timestamp
  const clientSec = Number(clientState.timeSeconds ?? 0);
  const diskSec = Number(diskState.timeSeconds ?? 0);
  const clientClock = Number(clientState.config?.simulatedSecondsOfDay ?? 0);
  const diskClock = Number(diskState.config?.simulatedSecondsOfDay ?? 0);

  if (clientSec > diskSec || clientClock > diskClock) {
    return clientState;
  }

  const clientWall = Number(clientState._savedWallTime || clientState._serverSavedTimestamp || 0);
  const diskWall = Number(diskState._serverSavedTimestamp || diskState.lastSavedTimestamp || 0);
  return clientWall >= diskWall ? clientState : diskState;
}
