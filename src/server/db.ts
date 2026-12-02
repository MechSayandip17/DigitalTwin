import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import {
  UserAccount,
  OrganisationRecord,
  OperatorProfile,
  ADMIN_EMAIL,
  DEFAULT_ORG_ID,
  DEFAULT_ORG_NAME,
  UserApprovalStatus,
  PRECONFIGURED_OPERATORS,
  ParameterChangeRequest,
  AdminAuditLog,
  PasswordResetApplication,
  OperatorRole,
  TwinEnvironment,
} from '../types/auth';
import { Employee, EmployeeRole, DEFAULT_EMPLOYEES } from '../types/employee';
import {
  fetchCloudUsers,
  fetchCloudEmployees,
  syncUserToCloud,
  syncAllUsersToCloud,
  syncEmployeeToCloud,
  syncAllEmployeesToCloud,
  deleteEmployeeFromCloud,
  syncOrgToCloud,
  syncAllOrgsToCloud,
  syncAuditLogToCloud,
  syncChangeRequestToCloud,
  syncPasswordResetToCloud,
  syncSimulationStateToCloud,
  syncDailyShiftReportToCloud,
  sanitizeForFirestore,
  getServerFirestoreStatus,
  isServerWriteAllowed,
} from './firestoreSync.ts';
import {
  hashPasswordSecure,
  verifyPasswordSecure,
  needsPasswordRehash,
  signSessionJwt,
  isSayandipIdentity,
  isDesignatedAdminIdentity,
} from './authSecurity.ts';
import {
  getTodayCalendarDateString,
  validateModeDate,
  sanitizeConfigProposal,
  computeAuthoritativeClock,
  ProductionClockAnchor,
} from '../utils/modeGovernance.ts';
import {
  createInitialPlantState,
  updatePlantOperationalConfig,
  applyCustomLayoutToPlantTwin,
} from '../simulation/plantEngine.ts';
import { getShiftTimingDetails } from '../utils/shiftTime.ts';
import { computeAdvanceDayArrears, pickAuthoritativeControlBase } from '../utils/arrearsRollover.ts';

type ShiftReportListener = (orgId: string, report: any) => void;
const shiftReportListeners = new Set<ShiftReportListener>();

export function subscribeServerShiftReportUpdates(listener: ShiftReportListener): () => void {
  shiftReportListeners.add(listener);
  return () => {
    shiftReportListeners.delete(listener);
  };
}

function emitShiftReportUpdate(orgId: string, report: any) {
  shiftReportListeners.forEach((cb) => {
    try {
      cb(orgId, report);
    } catch {
      // ignore listener errors
    }
  });
}

export interface ProductionRealtimePayload {
  type: 'PRODUCTION_CLOCK_SYNC' | 'PRODUCTION_STATE_UPDATE';
  orgId: string;
  serverNowMs: number;
  stateVersion: number;
  clockAnchor: ProductionClockAnchor;
  config?: any;
  customConnections?: any[];
  stations?: Record<string, any>;
  layoutAppliedAt?: number;
  state?: any;
  reason?: string;
}

type ProductionStateListener = (payload: ProductionRealtimePayload) => void;
const productionStateListeners = new Set<ProductionStateListener>();

export function subscribeServerProductionStateUpdates(listener: ProductionStateListener): () => void {
  productionStateListeners.add(listener);
  return () => {
    productionStateListeners.delete(listener);
  };
}

function emitProductionStateUpdate(payload: ProductionRealtimePayload) {
  productionStateListeners.forEach((cb) => {
    try {
      cb(payload);
    } catch {
      // ignore listener errors
    }
  });
}

const SAFE_ORG_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_MODES = new Set<TwinEnvironment>(['PRODUCTION', 'SIMULATION', 'HISTORICAL']);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const ORGS_FILE = path.join(DATA_DIR, 'orgs.json');
const TENANTS_DIR = path.join(DATA_DIR, 'tenants');

function sanitizeOrgId(orgId: string): string {
  const clean = (orgId || DEFAULT_ORG_ID).trim();
  if (!SAFE_ORG_ID_RE.test(clean)) {
    throw new Error('Invalid organisation identifier.');
  }
  return clean;
}

function resolveSafeTenantDir(orgId: string): string {
  const safeOrg = sanitizeOrgId(orgId);
  const resolved = path.resolve(TENANTS_DIR, safeOrg);
  if (!resolved.startsWith(TENANTS_DIR + path.sep)) {
    throw new Error('Invalid tenant path.');
  }
  return resolved;
}

function resolveSafeTenantFile(orgId: string, fileName: string): string {
  const dir = resolveSafeTenantDir(orgId);
  const resolved = path.resolve(dir, fileName);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('Invalid tenant file path.');
  }
  return resolved;
}

function getModeStateFilename(mode: TwinEnvironment): string {
  if (mode === 'SIMULATION') return 'simulation_state.json';
  if (mode === 'HISTORICAL') return 'historical_state.json';
  return 'production_state.json';
}
const CHANGE_REQUESTS_FILE = path.join(DATA_DIR, 'change_requests.json');
const AUDIT_LOGS_FILE = path.join(DATA_DIR, 'audit_logs.json');
const PASSWORD_RESETS_FILE = path.join(DATA_DIR, 'password_resets.json');
const EMPLOYEES_FILE = path.join(DATA_DIR, 'employees.json');
const DELETED_EMP_BADGES_FILE = path.join(DATA_DIR, 'deleted_employee_badges.json');
const CREDENTIALS_FILE = path.join(DATA_DIR, 'credentials.json');

async function getDeletedEmployeeBadges(): Promise<string[]> {
  try {
    const raw = await fs.readFile(DELETED_EMP_BADGES_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((b: string) => b.toUpperCase()) : [];
  } catch {
    return [];
  }
}

async function addDeletedEmployeeBadge(badge: string): Promise<void> {
  if (!badge) return;
  const list = await getDeletedEmployeeBadges();
  const upper = badge.toUpperCase();
  if (!list.includes(upper)) {
    list.push(upper);
    await fs.writeFile(DELETED_EMP_BADGES_FILE, JSON.stringify(list, null, 2), 'utf-8');
  }
}

async function removeDeletedEmployeeBadge(badge: string): Promise<void> {
  if (!badge) return;
  const list = await getDeletedEmployeeBadges();
  const upper = badge.toUpperCase();
  const filtered = list.filter((b) => b !== upper);
  if (filtered.length !== list.length) {
    await fs.writeFile(DELETED_EMP_BADGES_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
  }
}

function hashPassword(password: string): string {
  return hashPasswordSecure(password.trim());
}

export async function getStoredCredentials(): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(CREDENTIALS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    const defaultCreds: Record<string, string> = {
      'rumapolosaha@gmail.com': hashPassword('P4458saha'),
      'me-cse-0064': hashPassword('P4458saha'),
      'ME-CSE-0064': hashPassword('P4458saha'),
    };
    try {
      await fs.writeFile(CREDENTIALS_FILE, JSON.stringify(defaultCreds, null, 2), 'utf-8');
    } catch {}
    return defaultCreds;
  }
}

export async function saveCredential(identifier: string, passwordHash: string): Promise<void> {
  try {
    const creds = await getStoredCredentials();
    const clean = identifier.trim();
    if (!clean) return;
    creds[clean.toLowerCase()] = passwordHash;
    creds[clean.toUpperCase()] = passwordHash;
    await fs.writeFile(CREDENTIALS_FILE, JSON.stringify(creds, null, 2), 'utf-8');
  } catch (err: any) {
    console.warn('[DB] Failed to save credential:', err.message);
  }
}

export async function saveUserCredentials(
  user: Pick<UserAccount, 'id' | 'email' | 'badgeId' | 'alternateEmails'>,
  passwordHash: string
): Promise<void> {
  try {
    const creds = await getStoredCredentials();
    const keys = [user.id, user.email, user.badgeId, ...(user.alternateEmails || [])].filter(
      (k): k is string => typeof k === 'string' && k.trim().length > 0
    );
    for (const k of keys) {
      const clean = k.trim();
      creds[clean.toLowerCase()] = passwordHash;
      creds[clean.toUpperCase()] = passwordHash;
    }
    await fs.writeFile(CREDENTIALS_FILE, JSON.stringify(creds, null, 2), 'utf-8');
  } catch (err: any) {
    console.warn('[DB] Failed to persist user credentials:', err.message);
  }
}

function userMatchesIdentifier(user: UserAccount, cleanLowerId: string): boolean {
  if (!user) return false;
  if (user.email?.toLowerCase() === cleanLowerId) return true;
  if (user.badgeId?.toLowerCase() === cleanLowerId) return true;
  if (user.id?.toLowerCase() === cleanLowerId) return true;
  if (Array.isArray(user.alternateEmails) && user.alternateEmails.some((e) => e.toLowerCase() === cleanLowerId)) {
    return true;
  }
  // Sayandip roll number alias
  if (cleanLowerId === '2023meb017' && (user.badgeId?.toUpperCase() === 'CHIEF-ENG-01' || user.email?.toLowerCase() === ADMIN_EMAIL)) {
    return true;
  }
  return false;
}

/**
 * Standard system seed accounts (the 4 Admins + 7 Roster Employees)
 */
const SYSTEM_BASELINE_USERS: UserAccount[] = [
  // 1. Designated Admins (with official IIEST student emails + legacy aliases)
  {
    id: 'usr-admin-01',
    email: ADMIN_EMAIL,
    alternateEmails: ['2023meb017.sayandip@students.iiests.ac.in'],
    password: hashPassword('admin123'),
    name: 'Sayandip Mallick (Chief Engineer & Admin)',
    badgeId: 'CHIEF-ENG-01',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'Chief Engineer & System Administrator',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Advanced Manufacturing Directorate',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: 'SYSTEM_GENESIS',
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES', 'DELETE_AUDIT_LOGS'],
  },
  {
    id: 'usr-admin-nilesh',
    email: '2023meb003.nilesh@students.iiests.ac.in',
    alternateEmails: ['nilesh.banik@mech.iiests.ac.in'],
    password: hashPassword('admin123'),
    name: 'Nilesh Banik',
    badgeId: '2023MEB003',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'System Administrator & Reliability Lead',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Advanced Manufacturing Directorate',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES'],
  },
  {
    id: 'usr-admin-soumyajit',
    email: '2023meb015.soumyajit@students.iiests.ac.in',
    alternateEmails: ['soumyajit.chakraborty@mech.iiests.ac.in'],
    password: hashPassword('admin123'),
    name: 'Soumyajit Chakraborty',
    badgeId: '2023MEB015',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'System Administrator & Operations Architect',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Advanced Manufacturing Directorate',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES'],
  },
  {
    id: 'usr-admin-chitrayan',
    email: '2023meb019.chitrayan@students.iiests.ac.in',
    alternateEmails: ['chitrayan.biswas@mech.iiests.ac.in'],
    password: hashPassword('admin123'),
    name: 'Chitrayan Biswas',
    badgeId: '2023MEB019',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'System Administrator & Quality Governor',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Advanced Manufacturing Directorate',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES'],
  },
  // 2. Production Cell Operators & Engineers (All employees from the workforce roster)
  {
    id: 'usr-opr-101',
    email: 'operator@iiests.ac.in',
    password: hashPassword('operator123'),
    name: 'Rajesh Sharma',
    badgeId: 'ME-OPR-4412',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Lead Shift CNC Machinist',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Advanced Manufacturing & Robotics Lab',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'MANUAL_STOP', 'LOG_QC'],
  },
  {
    id: 'usr-opr-102',
    email: 'priyanka.banerjee@mech.iiests.ac.in',
    password: hashPassword('operator123'),
    name: 'Priyanka Banerjee',
    badgeId: 'ME-MNT-8891',
    role: 'MAINTENANCE_LEAD',
    roleTitle: 'Maintenance Engineer',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Condition Monitoring & Reliability Lab',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'TRIGGER_MAINTENANCE', 'REPLACE_TOOL', 'OVERRIDE_FAULT'],
  },
  {
    id: 'usr-opr-103',
    email: 'anirban.sengupta@mech.iiests.ac.in',
    password: hashPassword('operator123'),
    name: 'Anirban Sengupta',
    badgeId: 'ME-QAC-3309',
    role: 'QUALITY_ENGINEER',
    roleTitle: 'QC Inspector',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Metrology & NDT Division',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'AUDIT_SCRAP', 'REWORK_ROUTING', 'EXPORT_TRACEABILITY'],
  },
  {
    id: 'usr-opr-104',
    email: 'maria.santos@mech.iiests.ac.in',
    password: hashPassword('operator123'),
    name: 'Maria Santos',
    badgeId: 'ME-OPR-4413',
    role: 'PLANT_OPERATOR',
    roleTitle: 'CNC Shaping & Hobbing Machinist',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Precision Components Division',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
  },
  {
    id: 'usr-opr-105',
    email: 'karan.verma@mech.iiests.ac.in',
    password: hashPassword('operator123'),
    name: 'Karan Verma',
    badgeId: 'ME-ASM-9021',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Final Assembly Specialist',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Final Assembly Division',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
  },
  {
    id: 'usr-opr-106',
    email: 'deepak.kumar@mech.iiests.ac.in',
    password: hashPassword('operator123'),
    name: 'Deepak Kumar',
    badgeId: 'ME-PKG-6110',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Packaging & Warehouse Logistics Lead',
    organisationId: DEFAULT_ORG_ID,
    organisationName: DEFAULT_ORG_NAME,
    department: 'Packaging & Dispatch Hub',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
  },
  {
    id: 'usr-opr-pending',
    email: 'vikram.verma@tata-defense.in',
    password: hashPassword('tata2026'),
    name: 'Vikram Verma',
    badgeId: 'TASL-OPR-881',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Aerospace Machining Cell Operator',
    organisationId: 'tasl-aero',
    organisationName: 'Tata Advanced Systems Aerospace Unit',
    department: 'Precision Components Division',
    status: 'APPROVED',
    createdAt: '2026-11-01T08:00:00Z',
    approvedAt: '2026-11-01T08:00:00Z',
    approvedBy: ADMIN_EMAIL,
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR'],
  },
];

