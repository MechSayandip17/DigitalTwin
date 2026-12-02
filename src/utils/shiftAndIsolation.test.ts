import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatHourOfDay,
  formatHourOfDay24,
  getShiftTimingDetails,
  isShiftCurrentlyEnded,
} from './shiftTime';
import {
  canPersistToProductionStore,
  resolveEnvironmentStorageKey,
  isValidProductionSnapshot,
  pickNewestProductionState,
} from './environmentIsolation';
import {
  generateShiftSummaryReport,
  buildUnifiedShiftReportPayload,
} from './shiftSummaryReport';
import { buildAuditPdfRows } from './auditPdfExport';
import { createInitialPlantState, tickSimulation, advanceToNextDay } from '../simulation/plantEngine';
import { calculatePlantEnergyAnalytics } from '../simulation/energyEngine';
import {
  computeAdvanceDayArrears,
  pickAuthoritativeControlBase,
} from './arrearsRollover';

test('shiftTime formats 12-hour and 24-hour times dynamically without hardcoded 4:00 PM', () => {
  assert.equal(formatHourOfDay(8), '08:00 AM');
  assert.equal(formatHourOfDay(14), '02:00 PM');
  assert.equal(formatHourOfDay(18), '06:00 PM');
  assert.equal(formatHourOfDay(13.5), '01:30 PM');
  assert.equal(formatHourOfDay(26), '02:00 AM'); // Overnight wrap

  assert.equal(formatHourOfDay24(8), '08:00');
  assert.equal(formatHourOfDay24(18), '18:00');
  assert.equal(formatHourOfDay24(26), '02:00');
});

test('getShiftTimingDetails derives end times and labels from shiftStartHour + shiftDurationHours', () => {
  const stdShift = getShiftTimingDetails(8, 8);
  assert.equal(stdShift.shiftEndHour, 16);
  assert.equal(stdShift.shiftEndTimeStr, '04:00 PM');
  assert.equal(stdShift.shiftWindowLabel, '08:00 AM – 04:00 PM (8.0 Hours)');

  const extendedShift = getShiftTimingDetails(8, 10);
  assert.equal(extendedShift.shiftEndHour, 18);
  assert.equal(extendedShift.shiftStartTimeStr, '08:00 AM');
  assert.equal(extendedShift.shiftEndTimeStr, '06:00 PM');
  assert.equal(extendedShift.shiftWindowLabel, '08:00 AM – 06:00 PM (10.0 Hours)');
  assert.equal(extendedShift.shiftNameLabel, 'Shift 1: Day (08:00 AM – 06:00 PM)');

  const shiftedStart = getShiftTimingDetails(9, 6.5);
  assert.equal(shiftedStart.shiftStartTimeStr, '09:00 AM');
  assert.equal(shiftedStart.shiftEndTimeStr, '03:30 PM');
  assert.equal(shiftedStart.shiftWindowLabel, '09:00 AM – 03:30 PM (6.5 Hours)');
});

test('isShiftCurrentlyEnded evaluates dynamic shift end and explicit shift closure', () => {
  // 16:30 is active during a 10-hour shift starting at 8:00 AM (ends 18:00)
  assert.equal(isShiftCurrentlyEnded(16.5 * 3600, 8, 10, true), false);
  // 18:00 marks shift end for 10-hour shift starting at 8:00 AM
  assert.equal(isShiftCurrentlyEnded(18 * 3600, 8, 10, true), true);
  // Explicit shift close always marks ended
  assert.equal(isShiftCurrentlyEnded(10 * 3600, 8, 10, false), true);
});

test('environmentIsolation prevents SIMULATION and HISTORICAL from writing to PRODUCTION store', () => {
  assert.equal(canPersistToProductionStore('PRODUCTION', 'PRODUCTION'), true);
  assert.equal(canPersistToProductionStore('PRODUCTION', undefined), true);
  assert.equal(canPersistToProductionStore('SIMULATION', 'PRODUCTION'), false);
  assert.equal(canPersistToProductionStore('HISTORICAL', 'PRODUCTION'), false);
  assert.equal(canPersistToProductionStore('PRODUCTION', 'SIMULATION'), false);
  assert.equal(canPersistToProductionStore('SIMULATION', 'SIMULATION'), false);

  assert.equal(resolveEnvironmentStorageKey('PRODUCTION', 'iiests-mech'), 'aerotwin_tenant_state_iiests-mech');
  assert.equal(resolveEnvironmentStorageKey('SIMULATION', 'iiests-mech'), 'aerotwin_sandbox_simulation');
  assert.equal(resolveEnvironmentStorageKey('HISTORICAL', 'iiests-mech'), 'aerotwin_sandbox_historical');
});

