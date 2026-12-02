import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPasswordSecure,
  hashLegacySha256,
  verifyPasswordSecure,
  needsPasswordRehash,
  signSessionJwt,
  verifySessionJwt,
  isDesignatedAdminIdentity,
  isSayandipIdentity,
} from '../server/authSecurity';
import {
  getTodayCalendarDateString,
  getYesterdayDateString,
  validateModeDate,
  getModePermissions,
  sanitizeConfigProposal,
  computeAuthoritativeClock,
} from './modeGovernance';
import {
  createInitialPlantState,
  applyCustomLayoutToPlantTwin,
  tickSimulation,
  DEFAULT_PLANT_CONNECTIONS,
} from '../simulation/plantEngine';
import type { CustomBlock, CustomConnection } from '../types/customLayout';

// 1. Auth Security: Salted scrypt, legacy SHA-256 compat, JWT sign/verify, 4 student admin emails, Sayandip-only identity
test('authSecurity: scrypt hash verifies and rejects wrong passwords', () => {
  const hash = hashPasswordSecure('MySecurePass!2026');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(verifyPasswordSecure('MySecurePass!2026', hash), true);
  assert.equal(verifyPasswordSecure('wrong-pass', hash), false);
  assert.equal(needsPasswordRehash(hash), false);
});

test('authSecurity: legacy sha256 hash remains verifiable and flags for auto-upgrade', () => {
  const legacyHash = hashLegacySha256('admin123');
  assert.equal(verifyPasswordSecure('admin123', legacyHash), true);
  assert.equal(verifyPasswordSecure('other', legacyHash), false);
  assert.equal(needsPasswordRehash(legacyHash), true);
});

test('authSecurity: HS256 JWT signs, verifies, and rejects tampered tokens', () => {
  const token = signSessionJwt({
    sub: 'admin-sayandip',
    email: '2023meb017.sayandip@students.iiests.ac.in',
    badgeId: 'CHIEF-ENG-01',
    name: 'Sayandip Mallick',
    role: 'SYSTEM_ADMIN',
    orgId: 'ORG-IIEST-01',
    orgName: 'IIEST Shibpur',
    isChiefAdmin: true,
  });

  const payload = verifySessionJwt(token);
  assert.ok(payload);
  assert.equal(payload.email, '2023meb017.sayandip@students.iiests.ac.in');
  assert.equal(payload.role, 'SYSTEM_ADMIN');

  // Tamper payload
  const parts = token.split('.');
  const tampered = `${parts[0]}.${parts[1]}x.${parts[2]}`;
  assert.equal(verifySessionJwt(tampered), null);
});

test('authSecurity: all 4 student admin emails are recognized as admins', () => {
  const studentAdminEmails = [
    '2023meb003.nilesh@students.iiests.ac.in',
    '2023meb015.soumyajit@students.iiests.ac.in',
    '2023meb017.sayandip@students.iiests.ac.in',
    '2023meb019.chitrayan@students.iiests.ac.in',
  ];
  for (const email of studentAdminEmails) {
    assert.equal(isDesignatedAdminIdentity({ email }), true, `Expected ${email} to be admin`);
  }
  assert.equal(isDesignatedAdminIdentity({ email: 'operator@iiests.ac.in', role: 'PLANT_OPERATOR' }), false);
});

test('authSecurity: only Sayandip identity is authorized for audit deletion', () => {
  assert.equal(isSayandipIdentity({ email: '2023meb017.sayandip@students.iiests.ac.in' }), true);
  assert.equal(isSayandipIdentity({ email: 'sayandipmallickclassf@gmail.com' }), true);
  assert.equal(isSayandipIdentity({ badgeId: 'CHIEF-ENG-01' }), true);
  assert.equal(isSayandipIdentity({ badgeId: '2023MEB017' }), true);

  // Other designated admins must NOT pass Sayandip-only gate
  assert.equal(isSayandipIdentity({ email: '2023meb003.nilesh@students.iiests.ac.in', badgeId: '2023MEB003' }), false);
  assert.equal(isSayandipIdentity({ email: '2023meb015.soumyajit@students.iiests.ac.in', badgeId: '2023MEB015' }), false);
  assert.equal(isSayandipIdentity({ email: '2023meb019.chitrayan@students.iiests.ac.in', badgeId: '2023MEB019' }), false);
  assert.equal(isSayandipIdentity({ email: 'operator@iiests.ac.in', badgeId: 'ME-OPR-4412' }), false);
});