let lastHydrationTime = 0;
const HYDRATION_TTL_MS = 10000; // 10 seconds cache TTL

/**
 * Hydrates local JSON files from Cloud Firestore so that accounts approved in the Cloud
 * or created across sessions are non-destructively restored and reconciled.
 */
export async function hydrateFromCloudFirestore(force: boolean = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastHydrationTime < HYDRATION_TTL_MS) {
    return;
  }
  lastHydrationTime = now;

  try {
    const cloudUsers = await Promise.race<UserAccount[] | null>([
      fetchCloudUsers(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    if (!cloudUsers || cloudUsers.length === 0) {
      return;
    }

    // 1. Read current local users
    let localUsers: UserAccount[] = [];
    try {
      const raw = await fs.readFile(USERS_FILE, 'utf-8');
      localUsers = JSON.parse(raw);
    } catch {
      localUsers = [];
    }

    const storedCreds = await getStoredCredentials();
    const resolvePassword = (u: any, localPassword?: string) => {
      // Authoritative local password ALWAYS takes priority so newly changed/reset passwords are never lost
      if (localPassword && localPassword.length >= 32) return localPassword;
      const lookupKeys = [
        u.id,
        u.email,
        u.badgeId,
        ...(Array.isArray(u.alternateEmails) ? u.alternateEmails : []),
      ].filter((k): k is string => typeof k === 'string' && k.length > 0);
      for (const k of lookupKeys) {
        if (storedCreds[k.toLowerCase()]) return storedCreds[k.toLowerCase()];
        if (storedCreds[k.toUpperCase()]) return storedCreds[k.toUpperCase()];
      }
      if (u.password && u.password.length >= 32) return u.password;
      return hashPassword(u.badgeId || 'operator123');
    };

    let usersChanged = false;
    for (const cUser of cloudUsers) {
      const idx = localUsers.findIndex(
        (u) =>
          u.id === cUser.id ||
          (u.badgeId && cUser.badgeId && u.badgeId.toUpperCase() === cUser.badgeId.toUpperCase()) ||
          (u.email && cUser.email && u.email.toLowerCase() === cUser.email.toLowerCase())
      );

      if (idx !== -1) {
        const local = localUsers[idx];
        const mergedAltEmails = Array.from(
          new Set([
            ...(local.alternateEmails || []),
            ...(cUser.alternateEmails || []),
            ...(local.email && cUser.email && local.email.toLowerCase() !== cUser.email.toLowerCase() ? [cUser.email.toLowerCase()] : []),
          ])
        );
        const merged: UserAccount = {
          ...local,
          ...cUser,
          email: local.email || cUser.email,
          alternateEmails: mergedAltEmails.length > 0 ? mergedAltEmails : undefined,
          // Preserve local authoritative password hash so chosen/changed passwords are NEVER replaced
          password: resolvePassword(cUser, local.password),
        };
        if (
          local.status !== merged.status ||
          local.department !== merged.department ||
          local.role !== merged.role ||
          local.password !== merged.password ||
          JSON.stringify(local.permissions) !== JSON.stringify(merged.permissions) ||
          JSON.stringify(local.alternateEmails || []) !== JSON.stringify(merged.alternateEmails || []) ||
          local.approvedAt !== merged.approvedAt ||
          local.name !== merged.name
        ) {
          localUsers[idx] = merged;
          usersChanged = true;
        }
      } else {
        const newUser: UserAccount = {
          ...cUser,
          password: resolvePassword(cUser),
        };
        localUsers.push(newUser);
        usersChanged = true;
      }
    }


    if (usersChanged) {
      await fs.writeFile(USERS_FILE, JSON.stringify(localUsers, null, 2), 'utf-8');
    }

    // 2. Reconcile employees roster with all approved users
    let localEmployees: Employee[] = [];
    try {
      const rawEmp = await fs.readFile(EMPLOYEES_FILE, 'utf-8');
      localEmployees = JSON.parse(rawEmp);
    } catch {
      localEmployees = [...DEFAULT_EMPLOYEES];
    }

    const deletedBadges = await getDeletedEmployeeBadges();
    const addedEmployees: Employee[] = [];
    for (const user of localUsers) {
      if (user.status !== 'APPROVED') continue;
      if (user.badgeId && deletedBadges.includes(user.badgeId.toUpperCase())) continue;
      const existingEmp = localEmployees.find(
        (e) =>
          e.employeeId.toUpperCase() === user.badgeId.toUpperCase() ||
          e.name.toLowerCase() === user.name.toLowerCase()
      );

      if (!existingEmp) {
        const mapRole: Record<string, EmployeeRole> = {
          PLANT_OPERATOR: 'CNC_MACHINIST',
          MAINTENANCE_LEAD: 'MAINTENANCE_ENGINEER',
          QUALITY_ENGINEER: 'QC_INSPECTOR',
          PLANT_SUPERVISOR: 'LINE_SUPERVISOR',
          ACADEMIC_RESEARCHER: 'CNC_MACHINIST',
          SYSTEM_ADMIN: 'LINE_SUPERVISOR',
        };
        const stationMap: Record<string, string> = {
          PLANT_OPERATOR: 'cnc_lathe',
          MAINTENANCE_LEAD: 'ALL',
          QUALITY_ENGINEER: 'qc_rm1',
          PLANT_SUPERVISOR: 'ALL',
          ACADEMIC_RESEARCHER: 'cnc_lathe',
          SYSTEM_ADMIN: 'ALL',
        };
        const wageMap: Record<string, number> = {
          PLANT_OPERATOR: 360.0,
          MAINTENANCE_LEAD: 480.0,
          QUALITY_ENGINEER: 410.0,
          PLANT_SUPERVISOR: 520.0,
          ACADEMIC_RESEARCHER: 350.0,
          SYSTEM_ADMIN: 650.0,
        };

        const newEmp: Employee = {
          id: `emp-${user.id || Date.now().toString(36)}`,
          employeeId: user.badgeId,
          name: user.name,
          role: mapRole[user.role] || 'CNC_MACHINIST',
          assignedStationId: stationMap[user.role] || 'cnc_lathe',
          shift: 'SHIFT_1_DAY',
          skillCertification: user.roleTitle || 'Certified Plant Operations Specialist',
          hourlyWage: wageMap[user.role] || 380.0,
          efficiencyRating: 1.0,
          status: 'ACTIVE',
          hireDate: user.createdAt ? user.createdAt.split('T')[0] : new Date().toISOString().split('T')[0],
        };
        localEmployees.push(newEmp);
        addedEmployees.push(newEmp);
      }
    }

    if (addedEmployees.length > 0) {
      await fs.writeFile(EMPLOYEES_FILE, JSON.stringify(localEmployees, null, 2), 'utf-8');
      (async () => {
        for (const emp of addedEmployees) {
          if (!isServerWriteAllowed()) break;
          await syncEmployeeToCloud(emp);
        }
      })().catch((err) => {
        console.warn('[DB] Deferred employees cloud sync warning:', err?.message || err);
      });
    }
  } catch (err: any) {
    console.warn('[DB] Cloud hydration warning:', err.message);
  }
}

/**
 * Ensures directory exists and seeds baseline database without overwriting dynamic registrations
 */
export async function initializeDatabase() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(TENANTS_DIR, { recursive: true });

  // 1. Initialize Orgs Registry
  try {
    await fs.access(ORGS_FILE);
  } catch {
    const initialOrgs: OrganisationRecord[] = [
      {
        id: DEFAULT_ORG_ID,
        name: DEFAULT_ORG_NAME,
        code: 'IIESTS-MECH',
        status: 'VERIFIED',
        verifiedBy: ADMIN_EMAIL,
        verifiedAt: new Date().toISOString(),
        createdAt: '2026-11-01T08:00:00Z',
        adminEmail: ADMIN_EMAIL,
      },
      {
        id: 'tasl-aero',
        name: 'Tata Advanced Systems Aerospace Unit',
        code: 'TASL-AERO-01',
        status: 'PENDING',
        createdAt: new Date().toISOString(),
        adminEmail: 'vikram.verma@tata-defense.in',
      },
    ];
    await fs.writeFile(ORGS_FILE, JSON.stringify(initialOrgs, null, 2), 'utf-8');
  }

  // 2. Initialize and Non-Destructively Upsert Users Registry
  let currentUsers: UserAccount[] = [];
  try {
    const raw = await fs.readFile(USERS_FILE, 'utf-8');
    currentUsers = JSON.parse(raw);
  } catch {
    currentUsers = [];
  }

  let usersUpdated = false;
  for (const baseUser of SYSTEM_BASELINE_USERS) {
    const existingIdx = currentUsers.findIndex(
      (u) =>
        u.badgeId.toUpperCase() === baseUser.badgeId.toUpperCase() ||
        u.email.toLowerCase() === baseUser.email.toLowerCase() ||
        (baseUser.alternateEmails || []).some((alt) => alt.toLowerCase() === u.email.toLowerCase())
    );
    if (existingIdx === -1) {
      currentUsers.push(baseUser);
      usersUpdated = true;
    } else {
      // Non-destructively attach new student/alternate admin emails without ever overwriting existing passwords!
      const existing = currentUsers[existingIdx];
      const desiredAlts = Array.from(
        new Set([
          ...(existing.alternateEmails || []),
          ...(baseUser.alternateEmails || []),
          ...(existing.email.toLowerCase() !== baseUser.email.toLowerCase() ? [baseUser.email.toLowerCase()] : []),
        ])
      ).filter((e) => e.toLowerCase() !== existing.email.toLowerCase());
      if (JSON.stringify(existing.alternateEmails || []) !== JSON.stringify(desiredAlts)) {
        currentUsers[existingIdx] = {
          ...existing,
          alternateEmails: desiredAlts.length > 0 ? desiredAlts : undefined,
        };
        usersUpdated = true;
      }
    }
  }

  if (usersUpdated || currentUsers.length === 0) {
    await fs.writeFile(USERS_FILE, JSON.stringify(currentUsers, null, 2), 'utf-8');
  }

  // 3. Initialize Audit Logs File
  try {
    await fs.access(AUDIT_LOGS_FILE);
  } catch {
    await fs.writeFile(AUDIT_LOGS_FILE, JSON.stringify([], null, 2), 'utf-8');
  }

  // 4. Initialize Password Reset Applications File
  try {
    await fs.access(PASSWORD_RESETS_FILE);
  } catch {
    await fs.writeFile(PASSWORD_RESETS_FILE, JSON.stringify([], null, 2), 'utf-8');
  }

  // 5. Initialize Employees File
  try {
    await fs.access(EMPLOYEES_FILE);
  } catch {
    await fs.writeFile(EMPLOYEES_FILE, JSON.stringify(DEFAULT_EMPLOYEES, null, 2), 'utf-8');
  }

  // 6. Ensure Default Tenant Directory Exists
  const defaultTenantDir = path.join(TENANTS_DIR, DEFAULT_ORG_ID);
  await fs.mkdir(defaultTenantDir, { recursive: true });

  // 7. Non-destructively hydrate from Cloud Firestore (auto-reconciling approved users & employees)
  await hydrateFromCloudFirestore(false);
}

export async function getAdminAuditLogs(): Promise<AdminAuditLog[]> {
  await initializeDatabase();
  try {
    const raw = await fs.readFile(AUDIT_LOGS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export async function logAdminAction(input: {
  action: AdminAuditLog['action'];
  adminEmail: string;
  adminBadge?: string;
  adminName?: string;
  targetId?: string;
  targetName?: string;
  targetBadge?: string;
  details: string;
  skipReportRefresh?: boolean;
}): Promise<AdminAuditLog> {
  const logs = await getAdminAuditLogs();
  const newLog: AdminAuditLog = {
    id: `log-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    action: input.action,
    adminEmail: input.adminEmail,
    adminBadge: input.adminBadge || 'ADMIN',
    adminName: input.adminName || input.adminEmail,
    ...(input.targetId ? { targetId: input.targetId } : {}),
    ...(input.targetName ? { targetName: input.targetName } : {}),
    ...(input.targetBadge ? { targetBadge: input.targetBadge } : {}),
    details: input.details,
    timestamp: Date.now(),
    timestampIso: new Date().toISOString(),
    timestampStr: new Date().toLocaleString(),
  };
  logs.unshift(newLog);
  await fs.writeFile(AUDIT_LOGS_FILE, JSON.stringify(logs.slice(0, 200), null, 2), 'utf-8');

  // Synchronize with Cloud Firestore
  syncAuditLogToCloud(newLog).catch((err) => {
    console.warn('Firestore audit_logs sync warning:', err);
  });

  // Whenever an admin governance / audit action occurs, refresh & broadcast the Daily Shift Report
  if (!input.skipReportRefresh) {
    try {
      const currentReport = await getDailyShiftReport(DEFAULT_ORG_ID);
      const refreshedReport = {
        ...currentReport,
        lastAuditAction: newLog.action,
        lastAuditDetails: newLog.details,
        lastAuditBy: newLog.adminEmail,
        lastAuditTimestamp: newLog.timestampIso,
        lastUpdatedAt: new Date().toISOString(),
      };
      await saveDailyShiftReport(DEFAULT_ORG_ID, refreshedReport);
    } catch {
      // non-fatal report audit sync
    }
  }

  return newLog;
}

/**
 * Strictly restricted to Sayandip Mallick (Chief Admin).
 * Other administrators and operators cannot delete audit log entries.
 */
export async function deleteAuditLogById(
  logId: string,
  actor: { email?: string; badgeId?: string; id?: string; sub?: string; alternateEmails?: string[] } | null | undefined
): Promise<{ success: boolean; forbidden?: boolean; message: string; remainingCount?: number }> {
  if (!isSayandipIdentity(actor)) {
    return {
      success: false,
      forbidden: true,
      message: 'ACCESS DENIED: Only Sayandip Mallick (Chief Admin) is authorized to delete audit logs.',
    };
  }
  await initializeDatabase();
  const logs = await getAdminAuditLogs();
  const nextLogs = logs.filter((l) => l.id !== logId);
  if (nextLogs.length === logs.length) {
    return { success: false, message: 'Audit log entry not found.' };
  }
  await fs.writeFile(AUDIT_LOGS_FILE, JSON.stringify(nextLogs, null, 2), 'utf-8');
  return {
    success: true,
    message: 'Audit log entry permanently deleted by Chief Admin Sayandip Mallick.',
    remainingCount: nextLogs.length,
  };
}

/**
 * Strictly restricted to Sayandip Mallick (Chief Admin).
 */
export async function clearAllAuditLogs(
  actor: { email?: string; badgeId?: string; id?: string; sub?: string; alternateEmails?: string[] } | null | undefined
): Promise<{ success: boolean; forbidden?: boolean; message: string }> {
  if (!isSayandipIdentity(actor)) {
    return {
      success: false,
      forbidden: true,
      message: 'ACCESS DENIED: Only Sayandip Mallick (Chief Admin) is authorized to clear audit logs.',
    };
  }
  await initializeDatabase();
  await fs.writeFile(AUDIT_LOGS_FILE, JSON.stringify([], null, 2), 'utf-8');
  return {
    success: true,
    message: 'All audit log entries cleared by Chief Admin Sayandip Mallick.',
  };
}

export async function getUsers(): Promise<UserAccount[]> {
  await initializeDatabase();
  await hydrateFromCloudFirestore();
  const raw = await fs.readFile(USERS_FILE, 'utf-8');
  return JSON.parse(raw);
}

export async function saveUsers(users: UserAccount[], changedUsers?: UserAccount[]): Promise<void> {
  await fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2), 'utf-8');
  if (changedUsers && changedUsers.length > 0) {
    (async () => {
      for (const u of changedUsers) {
        if (!isServerWriteAllowed()) break;
        await syncUserToCloud(u);
      }
    })().catch((err) => {
      console.warn('Firestore user sync warning:', err);
    });
  } else if (changedUsers === undefined) {
    syncAllUsersToCloud(users).catch((err) => {
      console.warn('Firestore users sync warning:', err);
    });
  }
}

export async function getOrgs(): Promise<OrganisationRecord[]> {
  await initializeDatabase();
  const raw = await fs.readFile(ORGS_FILE, 'utf-8');
  return JSON.parse(raw);
}

export async function saveOrgs(orgs: OrganisationRecord[], changedOrgs?: OrganisationRecord[]): Promise<void> {
  await fs.writeFile(ORGS_FILE, JSON.stringify(orgs, null, 2), 'utf-8');
  if (changedOrgs && changedOrgs.length > 0) {
    (async () => {
      for (const o of changedOrgs) {
        if (!isServerWriteAllowed()) break;
        await syncOrgToCloud(o);
      }
    })().catch((err) => {
      console.warn('Firestore org sync warning:', err);
    });
  } else if (changedOrgs === undefined) {
    syncAllOrgsToCloud(orgs).catch((err) => {
      console.warn('Firestore organisations sync warning:', err);
    });
  }
}


export async function getVerifiedOrgs(): Promise<OrganisationRecord[]> {
  const orgs = await getOrgs();
  return orgs.filter((o) => o.status === 'VERIFIED');
}

export async function registerUser(input: {
  name: string;
  email: string;
  password: string;
  badgeId: string;
  department: string;
  requestedOrganisation: string;
  role?: string;
}): Promise<{ success: boolean; message: string; user?: UserAccount }> {
  await initializeDatabase();
  const users = await getUsers();
  const orgs = await getOrgs();

  const cleanEmail = input.email.trim().toLowerCase();
  const cleanBadge = input.badgeId.trim();
  const existingEmail = users.find((u) => userMatchesIdentifier(u, cleanEmail));
  if (existingEmail) {
    return {
      success: false,
      message: `An account registered with ${cleanEmail} already exists.`,
    };
  }
  const existingBadge = users.find((u) => u.badgeId.toUpperCase() === cleanBadge.toUpperCase());
  if (existingBadge) {
    return {
      success: false,
      message: `An account with Badge ID ${cleanBadge} already exists.`,
    };
  }
  if (!input.password || input.password.trim().length < 6) {
    return {
      success: false,
      message: 'Password must be at least 6 characters long.',
    };
  }

  // Generate org ID or link existing
  const reqOrgName = input.requestedOrganisation.trim();
  let org = orgs.find((o) => o.name.toLowerCase() === reqOrgName.toLowerCase());
  if (!org) {
    const slug = reqOrgName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || `org-${Date.now().toString(36)}`;

    org = {
      id: slug,
      name: reqOrgName,
      code: slug.toUpperCase().slice(0, 10),
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      adminEmail: cleanEmail,
    };
    orgs.push(org);
    await saveOrgs(orgs, [org]);
  }

  const role = (input.role as any) || 'PLANT_OPERATOR';
  const roleTitleMap: Record<string, string> = {
    PLANT_OPERATOR: 'Certified Plant Operator',
    MAINTENANCE_LEAD: 'Senior Maintenance Specialist',
    QUALITY_ENGINEER: 'Quality Assurance Inspector',
    PLANT_SUPERVISOR: 'Production Cell Supervisor (ERP/MRP Lead)',
    ACADEMIC_RESEARCHER: 'Digital Twin Researcher',
  };

  const permissionsMap: Record<string, string[]> = {
    PLANT_OPERATOR: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
    MAINTENANCE_LEAD: ['VIEW_TWIN', 'TRIGGER_MAINTENANCE', 'REPLACE_TOOL', 'OVERRIDE_FAULT'],
    QUALITY_ENGINEER: ['VIEW_TWIN', 'AUDIT_SCRAP', 'REWORK_ROUTING', 'EXPORT_TRACEABILITY'],
    PLANT_SUPERVISOR: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC', 'ERP_MRP_CONFIG'],
    ACADEMIC_RESEARCHER: ['VIEW_TWIN', 'EXPORT_TRACEABILITY'],
  };

  const passwordHash = hashPassword(input.password);
  const newUser: UserAccount = {
    id: `usr-${Date.now().toString(36)}`,
    email: cleanEmail,
    password: passwordHash,
    name: input.name.trim(),
    badgeId: cleanBadge,
    role,
    roleTitle: roleTitleMap[role] || 'Plant Operator',
    organisationId: org.id,
    organisationName: org.name,
    department: input.department.trim() || 'Manufacturing Cell Operations',
    status: 'PENDING_APPROVAL',
    createdAt: new Date().toISOString(),
    permissions: permissionsMap[role] || ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
  };

  users.push(newUser);
  await saveUsers(users, [newUser]);
  await saveUserCredentials(newUser, passwordHash);

  const { password, ...safeUser } = newUser;
  return {
    success: true,
    message: 'Registration submitted successfully. Account pending administrative verification.',
    user: safeUser as UserAccount,
  };
}

export async function loginUser(
  identifier: string,
  passcode: string
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  status?: UserApprovalStatus;
  sessionToken?: string;
  operator?: OperatorProfile;
  organisation?: OrganisationRecord;
}> {
  await initializeDatabase();
  let users = await getUsers();
  const orgs = await getOrgs();

  const cleanId = identifier.trim().toLowerCase();
  const cleanPass = passcode.trim();

  // Find user by email, alternateEmails, badgeId, or id
  let user = users.find((u) => userMatchesIdentifier(u, cleanId));

  // If not found or pending, force a live re-hydration from Cloud Firestore
  if (!user || user.status === 'PENDING_APPROVAL') {
    await hydrateFromCloudFirestore(true);
    users = await getUsers();
    user = users.find((u) => userMatchesIdentifier(u, cleanId));
  }

  if (!user) {
    return {
      success: false,
      error: 'Invalid credentials. No operator found with this badge ID or email.',
    };
  }

  // Verify password against authoritative user.password (or stored credentials fallback if user.password missing)
  const storedCreds = await getStoredCredentials();
  const candidateHashes = [
    user.password,
    storedCreds[user.id?.toLowerCase()],
    storedCreds[user.email?.toLowerCase()],
    storedCreds[user.badgeId?.toUpperCase()],
    ...(user.alternateEmails || []).map((e) => storedCreds[e.toLowerCase()]),
  ].filter((h): h is string => typeof h === 'string' && h.length >= 32);

  let isMatch = candidateHashes.some((h) => verifyPasswordSecure(cleanPass, h));

  // Support legacy default badge passcode ONLY for preconfigured baseline admins if password hash was never changed
  const isBaselineAdmin = isDesignatedAdminIdentity(user);
  if (!isMatch && isBaselineAdmin && cleanPass.toUpperCase() === user.badgeId.toUpperCase()) {
    // Allow badge login ONLY if the account still has its initial seeded 'admin123' password
    if (candidateHashes.some((h) => verifyPasswordSecure('admin123', h))) {
      isMatch = true;
    }
  }

  if (!isMatch) {
    return {
      success: false,
      error: 'Invalid passcode or security PIN.',
    };
  }

  // Auto-upgrade legacy SHA-256 hash to salted scrypt seamlessly on successful login
  if (!user.password || needsPasswordRehash(user.password)) {
    const upgraded = hashPassword(cleanPass);
    user.password = upgraded;
    await saveUsers(users, [user]);
    await saveUserCredentials(user, upgraded);
  }

  // Check approval status: CRITICAL SECURITY GATE
  if (user.status === 'PENDING_APPROVAL') {
    return {
      success: false,
      status: 'PENDING_APPROVAL',
      error: `ACCESS DENIED: Account pending administrative verification by System Owner (${ADMIN_EMAIL}). Access will be granted once your credentials and organization have been vetted.`,
    };
  }

  if (user.status === 'REJECTED') {
    return {
      success: false,
      status: 'REJECTED',
      error: `ACCESS REJECTED: Your registration was declined by the administrator. Reason: ${user.rejectionReason || 'Identity verification requirements not met.'}`,
    };
  }

  // User is APPROVED -> issue verifiable HMAC-SHA256 JWT
  const org = orgs.find((o) => o.id === user.organisationId) || {
    id: user.organisationId,
    name: user.organisationName,
    code: 'CUSTOM-ORG',
    status: 'VERIFIED',
    createdAt: new Date().toISOString(),
  };

  const sessionToken = signSessionJwt({
    sub: user.id,
    email: user.email,
    alternateEmails: user.alternateEmails,
    badgeId: user.badgeId,
    name: user.name,
    role: user.role,
    orgId: user.organisationId,
    orgName: user.organisationName,
    isChiefAdmin: isSayandipIdentity(user),
  });

  const operator: OperatorProfile = {
    id: user.id,
    email: user.email,
    alternateEmails: user.alternateEmails,
    name: user.name,
    badgeId: user.badgeId,
    role: user.role,
    roleTitle: user.roleTitle,
    organisationId: user.organisationId,
    organisation: user.organisationName,
    department: user.department,
    permissions: user.permissions,
    status: user.status,
    lastLoginTime: new Date().toISOString(),
  };
  return {
    success: true,
    message: 'Authenticated successfully',
    sessionToken,
    operator,
    organisation: org,
  };
}

/**
 * Authenticated user directly changes their own password (requires valid current password).
 * Persists atomically to BOTH users.json and credentials.json so passwords are never lost.
 */
export async function changeUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<{ success: boolean; message: string }> {
  await initializeDatabase();
  const cleanCurrent = (currentPassword || '').trim();
  const cleanNew = (newPassword || '').trim();

  if (cleanNew.length < 6) {
    return { success: false, message: 'New password must be at least 6 characters long.' };
  }
  if (cleanCurrent === cleanNew) {
    return { success: false, message: 'New password must be different from your current password.' };
  }

  const users = await getUsers();
  const idx = users.findIndex((u) => u.id === userId);
  if (idx === -1) {
    return { success: false, message: 'User account not found.' };
  }

  const user = users[idx];
  const storedCreds = await getStoredCredentials();
  const currentHashes = [
    user.password,
    storedCreds[user.id?.toLowerCase()],
    storedCreds[user.email?.toLowerCase()],
    storedCreds[user.badgeId?.toUpperCase()],
  ].filter((h): h is string => typeof h === 'string' && h.length >= 32);

  if (!currentHashes.some((h) => verifyPasswordSecure(cleanCurrent, h))) {
    return { success: false, message: 'Current password is incorrect.' };
  }

  const nextHash = hashPassword(cleanNew);
  users[idx].password = nextHash;
  await saveUsers(users, [users[idx]]);
  await saveUserCredentials(users[idx], nextHash);

  await logAdminAction({
    action: 'PASSWORD_CHANGED',
    adminEmail: user.email,
    adminBadge: user.badgeId,
    adminName: user.name,
    targetId: user.id,
    targetName: user.name,
    targetBadge: user.badgeId,
    details: `Password updated securely by ${user.name} (${user.badgeId}). Credentials permanently committed.`,
    skipReportRefresh: true,
  });

  return {
    success: true,
    message: 'Password updated successfully. Your new password is active immediately.',
  };
}

/**
 * Operator submits a password reset application that requires System Administrator verification & approval
 */
export async function requestPasswordReset(
  identifier: string,
  newPassword: string,
  notes?: string
): Promise<{ success: boolean; message: string; requestId?: string }> {
  await initializeDatabase();
  const users = await getUsers();
  const cleanId = identifier.trim().toLowerCase();

  const user = users.find((u) => userMatchesIdentifier(u, cleanId));

  if (!user) {
    return {
      success: false,
      message: 'No user account registered with this badge ID or email.',
    };
  }

  if (newPassword.trim().length < 6) {
    return {
      success: false,
      message: 'New password must be at least 6 characters long.',
    };
  }

  let requests: PasswordResetApplication[] = [];
  try {
    const raw = await fs.readFile(PASSWORD_RESETS_FILE, 'utf-8');
    requests = JSON.parse(raw);
  } catch {
    requests = [];
  }

  const nextHash = hashPassword(newPassword);

  // Check if there is already a pending request for this user
  const existingPending = requests.find((r) => r.userId === user.id && r.status === 'PENDING');
  if (existingPending) {
    existingPending.newPasswordHash = nextHash;
    existingPending.requestedAt = new Date().toISOString();
    existingPending.adminNotes = notes || 'Password update refreshed.';
    await fs.writeFile(PASSWORD_RESETS_FILE, JSON.stringify(requests, null, 2), 'utf-8');
    return {
      success: true,
      message: `Password reset request updated for ${user.name} (${user.badgeId}). Pending System Administrator verification & approval.`,
      requestId: existingPending.id,
    };
  }

  const newReq: PasswordResetApplication = {
    id: `pwd-req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    userId: user.id,
    userName: user.name,
    userBadge: user.badgeId,
    userBadgeId: user.badgeId,
    userEmail: user.email,
    organisationId: user.organisationId,
    organisationName: user.organisationName,
    newPasswordHash: nextHash,
    status: 'PENDING',
    requestedAt: new Date().toISOString(),
    adminNotes: notes || 'Password reset requested via Operator Portal.',
  };

  requests.unshift(newReq);
  await fs.writeFile(PASSWORD_RESETS_FILE, JSON.stringify(requests, null, 2), 'utf-8');

  // Synchronize password reset request with Cloud Firestore
  syncPasswordResetToCloud(newReq).catch((err) => {
    console.warn('Firestore password_resets sync warning:', err);
  });

  return {
    success: true,
    message: `Password reset request submitted for ${user.name} (${user.badgeId}). It requires verification and approval from a System Administrator before taking effect.`,
    requestId: newReq.id,
  };
}

export async function getPendingPasswordResets(): Promise<PasswordResetApplication[]> {
  await initializeDatabase();
  try {
    const raw = await fs.readFile(PASSWORD_RESETS_FILE, 'utf-8');
    const all: PasswordResetApplication[] = JSON.parse(raw);
    return all.filter((r) => r.status === 'PENDING');
  } catch {
    return [];
  }
}

export async function getAllPasswordResets(): Promise<PasswordResetApplication[]> {
  await initializeDatabase();
  try {
    const raw = await fs.readFile(PASSWORD_RESETS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export async function reviewPasswordReset(
  requestId: string,
  approved: boolean,
  adminEmail: string,
  adminBadge?: string,
  notes?: string
): Promise<{ success: boolean; message: string }> {
  await initializeDatabase();
  let requests = await getAllPasswordResets();
  const reqIdx = requests.findIndex((r) => r.id === requestId);
  if (reqIdx === -1) {
    return { success: false, message: 'Password reset request not found.' };
  }

  const req = requests[reqIdx];
  const users = await getUsers();
  const userIdx = users.findIndex((u) => u.id === req.userId);

  if (approved) {
    if (userIdx === -1) {
      return { success: false, message: 'Associated user account no longer exists.' };
    }

    // Commit password change permanently to BOTH users.json AND credentials.json so it is never lost
    users[userIdx].password = req.newPasswordHash;
    await saveUsers(users, [users[userIdx]]);
    await saveUserCredentials(users[userIdx], req.newPasswordHash);

    requests[reqIdx].status = 'APPROVED';
    requests[reqIdx].reviewedAt = new Date().toISOString();
    requests[reqIdx].reviewedBy = adminEmail;
    if (notes) requests[reqIdx].adminNotes = notes;

    await fs.writeFile(PASSWORD_RESETS_FILE, JSON.stringify(requests, null, 2), 'utf-8');

    syncPasswordResetToCloud(requests[reqIdx]).catch(() => {});

    await logAdminAction({
      action: 'PASSWORD_RESET_APPROVED',
      adminEmail,
      adminBadge: adminBadge || 'ADMIN',
      targetId: req.userId,
      targetName: req.userName,
      targetBadge: req.userBadge,
      details: `Password reset authorized for ${req.userName} (${req.userBadge}) by ${adminEmail}. New credentials committed to database.`,
    });

    return {
      success: true,
      message: `Password reset request for ${req.userName} (${req.userBadge}) APPROVED. The operator can now log in with their updated passcode.`,
    };
  } else {
    requests[reqIdx].status = 'REJECTED';
    requests[reqIdx].reviewedAt = new Date().toISOString();
    requests[reqIdx].reviewedBy = adminEmail;
    if (notes) requests[reqIdx].adminNotes = notes;

    await fs.writeFile(PASSWORD_RESETS_FILE, JSON.stringify(requests, null, 2), 'utf-8');

    await logAdminAction({
      action: 'PASSWORD_RESET_REJECTED',
      adminEmail,
      adminBadge: adminBadge || 'ADMIN',
      targetId: req.userId,
      targetName: req.userName,
      targetBadge: req.userBadge,
      details: `Password reset application for ${req.userName} (${req.userBadge}) declined by ${adminEmail}. Reason: ${notes || 'Verification requirements not satisfied.'}`,
    });

    return {
      success: true,
      message: `Password reset request for ${req.userName} (${req.userBadge}) REJECTED.`,
    };
  }
}

/**
 * Direct reset kept for backward-compatibility if invoked with admin bypass
 */
export async function resetUserPassword(
  identifier: string,
  newPassword: string
): Promise<{ success: boolean; message: string }> {
  return requestPasswordReset(identifier, newPassword);
}

export async function getPendingUsers(): Promise<UserAccount[]> {
  await initializeDatabase();
  const users = await getUsers();
  return users
    .filter((u) => u.status === 'PENDING_APPROVAL')
    .map(({ password, ...safe }) => safe as UserAccount);
}

export async function getEmployees(): Promise<Employee[]> {
  await initializeDatabase();
  await hydrateFromCloudFirestore();
  try {
    const raw = await fs.readFile(EMPLOYEES_FILE, 'utf-8');
    const parsed: Employee[] = JSON.parse(raw);
    // Sanitize any test entries
    return parsed.filter(e => !e.employeeId.includes('TEST') && !e.name.includes('test.') && !e.name.includes('TEST-'));
  } catch {
    return DEFAULT_EMPLOYEES;
  }
}

export async function saveEmployees(employees: Employee[], changedEmployees?: Employee[]): Promise<void> {
  await initializeDatabase();
  await fs.writeFile(EMPLOYEES_FILE, JSON.stringify(employees, null, 2), 'utf-8');
  if (changedEmployees && changedEmployees.length > 0) {
    (async () => {
      for (const emp of changedEmployees) {
        if (!isServerWriteAllowed()) break;
        await syncEmployeeToCloud(emp);
      }
    })().catch((err) => {
      console.warn('Firestore employee sync warning:', err);
    });
  } else if (changedEmployees === undefined) {
    syncAllEmployeesToCloud(employees).catch((err) => {
      console.warn('Firestore employees sync warning:', err);
    });
  }
}


export async function updateEmployee(
  empId: string,
  updates: Partial<Employee>,
  adminEmail: string,
  adminBadge?: string
): Promise<{ success: boolean; message: string; employee?: Employee }> {
  await initializeDatabase();
  const employees = await getEmployees();
  const cleanEmpId = (empId || '').trim();
  const cleanTargetBadge = (updates.employeeId || '').trim().toUpperCase();

  let idx = employees.findIndex(
    (e) =>
      (cleanEmpId && e.id === cleanEmpId) ||
      (cleanEmpId && e.employeeId.toUpperCase() === cleanEmpId.toUpperCase()) ||
      (!cleanEmpId && cleanTargetBadge && e.employeeId.toUpperCase() === cleanTargetBadge)
  );

  const prevBadgeId = idx !== -1 ? employees[idx].employeeId : null;
  let updatedEmp: Employee;
  if (idx === -1) {
    // Admin adding a new employee
    updatedEmp = {
      id: cleanEmpId.startsWith('emp-') ? cleanEmpId : `emp-${Date.now().toString(36)}`,
      employeeId: updates.employeeId?.trim() || `ME-OPR-${Math.floor(1000 + Math.random() * 9000)}`,
      name: updates.name?.trim() || 'New Operator',
      role: updates.role || 'CNC_MACHINIST',
      assignedStationId: updates.assignedStationId || 'ALL',
      shift: updates.shift || 'SHIFT_1_DAY',
      skillCertification: updates.skillCertification || 'Certified Plant Operations Specialist',
      hourlyWage: updates.hourlyWage !== undefined ? Number(updates.hourlyWage) : 380.0,
      efficiencyRating: updates.efficiencyRating !== undefined ? Number(updates.efficiencyRating) : 1.0,
      status: updates.status || 'ACTIVE',
      hireDate: updates.hireDate || new Date().toISOString().split('T')[0],
    };
    employees.push(updatedEmp);
  } else {
    const existing = employees[idx];
    updatedEmp = {
      ...existing,
      ...updates,
      id: existing.id,
      name: updates.name?.trim() || existing.name,
      employeeId: updates.employeeId?.trim() || existing.employeeId,
      role: updates.role || existing.role,
      assignedStationId: updates.assignedStationId || existing.assignedStationId,
      shift: updates.shift || existing.shift,
      skillCertification: updates.skillCertification || existing.skillCertification,
      hourlyWage: updates.hourlyWage !== undefined ? Number(updates.hourlyWage) : existing.hourlyWage,
      efficiencyRating: updates.efficiencyRating !== undefined ? Number(updates.efficiencyRating) : existing.efficiencyRating,
      status: updates.status || existing.status,
    };
    employees[idx] = updatedEmp;
  }

  await removeDeletedEmployeeBadge(updatedEmp.employeeId);
  await saveEmployees(employees, [updatedEmp]);

  // Keep corresponding user account in sync using previous badge before overwrite
  try {
    const users = await getUsers();
    const uIdx = users.findIndex(
      (u) =>
        u.badgeId.toUpperCase() === updatedEmp.employeeId.toUpperCase() ||
        (prevBadgeId && u.badgeId.toUpperCase() === prevBadgeId.toUpperCase())
    );
    if (uIdx !== -1) {
      const nextName = updates.name ? updates.name.trim() : users[uIdx].name;
      const nextBadge = updates.employeeId ? updates.employeeId.trim() : users[uIdx].badgeId;
      if (nextName !== users[uIdx].name || nextBadge !== users[uIdx].badgeId) {
        users[uIdx].name = nextName;
        users[uIdx].badgeId = nextBadge;
        await saveUsers(users, [users[uIdx]]);
      }
    }
  } catch (err: any) {
    console.warn('[DB] Failed syncing user from employee update:', err.message);
  }

  await logAdminAction({
    action: 'EMPLOYEE_UPDATED',
    adminEmail,
    adminBadge: adminBadge || 'ADMIN',
    targetId: updatedEmp.id,
    targetName: updatedEmp.name,
    targetBadge: updatedEmp.employeeId,
    details: `Employee record ${updatedEmp.name} (${updatedEmp.employeeId}) updated by administrator ${adminEmail}. Role: ${updatedEmp.role}, Station: ${updatedEmp.assignedStationId}, Wage: ₹${updatedEmp.hourlyWage}/hr, Shift: ${updatedEmp.shift}.`,
  });

  return {
    success: true,
    message: `Employee ${updatedEmp.name} (${updatedEmp.employeeId}) successfully saved.`,
    employee: updatedEmp,
  };
}

export async function deleteEmployee(
  empId: string,
  adminEmail: string,
  adminBadge?: string
): Promise<{ success: boolean; message: string }> {
  await initializeDatabase();
  const employees = await getEmployees();
  const cleanId = (empId || '').trim();
  const target = employees.find(
    (e) => e.id === cleanId || e.employeeId.toUpperCase() === cleanId.toUpperCase()
  );
  if (!target) {
    return { success: false, message: 'Employee record not found.' };
  }

  const remaining = employees.filter((e) => e.id !== target.id);
  await addDeletedEmployeeBadge(target.employeeId);
  await fs.writeFile(EMPLOYEES_FILE, JSON.stringify(remaining, null, 2), 'utf-8');
  deleteEmployeeFromCloud(target.id).catch((err) => {
    console.warn('[DB] Deferred employee cloud delete warning:', err?.message || err);
  });

  await logAdminAction({
    action: 'EMPLOYEE_UPDATED',
    adminEmail,
    adminBadge: adminBadge || 'ADMIN',
    targetId: target.id,
    targetName: target.name,
    targetBadge: target.employeeId,
    details: `Employee ${target.name} (${target.employeeId}) removed from active workforce roster by administrator ${adminEmail}.`,
  });

  return {
    success: true,
    message: `Employee ${target.name} (${target.employeeId}) removed from workforce roster.`,
  };
}


export async function updateApplicant(
  applicantId: string,
  updates: {
    name?: string;
    badgeId?: string;
    email?: string;
    department?: string;
    organisationName?: string;
    role?: OperatorRole;
  },
  adminEmail: string,
  adminBadge?: string
): Promise<{ success: boolean; message: string; user?: UserAccount }> {
  await initializeDatabase();
  const users = await getUsers();
  const idx = users.findIndex((u) => u.id === applicantId);
  if (idx === -1) {
    return { success: false, message: 'Applicant account not found.' };
  }

  const user = users[idx];
  if (updates.name) user.name = updates.name.trim();
  if (updates.badgeId) user.badgeId = updates.badgeId.trim();
  if (updates.email) user.email = updates.email.trim().toLowerCase();
  if (updates.department) user.department = updates.department.trim();
  if (updates.organisationName) user.organisationName = updates.organisationName.trim();
  if (updates.role) {
    user.role = updates.role;
    const roleTitleMap: Record<string, string> = {
      PLANT_OPERATOR: 'Certified Plant Operator',
      MAINTENANCE_LEAD: 'Senior Maintenance Specialist',
      QUALITY_ENGINEER: 'Quality Assurance Inspector',
      PLANT_SUPERVISOR: 'Production Cell Supervisor (ERP/MRP Lead)',
      ACADEMIC_RESEARCHER: 'Digital Twin Researcher',
    };
    user.roleTitle = roleTitleMap[updates.role] || user.roleTitle;

    const permissionsMap: Record<string, string[]> = {
      PLANT_OPERATOR: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
      MAINTENANCE_LEAD: ['VIEW_TWIN', 'TRIGGER_MAINTENANCE', 'REPLACE_TOOL', 'OVERRIDE_FAULT'],
      QUALITY_ENGINEER: ['VIEW_TWIN', 'AUDIT_SCRAP', 'REWORK_ROUTING', 'EXPORT_TRACEABILITY'],
      PLANT_SUPERVISOR: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC', 'ERP_MRP_CONFIG'],
      ACADEMIC_RESEARCHER: ['VIEW_TWIN', 'EXPORT_TRACEABILITY'],
    };
    user.permissions = permissionsMap[updates.role] || user.permissions;
  }

  users[idx] = user;
  await saveUsers(users, [user]);

  await logAdminAction({
    action: 'USER_APPROVED',
    adminEmail,
    adminBadge: adminBadge || 'ADMIN',
    targetId: user.id,
    targetName: user.name,
    targetBadge: user.badgeId,
    details: `Applicant registration details updated by administrator ${adminEmail}. Modified fields: ${Object.keys(updates).join(', ')}.`,
  });

  const { password, ...safeUser } = user;
  return {
    success: true,
    message: `Applicant ${user.name} details successfully updated.`,
    user: safeUser as UserAccount,
  };
}

export async function verifyUserAction(
  userId: string,
  approved: boolean,
  adminEmail: string,
  rejectionReason?: string
): Promise<{ success: boolean; message: string; user?: UserAccount; newEmployee?: Employee }> {
  await initializeDatabase();
  const users = await getUsers();
  const orgs = await getOrgs();

  const userIdx = users.findIndex((u) => u.id === userId);
  if (userIdx === -1) {
    return { success: false, message: 'User account not found.' };
  }

  const user = users[userIdx];
  let createdEmployee: Employee | undefined = undefined;

  if (approved) {
    user.status = 'APPROVED';
    user.approvedAt = new Date().toISOString();
    user.approvedBy = adminEmail;

    // Also verify their organization
    const orgIdx = orgs.findIndex((o) => o.id === user.organisationId);
    if (orgIdx !== -1) {
      orgs[orgIdx].status = 'VERIFIED';
      orgs[orgIdx].verifiedBy = adminEmail;
      orgs[orgIdx].verifiedAt = new Date().toISOString();
      await saveOrgs(orgs, [orgs[orgIdx]]);
    }

    // Ensure tenant directory exists
    const tenantDir = path.join(TENANTS_DIR, user.organisationId);
    await fs.mkdir(tenantDir, { recursive: true });

    // Automatically add newly approved applicant to active Employee roster
    const employees = await getEmployees();
    const existingEmp = employees.find((e) => e.employeeId.toUpperCase() === user.badgeId.toUpperCase());
    if (!existingEmp) {
      const mapRole: Record<string, EmployeeRole> = {
        PLANT_OPERATOR: 'CNC_MACHINIST',
        MAINTENANCE_LEAD: 'MAINTENANCE_ENGINEER',
        QUALITY_ENGINEER: 'QC_INSPECTOR',
        PLANT_SUPERVISOR: 'LINE_SUPERVISOR',
        ACADEMIC_RESEARCHER: 'CNC_MACHINIST',
      };
      const stationMap: Record<string, string> = {
        PLANT_OPERATOR: 'cnc_lathe',
        MAINTENANCE_LEAD: 'ALL',
        QUALITY_ENGINEER: 'qc_rm1',
        PLANT_SUPERVISOR: 'ALL',
        ACADEMIC_RESEARCHER: 'cnc_lathe',
      };

      createdEmployee = {
        id: `emp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        employeeId: user.badgeId,
        name: user.name,
        role: mapRole[user.role] || 'CNC_MACHINIST',
        assignedStationId: stationMap[user.role] || 'cnc_lathe',
        shift: 'SHIFT_1_DAY',
        skillCertification: 'Certified Plant Operator (Standard Grade)',
        hourlyWage: 350.0,
        efficiencyRating: 1.0,
        status: 'ACTIVE',
        hireDate: new Date().toISOString().split('T')[0],
      };
      employees.push(createdEmployee);
      await saveEmployees(employees, [createdEmployee]);
    } else {
      createdEmployee = existingEmp;
    }
  } else {
    user.status = 'REJECTED';
    user.rejectionReason = rejectionReason || 'Declined by Chief Engineer / System Administrator.';
  }

  users[userIdx] = user;
  await saveUsers(users, [user]);

  // Log administrative audit event
  try {
    await logAdminAction({
      action: approved ? 'USER_APPROVED' : 'USER_REJECTED',
      adminEmail,
      adminBadge: 'ADMIN',
      adminName: adminEmail,
      targetId: user.id,
      targetName: user.name,
      targetBadge: user.badgeId,
      details: approved
        ? `Operator account verified and approved for organisation "${user.organisationName}". Added to workforce roster.`
        : `Operator registration declined. Reason: ${rejectionReason || 'Identity verification requirements not met.'}`,
    });
  } catch {
    // ignore
  }

  const { password, ...safeUser } = user;
  return {
    success: true,
    message: approved
      ? `User ${user.name} and organisation ${user.organisationName} have been verified and approved. Employee added to workforce roster.`
      : `User ${user.name} was rejected.`,
    user: safeUser as UserAccount,
    newEmployee: createdEmployee,
  };
}

/**
 * Multi-Tenant, Mode-Isolated Digital Twin State Database
 * Maintains strictly separated databases for PRODUCTION, SIMULATION, and HISTORICAL:
 * - /data/tenants/<orgId>/production_state.json (+ legacy state.json mirror)
 * - /data/tenants/<orgId>/simulation_state.json
 * - /data/tenants/<orgId>/historical_state.json
 */
export function extractClockAnchorFromState(state: any, fallbackWallMs: number = Date.now()): ProductionClockAnchor {
  const todayStr = getTodayCalendarDateString();
  const wallTimeMs = state?._serverSavedTimestamp || state?._savedWallTime || fallbackWallMs;
  const shiftStartHour = Number.isFinite(state?.config?.shiftStartHour) ? state.config.shiftStartHour : 8;
  const simSecOfDay = typeof state?.config?.simulatedSecondsOfDay === 'number'
    ? state.config.simulatedSecondsOfDay
    : shiftStartHour * 3600 + (state?.timeSeconds ?? 0);
  return {
    wallTimeMs,
    simulatedSecondsOfDay: simSecOfDay,
    timeSeconds: state?.timeSeconds ?? 0,
    isRunning: Boolean(state?.isRunning),
    simulationSpeed: Number.isFinite(state?.simulationSpeed) && state.simulationSpeed > 0 ? state.simulationSpeed : 1,
    simulatedDate: todayStr, // Live Production is always locked to current calendar date
    simulatedDayCount: state?.config?.simulatedDayCount || state?.dayCount || 1,
    stateVersion: state?.stateVersion || 1,
  };
}

export async function getTenantModeState(
  orgId: string,
  mode: TwinEnvironment = 'PRODUCTION'
): Promise<any | null> {
  if (!VALID_MODES.has(mode)) {
    throw new Error('Invalid twin environment mode.');
  }
  await initializeDatabase();
  const primaryFile = resolveSafeTenantFile(orgId, getModeStateFilename(mode));
  const legacyFile = mode === 'PRODUCTION' ? resolveSafeTenantFile(orgId, 'state.json') : null;

  const tryRead = async (filePath: string) => {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  };

  let parsed: any = null;
  try {
    parsed = await tryRead(primaryFile);
  } catch {
    if (legacyFile) {
      try {
        parsed = await tryRead(legacyFile);
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed) return null;
  const coreState = parsed.state ? { ...parsed.state } : { ...parsed };
  const nowMs = Date.now();

  if (mode === 'PRODUCTION') {
    const todayStr = getTodayCalendarDateString();
    if (coreState.config) {
      coreState.config = { ...coreState.config, simulatedDate: todayStr };
    }
    const anchor = extractClockAnchorFromState(coreState, parsed.lastSavedTimestamp || nowMs);
    const syncedClock = computeAuthoritativeClock(anchor, nowMs);
    if (coreState.config) {
      coreState.config.simulatedSecondsOfDay = syncedClock.simulatedSecondsOfDay;
    }
    coreState.timeSeconds = syncedClock.timeSeconds;
    return {
      ...coreState,
      state: coreState,
      _serverSavedTimestamp: nowMs,
      _serverClockAnchor: { ...anchor, wallTimeMs: nowMs, simulatedSecondsOfDay: syncedClock.simulatedSecondsOfDay, timeSeconds: syncedClock.timeSeconds },
      _serverNowMs: nowMs,
      _serverSavedClock: parsed.lastSavedClock,
      targetEnvironment: 'PRODUCTION',
    };
  }

  return {
    ...coreState,
    state: coreState,
    _serverSavedTimestamp: parsed.lastSavedTimestamp || nowMs,
    _serverSavedClock: parsed.lastSavedClock,
    targetEnvironment: mode,
  };
}

export async function getTenantSimulationState(orgId: string): Promise<any | null> {
  return getTenantModeState(orgId, 'PRODUCTION');
}

export async function saveTenantModeState(
  orgId: string,
  mode: TwinEnvironment,
  state: any,
  options?: { forceCloudSync?: boolean; skipReportCloudSync?: boolean; broadcastReason?: string; bumpVersion?: boolean }
): Promise<boolean> {
  if (!state || !VALID_MODES.has(mode)) return false;

  await initializeDatabase();
  const tenantDir = resolveSafeTenantDir(orgId);
  await fs.mkdir(tenantDir, { recursive: true });
  const modeFile = resolveSafeTenantFile(orgId, getModeStateFilename(mode));

  const now = Date.now();
  const nowIso = new Date().toISOString();
  const todayStr = getTodayCalendarDateString();

  // Enforce mode-specific date constraints on persistence
  if (state.config) {
    const dateCheck = validateModeDate(mode, state.config.simulatedDate || todayStr, todayStr);
    state.config = {
      ...state.config,
      simulatedDate: dateCheck.effectiveDate,
    };
  }

  state._serverSavedTimestamp = now;
  state._savedWallTime = now;
  state.targetEnvironment = mode;

  // For SIMULATION & HISTORICAL, persist exclusively to their isolated mode database file
  if (mode !== 'PRODUCTION') {
    const meta = {
      orgId,
      targetEnvironment: mode,
      isRunning: Boolean(state.isRunning),
      simulatedSeconds: state.timeSeconds ?? 0,
      activeOperatorName: state.activeOperatorName || 'Plant Operator',
      lastSavedTimestamp: now,
      lastSavedClock: nowIso,
      state,
    };
    await fs.writeFile(modeFile, JSON.stringify(meta, null, 2), 'utf-8');
    return true;
  }

  // --- PRODUCTION AUTHORITATIVE PERSISTENCE ---
  // Prevent stale client saves from accidentally clobbering a newer server stateVersion
  let prevStateVersion = 1;
  try {
    const existingRaw = await fs.readFile(modeFile, 'utf-8');
    const existingParsed = JSON.parse(existingRaw);
    prevStateVersion = existingParsed?.state?.stateVersion || existingParsed?.stateVersion || 1;
  } catch {
    prevStateVersion = 1;
  }
  const incomingVersion = Number(state.stateVersion || 0);
  const nextVersion = options?.bumpVersion
    ? Math.max(prevStateVersion, incomingVersion) + 1
    : Math.max(prevStateVersion, incomingVersion || 1);
  state.stateVersion = nextVersion;

  const legacyFile = resolveSafeTenantFile(orgId, 'state.json');
  const csvFile = resolveSafeTenantFile(orgId, 'production_telemetry.csv');
  const simSeconds = state.timeSeconds ?? state.simulatedSeconds ?? 0;
  const operatorName = state.activeOperatorName || state.operator?.name || 'Plant Operator';

  const meta = {
    orgId,
    targetEnvironment: 'PRODUCTION',
    stateVersion: nextVersion,
    isRunning: Boolean(state.isRunning),
    simulatedSeconds: simSeconds,
    activeOperatorName: operatorName,
    lastSavedTimestamp: now,
    lastSavedClock: nowIso,
    state,
  };

  const serialized = JSON.stringify(meta, null, 2);
  await fs.writeFile(modeFile, serialized, 'utf-8');
  await fs.writeFile(legacyFile, serialized, 'utf-8');

  if (options?.broadcastReason || options?.bumpVersion) {
    emitProductionStateUpdate({
      type: 'PRODUCTION_STATE_UPDATE',
      orgId,
      serverNowMs: now,
      stateVersion: nextVersion,
      clockAnchor: extractClockAnchorFromState(state, now),
      config: state.config,
      customConnections: state.customConnections,
      stations: state.stations,
      layoutAppliedAt: state.customLayoutAppliedAt,
      state,
      reason: options?.broadcastReason || 'STATE_SAVED',
    });
  }

  // Helper values from PlantSimulationState schema
  const fg = state.completedCount ?? state.finishedGoods ?? state.metrics?.completedUnitsToday ?? 0;
  const scrap = state.rejectedCount ?? state.scrapCountToday ?? state.metrics?.scrapCountToday ?? 0;
  const stationVals = Array.isArray(state.stations)
    ? state.stations
    : state.stations && typeof state.stations === 'object'
    ? Object.values(state.stations)
    : [];
  const activeStations = stationVals.filter((s: any) => s?.status === 'PROCESSING' || s?.status === 'BUSY').length;
  const wip =
    state.wipCount ??
    state.activeItemsCount ??
    (Array.isArray(state.entities) ? state.entities.length : Array.isArray(state.activeItems) ? state.activeItems.length : 0);
  const oeeVal =
    state.oee?.overallOEE ??
    (typeof state.metrics?.overallOee === 'number' ? state.metrics.overallOee * 100 : 88.5);
  const energyKwhVal = state.energyTelemetry?.accumulatedEnergyKwh ?? state.energyTelemetry?.accumulatedKWh ?? (fg * 0.42 + 25.0);
  const costInrVal = state.energyTelemetry?.accumulatedCostInr ?? energyKwhVal * 8.5;

  try {
    const csvHeader =
      'Timestamp_ISO,Timestamp_MS,Simulated_Clock,Day,Shift_Elapsed_Sec,Is_Running,Active_Operator,Finished_Goods,WIP_Entities,Scrap_Count,OEE_Pct,Active_Stations,Total_Energy_KWh,Estimated_Cost_INR\n';
    let fileExists = false;
    try {
      await fs.access(csvFile);
      fileExists = true;
    } catch {
      fileExists = false;
    }

    if (!fileExists) {
      await fs.writeFile(csvFile, csvHeader, 'utf-8');
    }

    const simSecOfDay = state.config?.simulatedSecondsOfDay ?? (8 * 3600 + simSeconds);
    const totalDaySec = Math.floor(simSecOfDay % 86400);
    const hrs = Math.floor(totalDaySec / 3600) % 24;
    const mins = Math.floor((totalDaySec % 3600) / 60);
    const ampm = hrs >= 12 ? 'PM' : 'AM';
    const displayHrs = hrs % 12 === 0 ? 12 : hrs % 12;
    const displayMins = mins < 10 ? `0${mins}` : mins;
    const currentDay = state.config?.simulatedDayCount || state.dayCount || 1;
    const clockStr = `${displayHrs}:${displayMins} ${ampm} (Day ${currentDay})`;

    const csvRow = `"${nowIso}",${now},"${clockStr}",${currentDay},${Math.floor(simSeconds)},${Boolean(state.isRunning)},"${operatorName.replace(/"/g, '""')}",${fg},${wip},${scrap},${Number(oeeVal).toFixed(1)},${activeStations},${Number(energyKwhVal).toFixed(2)},${Number(costInrVal).toFixed(2)}\n`;
    await fs.appendFile(csvFile, csvRow, 'utf-8');
  } catch {
    // non-fatal CSV log failure
  }

  syncSimulationStateToCloud(
    orgId,
    {
      orgId,
      targetEnvironment: 'PRODUCTION',
      isRunning: Boolean(state.isRunning),
      simulatedSeconds: simSeconds,
      activeOperatorName: operatorName,
      lastSavedTimestamp: now,
      lastSavedClock: nowIso,
      completedCount: fg,
      rejectedCount: scrap,
      wipCount: wip,
      config: {
        simulatedDayCount: state.config?.simulatedDayCount,
        dailyTargetUnits: state.config?.dailyTargetUnits,
        arrearsUnits: state.config?.arrearsUnits,
        isShiftOpen: state.config?.isShiftOpen,
      },
    },
    { force: options?.forceCloudSync }
  ).catch(() => {});

  try {
    const derivedReport = buildLiveShiftReportFromState(orgId, state);
    let mergedReport = derivedReport;
    try {
      const existingRaw = await fs.readFile(SHIFT_REPORT_FILE(orgId), 'utf-8');
      const existing = JSON.parse(existingRaw);
      if (existing && typeof existing === 'object') {
        mergedReport = {
          ...existing,
          ...derivedReport,
          lastAuditAction: existing.lastAuditAction,
          lastAuditDetails: existing.lastAuditDetails,
          lastAuditBy: existing.lastAuditBy,
          lastAuditTimestamp: existing.lastAuditTimestamp,
        };
      }
    } catch {
      // first report creation
    }
    await fs.writeFile(SHIFT_REPORT_FILE(orgId), JSON.stringify(mergedReport, null, 2), 'utf-8');
    emitShiftReportUpdate(orgId, mergedReport);
    if (!options?.skipReportCloudSync) {
      syncDailyShiftReportToCloud(orgId, mergedReport, { force: options?.forceCloudSync }).catch(() => {});
    }
  } catch {
    // non-fatal daily shift report derivation
  }

  return true;
}

export async function saveTenantSimulationState(
  orgId: string,
  state: any,
  options?: { forceCloudSync?: boolean; skipReportCloudSync?: boolean; broadcastReason?: string; bumpVersion?: boolean }
): Promise<boolean> {
  if (!state) return false;
  if (state.targetEnvironment && state.targetEnvironment !== 'PRODUCTION') {
    return false;
  }
  return saveTenantModeState(orgId, 'PRODUCTION', state, options);
}

export async function getAuthoritativeProductionClock(orgId: string = DEFAULT_ORG_ID): Promise<{
  serverNowMs: number;
  orgId: string;
  clockAnchor: ProductionClockAnchor;
  stateVersion: number;
}> {
  const nowMs = Date.now();
  const state = await getTenantModeState(orgId, 'PRODUCTION');
  if (!state) {
    const todayStr = getTodayCalendarDateString();
    return {
      serverNowMs: nowMs,
      orgId,
      stateVersion: 1,
      clockAnchor: {
        wallTimeMs: nowMs,
        simulatedSecondsOfDay: 8 * 3600,
        timeSeconds: 0,
        isRunning: false,
        simulationSpeed: 1,
        simulatedDate: todayStr,
        simulatedDayCount: 1,
        stateVersion: 1,
      },
    };
  }
  const anchor = state._serverClockAnchor || extractClockAnchorFromState(state, nowMs);
  return {
    serverNowMs: nowMs,
    orgId,
    clockAnchor: anchor,
    stateVersion: state.stateVersion || 1,
  };
}

export async function getProductionLiveStatus(orgId: string = DEFAULT_ORG_ID) {
  await initializeDatabase();
  const orgs = await getOrgs();
  const orgRecord = orgs.find((o) => o.id === orgId) || {
    id: orgId,
    name: DEFAULT_ORG_NAME,
    code: 'IIESTS-MECH',
    status: 'VERIFIED',
    createdAt: new Date().toISOString(),
  };

  const tenantFile = path.join(TENANTS_DIR, orgId, 'state.json');
  try {
    const raw = await fs.readFile(tenantFile, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.state) {
      return {
        isRunning: false,
        targetEnvironment: 'PRODUCTION',
        simulatedClock: '08:00 AM (Day 1)',
        simulatedSeconds: 8 * 3600,
        statusText: 'IDLE / STANDBY',
        organisationId: orgId,
        organisationName: orgRecord.name,
        organisationCode: orgRecord.code,
        lastSavedTimestamp: Date.now(),
      };
    }

    const state = parsed.state;
    const isRunning = Boolean(state.isRunning && (parsed.targetEnvironment === 'PRODUCTION' || state.targetEnvironment === 'PRODUCTION'));
    
    // Accurate simulated seconds of day: strictly base on plant engine's simulatedSecondsOfDay without double-offsetting
    let simSecOfDay = state.config?.simulatedSecondsOfDay;
    if (typeof simSecOfDay !== 'number') {
      const simSecs = state.timeSeconds ?? state.simulatedSeconds ?? 0;
      simSecOfDay = 8 * 3600 + simSecs;
    }

    // Advance clock continuously if running in PRODUCTION
    if (isRunning && parsed.lastSavedTimestamp) {
      const elapsedRealSec = Math.max(0, (Date.now() - parsed.lastSavedTimestamp) / 1000);
      const speed = state.simulationSpeed || 1;
      simSecOfDay += elapsedRealSec * speed;
    }

    // Format clock accurately from seconds of day
    const currentDay = state.config?.simulatedDayCount || state.dayCount || 1;
    const totalDaySec = Math.floor(simSecOfDay % 86400);
    const hrs = Math.floor(totalDaySec / 3600) % 24;
    const mins = Math.floor((totalDaySec % 3600) / 60);
    const ampm = hrs >= 12 ? 'PM' : 'AM';
    const displayHrs = hrs % 12 === 0 ? 12 : hrs % 12;
    const displayMins = mins < 10 ? `0${mins}` : mins;
    const clockStr = `${displayHrs}:${displayMins} ${ampm} (Day ${currentDay})`;

    return {
      isRunning,
      targetEnvironment: 'PRODUCTION',
      simulatedClock: clockStr,
      simulatedSeconds: simSecOfDay,
      statusText: isRunning ? `RUNNING (Sim Clock: ${clockStr})` : `IDLE / PAUSED (Sim Clock: ${clockStr})`,
      activeOperator: parsed.activeOperatorName || state.activeOperatorName || 'Rajesh Sharma',
      organisationId: orgId,
      organisationName: orgRecord.name,
      organisationCode: orgRecord.code,
      lastSavedTimestamp: parsed.lastSavedTimestamp || Date.now(),
    };
  } catch {
    return {
      isRunning: false,
      targetEnvironment: 'PRODUCTION',
      simulatedClock: '08:00 AM (Day 1)',
      simulatedSeconds: 8 * 3600,
      statusText: 'IDLE / STANDBY',
      organisationId: orgId,
      organisationName: orgRecord.name,
      organisationCode: orgRecord.code,
      lastSavedTimestamp: Date.now(),
    };
  }
}

export async function resetTenantSimulationState(orgId: string): Promise<boolean> {
  await initializeDatabase();
  const tenantFile = path.join(TENANTS_DIR, orgId, 'state.json');
  try {
    await fs.unlink(tenantFile);
    return true;
  } catch {
    return true;
  }
}

export async function getTenantTelemetryCsv(orgId: string): Promise<string | null> {
  await initializeDatabase();
  const csvFile = path.join(TENANTS_DIR, orgId, 'production_telemetry.csv');
  try {
    return await fs.readFile(csvFile, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Parameter Change Requests Store
 * Allows non-admin employees to propose changes that require Admin approval
 */
export async function getChangeRequests(): Promise<ParameterChangeRequest[]> {
  await initializeDatabase();
  try {
    const raw = await fs.readFile(CHANGE_REQUESTS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export async function saveChangeRequests(
  reqs: ParameterChangeRequest[],
  changedReq?: ParameterChangeRequest
): Promise<void> {
  await initializeDatabase();
  await fs.writeFile(CHANGE_REQUESTS_FILE, JSON.stringify(reqs, null, 2), 'utf-8');

  if (changedReq) {
    syncChangeRequestToCloud(changedReq).catch((err) => {
      console.warn('Firestore parameter_change_requests sync warning:', err);
    });
  } else {
    (async () => {
      for (const req of reqs) {
        if (!isServerWriteAllowed()) break;
        await syncChangeRequestToCloud(req);
      }
    })().catch((err) => {
      console.warn('Firestore parameter_change_requests sync warning:', err);
    });
  }
}

export async function createChangeRequest(input: Omit<ParameterChangeRequest, 'id' | 'timestamp' | 'timestampStr' | 'status'>): Promise<ParameterChangeRequest> {
  const all = await getChangeRequests();
  const newReq: ParameterChangeRequest = {
    ...input,
    id: `pcr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    timestampStr: new Date().toLocaleTimeString(),
    createdAt: new Date().toISOString(),
    status: 'PENDING_ADMIN_APPROVAL',
  };
  all.unshift(newReq);
  await saveChangeRequests(all, newReq);
  return newReq;
}

export async function reviewChangeRequest(
  requestId: string,
  approved: boolean,
  adminEmail: string,
  rejectionNote?: string
): Promise<{ success: boolean; request?: ParameterChangeRequest; appliedState?: any; message: string }> {
  const all = await getChangeRequests();
  const idx = all.findIndex((r) => r.id === requestId);
  if (idx === -1) {
    return { success: false, message: 'Parameter change request not found.' };
  }
  const req = all[idx];
  req.status = approved ? 'APPROVED' : 'REJECTED';
  req.reviewedByAdmin = adminEmail;
  req.reviewedAt = new Date().toISOString();
  if (!approved && rejectionNote) {
    req.rejectionNote = rejectionNote;
  }

  let appliedState: any = null;

  // CRITICAL FIX: Actually commit approved Shift & Logistics / Conveyor / Custom Layout proposals
  // directly into the authoritative Production tenant database and broadcast to all live sessions!
  if (approved) {
    try {
      const orgId = req.organisationId || DEFAULT_ORG_ID;
      let baseState = await getTenantModeState(orgId, 'PRODUCTION');
      if (!baseState || !baseState.stations) {
        baseState = createInitialPlantState();
      }
      // Clean wrapper metadata before applying pure engine transforms
      const cleanBase = { ...baseState };
      delete cleanBase.state;
      delete cleanBase._serverClockAnchor;
      delete cleanBase._serverNowMs;

      let updatedState = cleanBase;
      const rawChanges = req.proposedConfigChanges || req.proposedChanges;
      if (rawChanges && typeof rawChanges === 'object' && Object.keys(rawChanges).length > 0) {
        const sanitized = sanitizeConfigProposal(rawChanges, 'PRODUCTION');
        if (Object.keys(sanitized).length > 0) {
          updatedState = updatePlantOperationalConfig(updatedState, sanitized);
        }
      }

      if (req.proposedLayout && Array.isArray(req.proposedLayout.blocks) && req.proposedLayout.blocks.length > 0) {
        // Preserves ALL stored/in-flight entities while updating layout topology & stations
        updatedState = applyCustomLayoutToPlantTwin(
          updatedState,
          req.proposedLayout.blocks,
          req.proposedLayout.connections
        );
      }

      req.appliedAt = new Date().toISOString();
      await saveTenantModeState(orgId, 'PRODUCTION', updatedState, {
        forceCloudSync: true,
        bumpVersion: true,
        broadcastReason: req.category === 'CUSTOM_LAYOUT' ? 'LAYOUT_PROPOSAL_APPROVED' : 'CONFIG_PROPOSAL_APPROVED',
      });
      appliedState = updatedState;
    } catch (applyErr: any) {
      console.warn('[DB] Warning applying approved change request to live state:', applyErr?.message || applyErr);
    }
  }

  all[idx] = req;
  await saveChangeRequests(all, req);

  // Log administrative audit event
  try {
    await logAdminAction({
      action: approved ? (req.category === 'CUSTOM_LAYOUT' ? 'LAYOUT_MODIFIED' : 'PROPOSAL_APPROVED') : 'PROPOSAL_REJECTED',
      adminEmail,
      adminBadge: 'ADMIN',
      adminName: adminEmail,
      targetId: req.id,
      targetName: req.title,
      targetBadge: req.requestedByBadge,
      details: approved
        ? `Change proposal "${req.title}" approved by ${adminEmail} and committed directly to Live Production twin.`
        : `Change proposal "${req.title}" was rejected. Rejection note: ${rejectionNote || 'None'}`,
    });
  } catch {
    // ignore
  }

  return {
    success: true,
    request: req,
    appliedState,
    message: approved
      ? `Change request "${req.title}" has been APPROVED and applied to the Live Production Twin by ${adminEmail}.`
      : `Change request "${req.title}" was REJECTED.`,
  };
}

/**
 * Server-authoritative digital twin simulation controller
 * Keeps all 4 admins and operators on the exact same plant clock and handles repeat advance to next day
 */
export async function controlTenantSimulation(
  orgId: string,
  action: 'START' | 'PAUSE' | 'RESET' | 'ADVANCE_DAY' | 'SET_SPEED',
  adminEmail: string,
  adminBadge: string,
  options?: any
): Promise<{ success: boolean; message: string; state: any }> {
  await initializeDatabase();
  const tenantDir = resolveSafeTenantDir(orgId);
  await fs.mkdir(tenantDir, { recursive: true });
  const modeFile = resolveSafeTenantFile(orgId, 'production_state.json');
  const legacyFile = resolveSafeTenantFile(orgId, 'state.json');

  let diskState: any = null;
  try {
    const raw = await fs.readFile(modeFile, 'utf-8');
    const parsed = JSON.parse(raw);
    diskState = parsed.state || parsed;
  } catch {
    try {
      const raw = await fs.readFile(legacyFile, 'utf-8');
      const parsed = JSON.parse(raw);
      diskState = parsed.state || parsed;
    } catch {
      diskState = null;
    }
  }

  const clientState = options?.currentState;
  let state: any = pickAuthoritativeControlBase(diskState, clientState);
  const now = Date.now();

  if (action === 'SET_SPEED') {
    const requestedSpeed = Number(options?.speed);
    if (!Number.isFinite(requestedSpeed) || requestedSpeed <= 0 || requestedSpeed > 120) {
      return { success: false, message: 'Invalid simulation speed.', state };
    }
    if (!state) state = createInitialPlantState();
    else state = { ...state };
    // Freeze elapsed clock at previous speed before switching speed so no clock jump occurs
    const prevAnchor = extractClockAnchorFromState(state, now);
    const synced = computeAuthoritativeClock(prevAnchor, now);
    state.timeSeconds = synced.timeSeconds;
    if (state.config) {
      state.config = { ...state.config, simulatedSecondsOfDay: synced.simulatedSecondsOfDay, simulatedDate: getTodayCalendarDateString() };
    }
    state.simulationSpeed = requestedSpeed;
    state._serverSavedTimestamp = now;
    state._savedWallTime = now;
    await saveTenantSimulationState(orgId, state, {
      forceCloudSync: true,
      skipReportCloudSync: true,
      bumpVersion: true,
      broadcastReason: 'SPEED_CHANGED',
    });
    return { success: true, message: `Live Production speed synchronized to ${requestedSpeed}x.`, state };
  }

  if (action === 'START') {
    if (!state) {
      state = createInitialPlantState();
    } else {
      state = { ...state };
    }
    state.isRunning = true;
    state.targetEnvironment = 'PRODUCTION';
    if (state.config) {
      state.config = { ...state.config, simulatedDate: getTodayCalendarDateString() };
    }
    state._serverSavedTimestamp = now;
    state._savedWallTime = now;
    state.lastSavedTimestamp = now;
    state.activeOperatorName = options?.operatorName || state.activeOperatorName || adminEmail;

    await saveTenantSimulationState(orgId, state, {
      forceCloudSync: true,
      skipReportCloudSync: true,
      bumpVersion: true,
      broadcastReason: 'TWIN_STARTED',
    });
    await logAdminAction({
      action: 'SIMULATION_START',
      adminEmail,
      adminBadge,
      details: `Live Production Digital Twin STARTED by ${adminEmail} (${adminBadge}). Plant simulation clock active for all connected operators.`,
      skipReportRefresh: true,
    });
    return { success: true, message: 'Production Digital Twin simulation started.', state };
  }

  if (action === 'PAUSE') {
    if (!state) {
      state = createInitialPlantState();
    } else {
      state = { ...state };
    }
    // Capture authoritative elapsed clock right at pause instant
    const prevAnchor = extractClockAnchorFromState(state, now);
    const synced = computeAuthoritativeClock(prevAnchor, now);
    state.timeSeconds = synced.timeSeconds;
    if (state.config) {
      state.config = { ...state.config, simulatedSecondsOfDay: synced.simulatedSecondsOfDay, simulatedDate: getTodayCalendarDateString() };
    }
    state.isRunning = false;
    state.targetEnvironment = 'PRODUCTION';
    state._serverSavedTimestamp = now;
    state._savedWallTime = now;
    state.lastSavedTimestamp = now;
    state.activeOperatorName = options?.operatorName || state.activeOperatorName || adminEmail;

    await saveTenantSimulationState(orgId, state, {
      forceCloudSync: true,
      skipReportCloudSync: true,
      bumpVersion: true,
      broadcastReason: 'TWIN_PAUSED',
    });
    await logAdminAction({
      action: 'SIMULATION_PAUSE',
      adminEmail,
      adminBadge,
      details: `Live Production Digital Twin PAUSED by ${adminEmail} (${adminBadge}). Plant simulation clock held.`,
      skipReportRefresh: true,
    });
    return { success: true, message: 'Production Digital Twin simulation paused.', state };
  }

  if (action === 'RESET') {
    const todayStr = getTodayCalendarDateString();
    const prevCfg = state?.config || clientState?.config || {};
    const shiftStartHour = Number.isFinite(prevCfg.shiftStartHour) ? prevCfg.shiftStartHour : 8;
    const shiftDurationHours =
      Number.isFinite(prevCfg.shiftDurationHours) && prevCfg.shiftDurationHours > 0
        ? prevCfg.shiftDurationHours
        : 8;
    const dailyRmPerTruck = Number.isFinite(prevCfg.dailyRmPerTruck) ? prevCfg.dailyRmPerTruck : 120;
    const dailyTargetUnits =
      Number.isFinite(prevCfg.dailyTargetUnits) && !(prevCfg.dailyTargetUnits === 360 && dailyRmPerTruck === 120)
        ? prevCfg.dailyTargetUnits
        : dailyRmPerTruck;
    const initialConfig = {
      ...prevCfg,
      simulatedDate: todayStr,
      simulatedDayCount: 1,
      simulatedSecondsOfDay: shiftStartHour * 3600,
      arrearsUnits: 0,
      completedToday: 0,
      completedCumulative: 0,
      energyConsumedTodayKwh: 0,
      workerFatiguePercentage: 5,
      isShiftOpen: true,
      shiftClosedForDayCount: undefined,
      dailyTargetUnits,
      shiftStartHour,
      shiftDurationHours,
      lunchBreakEnabled: prevCfg.lunchBreakEnabled ?? true,
      lunchBreakStartHour: prevCfg.lunchBreakStartHour ?? 13.0,
      lunchBreakDurationMinutes: prevCfg.lunchBreakDurationMinutes ?? 60,
      dailyRmPerTruck,
      trucks: {
        rm1: {
          arrivalTimeStr: '08:00 AM',
          arrivalHour: 8.0,
          ...(prevCfg.trucks?.rm1 || {}),
          enabled: prevCfg.trucks?.rm1?.enabled ?? true,
          unitsDelivered: prevCfg.trucks?.rm1?.unitsDelivered ?? dailyRmPerTruck,
          unitsLeftToUnload: prevCfg.trucks?.rm1?.unitsDelivered ?? dailyRmPerTruck,
          hasArrived: false,
          isUnloading: false,
        },
        rm2: {
          arrivalTimeStr: '08:15 AM',
          arrivalHour: 8.25,
          ...(prevCfg.trucks?.rm2 || {}),
          enabled: prevCfg.trucks?.rm2?.enabled ?? true,
          unitsDelivered: prevCfg.trucks?.rm2?.unitsDelivered ?? dailyRmPerTruck,
          unitsLeftToUnload: prevCfg.trucks?.rm2?.unitsDelivered ?? dailyRmPerTruck,
          hasArrived: false,
          isUnloading: false,
        },
        rm3: {
          arrivalTimeStr: '08:30 AM',
          arrivalHour: 8.5,
          ...(prevCfg.trucks?.rm3 || {}),
          enabled: prevCfg.trucks?.rm3?.enabled ?? true,
          unitsDelivered: prevCfg.trucks?.rm3?.unitsDelivered ?? dailyRmPerTruck,
          unitsLeftToUnload: prevCfg.trucks?.rm3?.unitsDelivered ?? dailyRmPerTruck,
          hasArrived: false,
          isUnloading: false,
        },
      },
    };
    state = {
      isRunning: false,
      targetEnvironment: 'PRODUCTION',
      simulatedSeconds: shiftStartHour * 3600,
      timeSeconds: 0,
      dayCount: 1,
      completedCount: 0,
      rejectedCount: 0,
      wipCount: 0,
      oee: {
        availability: 0,
        performance: 0,
        quality: 0,
        overallOEE: 0,
      },
      energyTelemetry: {
        accumulatedEnergyKwh: 0,
        accumulatedCostInr: 0,
      },
      config: initialConfig,
      _serverSavedTimestamp: now,
      _savedWallTime: now,
      lastSavedTimestamp: now,
    };
    await saveTenantSimulationState(orgId, state, {
      forceCloudSync: true,
      skipReportCloudSync: true,
      bumpVersion: true,
      broadcastReason: 'TWIN_RESET',
    });
    await logAdminAction({
      action: 'SIMULATION_RESET',
      adminEmail,
      adminBadge,
      details: `Production Digital Twin reset to genesis baseline (Day 1, 08:00 AM) by administrator ${adminEmail} (${adminBadge}).`,
      skipReportRefresh: true,
    });
    return { success: true, message: 'Production Digital Twin reset to genesis baseline.', state };
  }

  if (action === 'ADVANCE_DAY') {
    if (!state) {
      state = { isRunning: false, simulatedSeconds: 8 * 3600, timeSeconds: 0, dayCount: 1, config: {} };
    } else {
      state = { ...state };
    }
    const prevCfg = state.config || {};
    const currentDay = prevCfg.simulatedDayCount || state.dayCount || 1;
    const nextDay = currentDay + 1;

    const currDateStr = prevCfg.simulatedDate || new Date().toISOString().split('T')[0];
    const d = new Date(currDateStr);
    d.setDate(d.getDate() + 1);
    const nextDateStr = d.toISOString().split('T')[0];

    const completed = state.completedCount ?? state.finishedGoods ?? 0;
    const { newArrears } = computeAdvanceDayArrears({
      dailyTargetUnits: prevCfg.dailyTargetUnits,
      completedCount: completed,
      arrearsUnits: prevCfg.arrearsUnits ?? 0,
      simulatedDayCount: currentDay,
      shiftClosedForDayCount: prevCfg.shiftClosedForDayCount,
      trucks: prevCfg.trucks,
    });

    const shiftStartHour = Number.isFinite(prevCfg.shiftStartHour) ? prevCfg.shiftStartHour : 8;
    const shiftDurationHours =
      Number.isFinite(prevCfg.shiftDurationHours) && prevCfg.shiftDurationHours > 0
        ? prevCfg.shiftDurationHours
        : 8;
    const dailyRmPerTruck = Number.isFinite(prevCfg.dailyRmPerTruck) ? prevCfg.dailyRmPerTruck : 120;
    const dailyTargetUnits = Number.isFinite(prevCfg.dailyTargetUnits) ? prevCfg.dailyTargetUnits : dailyRmPerTruck;

    const randomArrival = () => {
      const hour = 8.0 + Math.random() * 2.0;
      const h = Math.floor(hour);
      const m = Math.floor((hour - h) * 60);
      return {
        hour: Number(hour.toFixed(2)),
        timeStr: `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')} AM`,
      };
    };

    const nextTruck = (prevTruck: any, defaultUnits: number) => {
      const arr = randomArrival();
      const delivered = prevTruck?.unitsDelivered ?? defaultUnits;
      const enabled = prevTruck?.enabled !== false && delivered > 0;
      return {
        ...(prevTruck || {}),
        enabled: prevTruck?.enabled ?? true,
        arrivalHour: arr.hour,
        arrivalTimeStr: arr.timeStr,
        unitsDelivered: delivered,
        unitsLeftToUnload: enabled ? delivered : 0,
        hasArrived: false,
        isUnloading: false,
      };
    };

    state.config = {
      ...prevCfg,
      simulatedDayCount: nextDay,
      simulatedDate: nextDateStr,
      simulatedSecondsOfDay: shiftStartHour * 3600,
      shiftStartHour,
      shiftDurationHours,
      dailyTargetUnits,
      dailyRmPerTruck,
      arrearsUnits: newArrears,
      completedToday: 0,
      isShiftOpen: true,
      shiftClosedForDayCount: undefined,
      energyConsumedTodayKwh: 0,
      workerFatiguePercentage: 5,
      trucks: {
        rm1: nextTruck(prevCfg.trucks?.rm1, dailyRmPerTruck),
        rm2: nextTruck(prevCfg.trucks?.rm2, dailyRmPerTruck),
        rm3: nextTruck(prevCfg.trucks?.rm3, dailyRmPerTruck),
      },
    };

    if (Array.isArray(state.performanceHistory) && state.performanceHistory.length > 0) {
      const history = [...state.performanceHistory];
      const lastIdx = history.length - 1;
      history[lastIdx] = {
        ...history[lastIdx],
        finishedGoods: completed,
        arrearsBacklog: newArrears,
        cumulativeBacklog: newArrears,
        scrapCount: state.rejectedCount ?? 0,
        oee: state.oee?.overallOEE ?? history[lastIdx].oee ?? 0,
        isCurrentDay: false,
        dayLabel: `Day ${currentDay}`,
      };
      history.push({
        day: nextDay,
        dateStr: nextDateStr,
        dayLabel: `Day ${nextDay} (Today)`,
        finishedGoods: 0,
        targetUnits: dailyTargetUnits,
        arrearsBacklog: newArrears,
        cumulativeBacklog: newArrears,
        scrapCount: 0,
        fpy: 100.0,
        oee: 0.0,
        isCurrentDay: true,
      });
      state.performanceHistory = history;
    }

    state.dayCount = nextDay;
    state.simulatedSeconds = shiftStartHour * 3600;
    state.timeSeconds = 0;
    state.completedCount = 0;
    state.rejectedCount = 0;
    state.targetEnvironment = 'PRODUCTION';
    state.lastSavedTimestamp = now;
    state._serverSavedTimestamp = now;
    state._savedWallTime = now;

    await saveTenantSimulationState(orgId, state, {
      forceCloudSync: true,
      skipReportCloudSync: true,
      bumpVersion: true,
      broadcastReason: 'TWIN_ADVANCE_DAY',
    });
    await logAdminAction({
      action: 'ADVANCE_DAY',
      adminEmail,
      adminBadge,
      details: `Shift advanced to Day ${nextDay} (${nextDateStr}) by administrator ${adminEmail} (${adminBadge}). Arrears carried over: ${newArrears} units.`,
      skipReportRefresh: true,
    });
    return {
      success: true,
      message: `Shift advanced to Day ${nextDay} (${nextDateStr}). Arrears: ${newArrears} units.`,
      state,
    };
  }

  return { success: false, message: 'Unknown control action', state };
}

const SHIFT_REPORT_FILE = (orgId: string) => path.join(TENANTS_DIR, orgId, 'daily_shift_report.json');

/**
 * Computes a live, dynamically-timed Daily Shift Report snapshot directly from a Production simulation state.
 */
export function buildLiveShiftReportFromState(orgId: string, s: any): any {
  const shiftStartHour = s?.config?.shiftStartHour ?? 8;
  const shiftDurationHours = s?.config?.shiftDurationHours ?? 8;
  const timing = getShiftTimingDetails(shiftStartHour, shiftDurationHours);
  const day = s?.config?.simulatedDayCount || s?.dayCount || 1;
  const dateStr = s?.config?.simulatedDate || new Date().toISOString().split('T')[0];
  const finished = s?.completedCount ?? s?.finishedGoods ?? 0;
  const target = s?.config?.dailyTargetUnits ?? 120;
  const scrap = s?.rejectedCount ?? s?.scrapCountToday ?? 0;
  const arrears = s?.config?.arrearsUnits ?? 0;
  const isFreshIdle = finished === 0 && !s?.isRunning && (s?.timeSeconds ?? 0) === 0;
  const oee = s?.oee?.overallOEE ?? (isFreshIdle ? 0.0 : 88.5);
  const availability = s?.oee?.availability ?? (isFreshIdle ? 0.0 : 92.0);
  const performance = s?.oee?.performance ?? (isFreshIdle ? 0.0 : 96.0);
  const fpy = s?.oee?.quality ?? (finished + scrap > 0 ? (finished / (finished + scrap)) * 100 : 100.0);
  const energyKwh = s?.energyTelemetry?.accumulatedEnergyKwh ?? s?.energyTelemetry?.accumulatedKWh ?? (isFreshIdle ? 0.0 : finished * 0.42 + 25.0);
  const costInr = s?.energyTelemetry?.accumulatedCostInr ?? energyKwh * 8.5;
  const specEnergy = finished > 0 ? energyKwh / finished : (isFreshIdle ? 0.0 : 0.79);

  const latheSt = s?.stations?.['cnc_lathe'];
  const millSt = s?.stations?.['cnc_milling'];
  const shaperSt = s?.stations?.['cnc_shaping'];
  const qcSt = s?.stations?.['qc_rm1'];

  const trucksArrived = s?.config?.trucks
    ? [s.config.trucks.rm1, s.config.trucks.rm2, s.config.trucks.rm3].filter((t: any) => t?.hasArrived).length
    : 3;

  const currentHour = ((s?.config?.simulatedSecondsOfDay ?? shiftStartHour * 3600) / 3600) % 24;
  const isShiftOpen = Boolean(s?.config?.isShiftOpen ?? (currentHour >= shiftStartHour && currentHour < timing.shiftEndHour));
  const shiftStatus = !isShiftOpen || currentHour >= timing.shiftEndHour ? 'SHIFT_COMPLETED' : 'SHIFT_IN_PROGRESS';

  return {
    success: true,
    orgId,
    reportId: `dsr-${day}-${dateStr}`,
    dayNumber: day,
    simulatedDayCount: day,
    simulatedDate: dateStr,
    shiftDateStr: dateStr,
    shiftStartHour: timing.shiftStartHour,
    shiftDurationHours: timing.shiftDurationHours,
    shiftStartTimeStr: timing.shiftStartTimeStr,
    shiftEndTimeStr: timing.shiftEndTimeStr,
    shiftWindow: timing.shiftWindowLabel,
    shiftName: timing.shiftNameLabel,
    shiftStatus,
    operatingHours: timing.shiftDurationHours,
    durationHours: timing.shiftDurationHours,
    finishedGoods: finished,
    finishedGoodsCount: finished,
    finishedGoodsToday: finished,
    targetUnits: target,
    dailyTargetUnits: target,
    arrearsBacklog: arrears,
    arrearsCount: arrears,
    arrearsBacklogUnits: arrears,
    scrapCount: scrap,
    scrapCountToday: scrap,
    overallOEE: Number(Number(oee).toFixed(1)),
    oeePct: Number(Number(oee).toFixed(1)),
    overallOeePercent: Number(Number(oee).toFixed(1)),
    availabilityPct: Number(Number(availability).toFixed(1)),
    performancePct: Number(Number(performance).toFixed(1)),
    firstPassYield: Number(Number(fpy).toFixed(1)),
    fpyPct: Number(Number(fpy).toFixed(1)),
    firstPassYieldPercent: Number(Number(fpy).toFixed(1)),
    energyConsumedKwh: Number(Number(energyKwh).toFixed(2)),
    energyKwh: Number(Number(energyKwh).toFixed(1)),
    totalEnergyConsumedKwh: Number(Number(energyKwh).toFixed(2)),
    energyCostInr: Number(Number(costInr).toFixed(2)),
    totalEnergyCostInr: Number(Number(costInr).toFixed(2)),
    specificEnergyKwhPerUnit: Number(Number(specEnergy).toFixed(2)),
    powerFactor: 0.96,
    trucksDispatched: trucksArrived,
    isShiftOpen,
    isProductionRunning: Boolean(s?.isRunning),
    sourceEnvironment: 'PRODUCTION',
    subsystemWear: {
      lathe: Number((latheSt?.sensors?.toolWearIndex ?? 0.12).toFixed(3)),
      mill: Number((millSt?.sensors?.toolWearIndex ?? 0.08).toFixed(3)),
      shaper: Number((shaperSt?.sensors?.toolWearIndex ?? 0.06).toFixed(3)),
    },
    subsystemStatuses: {
      lathe: latheSt?.status || 'NOMINAL',
      mill: millSt?.status || 'NOMINAL',
      shaper: shaperSt?.status || 'NOMINAL',
      qc: qcSt?.status || 'INSPECTING',
    },
    subsystems: [
      {
        name: 'CNC Lathe (RM1 Billet)',
        status: latheSt?.activeFault && latheSt.activeFault !== 'NONE' ? latheSt.activeFault : (latheSt?.status || 'HEALTHY'),
        flankWearMm: Number((latheSt?.sensors?.toolWearIndex ?? 0.12).toFixed(3)),
        cycleSec: Math.round((s?.config?.latheCycleTimeMinutes ?? 6) * 60),
      },
      {
        name: 'CNC Milling (RM2 Casting)',
        status: millSt?.activeFault && millSt.activeFault !== 'NONE' ? millSt.activeFault : (millSt?.status || 'HEALTHY'),
        flankWearMm: Number((millSt?.sensors?.toolWearIndex ?? 0.08).toFixed(3)),
        cycleSec: Math.round((s?.config?.millingCycleTimeMinutes ?? 4) * 60),
      },
      {
        name: 'Gear Shaping (RM3 Plate)',
        status: shaperSt?.activeFault && shaperSt.activeFault !== 'NONE' ? shaperSt.activeFault : (shaperSt?.status || 'HEALTHY'),
        flankWearMm: Number((shaperSt?.sensors?.toolWearIndex ?? 0.06).toFixed(3)),
        cycleSec: Math.round((s?.config?.shapingCycleTimeMinutes ?? 3.5) * 60),
      },
      {
        name: 'QC Subsystem (Optical & NDT)',
        status: qcSt?.status || 'INSPECTING',
        flankWearMm: 0.0,
        cycleSec: s?.config?.qualityParameters?.reworkDurationSeconds ?? 180,
      },
    ],
    generatedAt: new Date().toISOString(),
    lastUpdatedAt: new Date().toISOString(),
  };
}

/**
 * Retrieves the official live dynamic daily shift summary report for the organisation
 */
export async function getDailyShiftReport(orgId: string = DEFAULT_ORG_ID): Promise<any> {
  await initializeDatabase();
  let storedReport: any = null;
  try {
    const raw = await fs.readFile(SHIFT_REPORT_FILE(orgId), 'utf-8');
    storedReport = JSON.parse(raw);
  } catch {
    storedReport = null;
  }

  let liveState: any = null;
  try {
    const rawState = await fs.readFile(path.join(TENANTS_DIR, orgId, 'state.json'), 'utf-8');
    const parsed = JSON.parse(rawState);
    liveState = parsed.state || parsed;
  } catch {
    liveState = null;
  }

  if (liveState) {
    const fromState = buildLiveShiftReportFromState(orgId, liveState);
    if (!storedReport) return fromState;
    return {
      ...storedReport,
      ...fromState,
      // Retain full detailed equipment/fault/throughput arrays if synced from frontend full report
      equipmentSummaries: storedReport.equipmentSummaries || fromState.equipmentSummaries,
      faultIncidentsToday: storedReport.faultIncidentsToday || fromState.faultIncidentsToday,
      entityThroughputByType: storedReport.entityThroughputByType || fromState.entityThroughputByType,
      reworksToday: storedReport.reworksToday || fromState.reworksToday,
      scrapsToday: storedReport.scrapsToday || fromState.scrapsToday,
      prescriptiveRecommendations: storedReport.prescriptiveRecommendations || fromState.prescriptiveRecommendations,
      lastAuditAction: storedReport.lastAuditAction,
      lastAuditDetails: storedReport.lastAuditDetails,
      lastAuditBy: storedReport.lastAuditBy,
      lastAuditTimestamp: storedReport.lastAuditTimestamp,
    };
  }

  if (storedReport) {
    const timing = getShiftTimingDetails(storedReport.shiftStartHour ?? 8, storedReport.shiftDurationHours ?? storedReport.operatingHours ?? 8);
    return {
      ...storedReport,
      shiftStartTimeStr: timing.shiftStartTimeStr,
      shiftEndTimeStr: timing.shiftEndTimeStr,
      shiftWindow: timing.shiftWindowLabel,
      shiftName: timing.shiftNameLabel,
    };
  }

  return buildLiveShiftReportFromState(orgId, {});
}

export async function saveDailyShiftReport(
  orgId: string,
  report: any,
  options?: { forceCloudSync?: boolean }
): Promise<boolean> {
  if (!report) return false;
  if (report.sourceEnvironment && report.sourceEnvironment !== 'PRODUCTION') {
    return false;
  }
  await initializeDatabase();
  const tenantDir = path.join(TENANTS_DIR, orgId);
  await fs.mkdir(tenantDir, { recursive: true });
  const file = SHIFT_REPORT_FILE(orgId);
  const cleaned = sanitizeForFirestore({
    ...report,
    orgId,
    sourceEnvironment: 'PRODUCTION',
    lastUpdatedAt: new Date().toISOString(),
  });
  await fs.writeFile(file, JSON.stringify(cleaned, null, 2), 'utf-8');
  emitShiftReportUpdate(orgId, cleaned);
  syncDailyShiftReportToCloud(orgId, cleaned, { force: Boolean(options?.forceCloudSync) }).catch(() => {});
  return true;
}

export { getServerFirestoreStatus };