test('pickNewestProductionState ignores SIMULATION/HISTORICAL snapshots and preserves fresher PRODUCTION timer', () => {
  const validProdOlder = {
    stations: { cnc_lathe: {} },
    config: { shiftDurationHours: 8 },
    targetEnvironment: 'PRODUCTION',
    timeSeconds: 1200,
    _serverSavedTimestamp: 1000,
  };
  const validProdNewer = {
    stations: { cnc_lathe: {} },
    config: { shiftDurationHours: 10 },
    targetEnvironment: 'PRODUCTION',
    timeSeconds: 3600,
    _savedWallTime: 2000,
  };
  const simPolluted = {
    stations: { cnc_lathe: {} },
    config: { shiftDurationHours: 8 },
    targetEnvironment: 'SIMULATION',
    timeSeconds: 0,
    _serverSavedTimestamp: 999999,
  };

  assert.equal(isValidProductionSnapshot(validProdOlder), true);
  assert.equal(isValidProductionSnapshot(simPolluted), false);

  // Even though simPolluted has a newer timestamp, pickNewestProductionState discards it
  const selected1 = pickNewestProductionState(validProdOlder, simPolluted);
  assert.equal(selected1?.timeSeconds, 1200);

  // Between valid local and remote PRODUCTION states, picks the freshest timestamp
  const selected2 = pickNewestProductionState(validProdNewer, validProdOlder);
  assert.equal(selected2?.timeSeconds, 3600);
});

test('generateShiftSummaryReport and buildUnifiedShiftReportPayload reflect custom real-time shift end', () => {
  const state = createInitialPlantState();
  state.config.shiftStartHour = 8;
  state.config.shiftDurationHours = 10;
  state.config.simulatedSecondsOfDay = 16 * 3600 + 30 * 60; // 4:30 PM -> still active for 10h shift
  state.config.isShiftOpen = true;
  state.completedCount = 42;
  (state as any).targetEnvironment = 'PRODUCTION';

  const energy = calculatePlantEnergyAnalytics(state.stations, {
    isShiftOpen: state.config.isShiftOpen,
    simulatedSecondsOfDay: state.config.simulatedSecondsOfDay,
  });
  const report = generateShiftSummaryReport(state, energy);

  assert.equal(report.shiftEndTimeStr, '06:00 PM');
  assert.equal(report.shiftWindow, '08:00 AM – 06:00 PM (10.0 Hours)');
  assert.equal(report.shiftStatus, 'SHIFT_IN_PROGRESS');
  assert.equal(report.finishedGoodsToday, 42);

  const unified = buildUnifiedShiftReportPayload(report, state);
  assert.equal(unified.shiftEndTimeStr, '06:00 PM');
  assert.equal(unified.finishedGoodsCount, 42);
  assert.equal(unified.operatingHours, 10);
  assert.equal(unified.sourceEnvironment, 'PRODUCTION');
});

test('buildAuditPdfRows formats audit records cleanly for PDF table generation', () => {
  const rows = buildAuditPdfRows([
    {
      id: 'log-123',
      timestamp: 1700000000000,
      timestampIso: '2023-11-14T10:00:00.000Z',
      timestampStr: '11/14/2023, 10:00:00 AM',
      action: 'ADVANCE_DAY',
      adminName: 'Sayandip Mallick',
      adminEmail: 'sayandipmallickclassf@gmail.com',
      adminBadge: 'CHIEF-ENG-01',
      targetName: 'Shift Day 4',
      details: 'Closed Day 3 shift and advanced to Day 4',
    },
  ]);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, 'ADVANCE DAY');
  assert.equal(rows[0].adminActor, 'sayandipmallickclassf@gmail.com (CHIEF-ENG-01)');
  assert.equal(rows[0].target, 'Shift Day 4');
});

test('Reset with partial server config followed by Start keeps shift open and arrears at 0', () => {
  // Simulate a partial server RESET payload missing shiftDurationHours and workerFatiguePercentage
  const partialResetConfig = {
    simulatedDate: '2026-11-13',
    simulatedDayCount: 1,
    simulatedSecondsOfDay: 8 * 3600,
    arrearsUnits: 200,
    shiftClosedForDayCount: 1,
    dailyTargetUnits: 120,
    shiftStartHour: 8,
    dailyRmPerTruck: 120,
    trucks: {
      rm1: { enabled: true, unitsDelivered: 120, unitsLeftToUnload: 120, hasArrived: false, isUnloading: false },
      rm2: { enabled: true, unitsDelivered: 120, unitsLeftToUnload: 120, hasArrived: false, isUnloading: false },
      rm3: { enabled: true, unitsDelivered: 120, unitsLeftToUnload: 120, hasArrived: false, isUnloading: false },
    },
  } as any;

  const resetState = createInitialPlantState(partialResetConfig, false);
  assert.equal(resetState.config.shiftDurationHours, 8);
  assert.equal(resetState.config.arrearsUnits, 0);
  assert.equal(resetState.config.isShiftOpen, true);
  assert.equal(resetState.config.workerFatiguePercentage, 5);
  assert.equal(resetState.config.shiftClosedForDayCount, undefined);

  // Now start simulation and advance first ticks
  let running = { ...resetState, isRunning: true };
  running = tickSimulation(running, 0.1);
  running = tickSimulation(running, 1.0);

  assert.equal(running.config.isShiftOpen, true);
  assert.equal(running.config.arrearsUnits, 0);
  assert.equal(running.config.shiftClosedForDayCount, undefined);
});