// 2. Date rules & Mode Governance
test('modeGovernance: date validation enforces PRODUCTION, HISTORICAL, and SIMULATION rules', () => {
  const today = '2026-12-02';
  const yesterday = getYesterdayDateString(today);
  assert.equal(yesterday, '2026-12-01');

  // PRODUCTION: locked strictly to today
  assert.equal(validateModeDate('PRODUCTION', today, today).valid, true);
  const prodPast = validateModeDate('PRODUCTION', '2026-12-01', today);
  assert.equal(prodPast.valid, false);
  assert.equal(prodPast.effectiveDate, today);

  // HISTORICAL: strictly prior to today (< today)
  assert.equal(validateModeDate('HISTORICAL', '2026-12-01', today).valid, true);
  assert.equal(validateModeDate('HISTORICAL', '2025-05-10', today).valid, true);
  const histToday = validateModeDate('HISTORICAL', today, today);
  assert.equal(histToday.valid, false);
  assert.equal(histToday.effectiveDate, yesterday);
  const histFuture = validateModeDate('HISTORICAL', '2026-12-10', today);
  assert.equal(histFuture.valid, false);
  assert.equal(histFuture.effectiveDate, yesterday);

  // SIMULATION: any valid calendar date (past, today, future)
  assert.equal(validateModeDate('SIMULATION', '2025-01-01', today).valid, true);
  assert.equal(validateModeDate('SIMULATION', today, today).valid, true);
  assert.equal(validateModeDate('SIMULATION', '2028-07-15', today).valid, true);
});

test('modeGovernance: Production operator restrictions apply ONLY in Production mode', () => {
  const prodOperator = getModePermissions('PRODUCTION', false);
  assert.equal(prodOperator.canStep, false);
  assert.equal(prodOperator.canChangeSpeed, false);
  assert.equal(prodOperator.canDirectChangeConveyor, false);
  assert.equal(prodOperator.canDirectApplyLayout, false);
  assert.equal(prodOperator.canSelectDate, false);

  const prodAdmin = getModePermissions('PRODUCTION', true);
  assert.equal(prodAdmin.canStep, true);
  assert.equal(prodAdmin.canChangeSpeed, true);
  assert.equal(prodAdmin.canDirectChangeConveyor, true);
  assert.equal(prodAdmin.canDirectApplyLayout, true);
  assert.equal(prodAdmin.canSelectDate, false); // Date is always locked in Production

  const simOperator = getModePermissions('SIMULATION', false);
  assert.equal(simOperator.canStep, true);
  assert.equal(simOperator.canChangeSpeed, true);
  assert.equal(simOperator.canDirectChangeConveyor, true);
  assert.equal(simOperator.canDirectApplyLayout, true);
  assert.equal(simOperator.canSelectDate, true);

  const histOperator = getModePermissions('HISTORICAL', false);
  assert.equal(histOperator.canStep, true);
  assert.equal(histOperator.canChangeSpeed, true);
  assert.equal(histOperator.canDirectChangeConveyor, true);
  assert.equal(histOperator.canDirectApplyLayout, true);
  assert.equal(histOperator.canSelectDate, true);
});

test('modeGovernance: sanitizeConfigProposal preserves Shift & Logistics edits while stripping transient clock fields', () => {
  const cleaned = sanitizeConfigProposal(
    {
      dailyTargetUnits: 165,
      shiftStartHour: 7,
      shiftDurationHours: 10,
      conveyorDispatchMode: 'DEMAND_PULL',
      simulatedSecondsOfDay: 30000,
      completedToday: 99,
      simulatedDate: '2025-01-01',
    },
    'PRODUCTION'
  );

  assert.equal(cleaned.dailyTargetUnits, 165);
  assert.equal(cleaned.shiftStartHour, 7);
  assert.equal(cleaned.shiftDurationHours, 10);
  assert.equal(cleaned.conveyorDispatchMode, 'DEMAND_PULL');
  assert.equal(cleaned.simulatedSecondsOfDay, undefined);
  assert.equal(cleaned.completedToday, undefined);
  assert.equal(cleaned.simulatedDate, undefined);
});

test('modeGovernance: computeAuthoritativeClock gives identical clock across two devices at same server wall time', () => {
  const anchor = {
    wallTimeMs: 1_700_000_000_000,
    simulatedSecondsOfDay: 28800,
    timeSeconds: 100,
    isRunning: true,
    simulationSpeed: 5,
    simulatedDate: getTodayCalendarDateString(),
    simulatedDayCount: 1,
    stateVersion: 4,
  };
  const deviceA = computeAuthoritativeClock(anchor, 1_700_000_010_000);
  const deviceB = computeAuthoritativeClock(anchor, 1_700_000_010_000);
  assert.deepEqual(deviceA, deviceB);
  assert.equal(deviceA.simulatedSecondsOfDay, 28850);
  assert.equal(deviceA.timeSeconds, 150);
  assert.equal(deviceA.simulationSpeed, 5);
  assert.equal(deviceA.isRunning, true);
});