test('computeAdvanceDayArrears prevents double-counting when shift already closed on same day', () => {
  const alreadyClosed = computeAdvanceDayArrears({
    dailyTargetUnits: 120,
    completedCount: 30,
    arrearsUnits: 90,
    simulatedDayCount: 2,
    shiftClosedForDayCount: 2,
    trucks: {
      rm1: { enabled: true, unitsDelivered: 120 },
      rm2: { enabled: true, unitsDelivered: 120 },
      rm3: { enabled: true, unitsDelivered: 120 },
    },
  });

  assert.equal(alreadyClosed.alreadySettledAtShiftClose, true);
  assert.equal(alreadyClosed.newArrears, 90);

  // Mid-shift advance (shift NOT closed yet) calculates deficit accurately once
  const midShiftDeficit = computeAdvanceDayArrears({
    dailyTargetUnits: 120,
    completedCount: 45,
    arrearsUnits: 20,
    simulatedDayCount: 2,
    shiftClosedForDayCount: 1,
    trucks: {
      rm1: { enabled: true, unitsDelivered: 120 },
      rm2: { enabled: true, unitsDelivered: 120 },
      rm3: { enabled: true, unitsDelivered: 120 },
    },
  });

  assert.equal(midShiftDeficit.alreadySettledAtShiftClose, false);
  assert.equal(midShiftDeficit.unfinishedToday, 75);
  assert.equal(midShiftDeficit.newArrears, 95);

  // Surplus completion above dailyTargetUnits pays down prior arrears
  const surplusPaydown = computeAdvanceDayArrears({
    dailyTargetUnits: 120,
    completedCount: 150,
    arrearsUnits: 50,
    simulatedDayCount: 3,
    trucks: {
      rm1: { enabled: true, unitsDelivered: 120 },
      rm2: { enabled: true, unitsDelivered: 120 },
      rm3: { enabled: true, unitsDelivered: 120 },
    },
  });

  assert.equal(surplusPaydown.surplusFinished, 30);
  assert.equal(surplusPaydown.newArrears, 20);

  // Disabled trucks -> 0 inflow target -> completed units pay down backlog without adding target deficit
  const disabledTrucks = computeAdvanceDayArrears({
    dailyTargetUnits: 120,
    completedCount: 25,
    arrearsUnits: 80,
    simulatedDayCount: 4,
    trucks: {
      rm1: { enabled: false, unitsDelivered: 120 },
      rm2: { enabled: false, unitsDelivered: 120 },
      rm3: { enabled: false, unitsDelivered: 120 },
    },
  });

  assert.equal(disabledTrucks.isTruckInflowTurnedOff, true);
  assert.equal(disabledTrucks.todayTarget, 0);
  assert.equal(disabledTrucks.newArrears, 55);
});

test('advanceToNextDay carries exact arrears without double-counting after shift close', () => {
  const initial = createInitialPlantState();
  initial.config.dailyTargetUnits = 120;
  initial.config.arrearsUnits = 90;
  initial.config.simulatedDayCount = 1;
  initial.config.shiftClosedForDayCount = 1; // already closed Day 1 shift
  initial.completedCount = 30;

  const nextDay = advanceToNextDay(initial);
  assert.equal(nextDay.config.simulatedDayCount, 2);
  assert.equal(nextDay.config.arrearsUnits, 90);
  assert.equal(nextDay.completedCount, 0);
  assert.equal(nextDay.config.isShiftOpen, true);
});

test('pickAuthoritativeControlBase keeps fresher live client clock on PAUSE instead of stale 08:00 AM disk state', () => {
  const staleDiskState = {
    timeSeconds: 0,
    _serverSavedTimestamp: 1000,
    config: {
      simulatedDayCount: 1,
      simulatedSecondsOfDay: 8 * 3600,
      shiftDurationHours: 8,
    },
    stations: { cnc_lathe: { processedCount: 0 } },
  };

  const liveClientState = {
    timeSeconds: 1850,
    completedCount: 14,
    _savedWallTime: 5000,
    config: {
      simulatedDayCount: 1,
      simulatedSecondsOfDay: 8 * 3600 + 1850,
      shiftDurationHours: 10,
    },
    stations: { cnc_lathe: { processedCount: 14 } },
  };

  const picked = pickAuthoritativeControlBase(staleDiskState, liveClientState);
  assert.equal(picked.timeSeconds, 1850);
  assert.equal(picked.config.simulatedSecondsOfDay, 8 * 3600 + 1850);
  assert.equal(picked.config.shiftDurationHours, 10);
});