// 3. Custom Layout Canvas -> Apply to Physical Plant Twin with 100% Entity Preservation
test('plantEngine: applyCustomLayoutToPlantTwin adds/removes blocks, wires connections, preserves entities, and ticks cleanly', () => {
  let state = createInitialPlantState();
  state.isRunning = true;

  // Tick a few seconds so entities exist in production WIP
  for (let i = 0; i < 20; i++) {
    state = tickSimulation(state, 1);
  }
  const initialEntityCount = state.entities.length;
  const initialCompleted = state.completedCount;
  assert.ok(initialEntityCount > 0, 'Expected active WIP entities before layout update');

  // Build modified blocks list: keep existing stations and add a new 6-Axis Robotic Arm Cell
  const existingBlocks: CustomBlock[] = Object.values(state.stations).map((st) => ({
    id: st.id,
    name: st.name,
    tag: st.simulinkTag,
    category: st.isQueue ? 'QUEUE' : 'PROCESSING',
    x: st.x,
    y: st.y,
    width: st.width,
    height: st.height,
    cycleTimeSeconds: st.nominalProcessingTime,
    queueCapacity: st.maxQueueCapacity ?? 60,
    failureRatePerHour: 0.01,
    powerKw: 12,
    costPerHour: 45,
    colorTheme: 'cyan',
    currentlyProcessing: st.currentlyProcessingCount,
    inQueue: st.currentQueueCount,
    processedCount: st.itemsProcessed,
    blockedCount: 0,
    utilization: st.utilization,
    status: 'IDLE',
    processingTimeRemaining: st.processingTimeRemaining,
    inputs: [{ id: 'in1', label: 'IN', type: 'INPUT' }],
    outputs: [{ id: 'out1', label: 'OUT', type: 'OUTPUT' }],
  }));

  const customRobotBlock: CustomBlock = {
    id: 'robot_cell_custom_1',
    name: '6-Axis Robotic Arm Cell',
    tag: 'ROBOT CELL 01',
    category: 'ROBOTICS',
    x: 920,
    y: 480,
    width: 120,
    height: 58,
    cycleTimeSeconds: 18,
    queueCapacity: 10,
    failureRatePerHour: 0.005,
    powerKw: 14,
    costPerHour: 60,
    colorTheme: 'indigo',
    currentlyProcessing: 0,
    inQueue: 0,
    processedCount: 0,
    blockedCount: 0,
    utilization: 0,
    status: 'IDLE',
    processingTimeRemaining: 0,
    inputs: [{ id: 'in1', label: 'IN', type: 'INPUT' }],
    outputs: [{ id: 'out1', label: 'OUT', type: 'OUTPUT' }],
  };

  const connections: CustomConnection[] = [
    ...DEFAULT_PLANT_CONNECTIONS.map((c, idx) => ({
      id: `conn_${idx}`,
      fromBlockId: c.from,
      fromPortId: 'out1',
      toBlockId: c.to,
      toPortId: 'in1',
      transferRateSeconds: 5,
      activeEntities: 0,
    })),
    {
      id: 'conn_custom_robot',
      fromBlockId: 'qc_rm1',
      fromPortId: 'out1',
      toBlockId: 'robot_cell_custom_1',
      toPortId: 'in1',
      transferRateSeconds: 4,
      activeEntities: 0,
    },
  ];

  const updated = applyCustomLayoutToPlantTwin(
    state,
    [...existingBlocks, customRobotBlock],
    connections
  );

  // New station exists, custom connections persisted, all entities preserved
  assert.ok(updated.stations['robot_cell_custom_1']);
  assert.equal(updated.stations['robot_cell_custom_1'].name, '6-Axis Robotic Arm Cell');
  assert.equal(updated.entities.length, initialEntityCount);
  assert.equal(updated.completedCount, initialCompleted);
  assert.ok(updated.customConnections && updated.customConnections.some((c) => c.to === 'robot_cell_custom_1'));

  // Simulation continues ticking smoothly without throwing
  const tickedAfter = tickSimulation(updated, 1);
  assert.ok(tickedAfter.timeSeconds > updated.timeSeconds);
});
