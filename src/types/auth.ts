export type TwinEnvironment = 'PRODUCTION' | 'SIMULATION' | 'HISTORICAL';

export type OperatorRole = 
  | 'PLANT_OPERATOR'
  | 'MAINTENANCE_LEAD'
  | 'QUALITY_ENGINEER'
  | 'PLANT_SUPERVISOR'
  | 'ACADEMIC_RESEARCHER'
  | 'ERP_MRP_CONTROLLER'
  | 'MRP_ERP_LEAD'
  | 'SYSTEM_ADMIN';

export type UserApprovalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';

export interface UserAccount {
  id: string;
  email: string;
  alternateEmails?: string[];
  password?: string;
  name: string;
  badgeId: string;
  role: OperatorRole;
  roleTitle: string;
  organisationId: string;
  organisationName: string;
  department: string;
  status: UserApprovalStatus;
  createdAt: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectionReason?: string;
  permissions: string[];
}

export interface OrganisationRecord {
  id: string;
  name: string;
  code: string;
  status: 'VERIFIED' | 'PENDING';
  verifiedBy?: string;
  verifiedAt?: string;
  createdAt: string;
  adminEmail?: string;
}

export interface OperatorProfile {
  id: string;
  email?: string;
  alternateEmails?: string[];
  name: string;
  badgeId: string;
  role: OperatorRole;
  roleTitle: string;
  organisationId: string;
  organisation: string;
  department: string;
  avatarUrl?: string;
  permissions: string[];
  status?: UserApprovalStatus;
  lastLoginTime?: string;
}

export interface AuthSession {
  isAuthenticated: boolean;
  operator: OperatorProfile;
  environment: TwinEnvironment;
  sessionToken: string;
  loginTimestamp: number;
}

export const ADMIN_EMAIL = 'sayandipmallickclassf@gmail.com';
export const DEFAULT_ORG_ID = 'iiests-mech';
export const DEFAULT_ORG_NAME = 'Mechanical Engg. Dept., IIESTS';

export interface AdminRecord {
  id: string;
  name: string;
  rollNumber: string;
  badgeId: string;
  email: string;
  alternateEmails?: string[];
  roleTitle: string;
  canEditAnything: true;
  canDeleteAuditLogs?: boolean;
}

export const DESIGNATED_ADMINS: AdminRecord[] = [
  {
    id: 'admin-me',
    name: 'Sayandip Mallick (Chief Admin)',
    rollNumber: '2023MEB017',
    badgeId: 'CHIEF-ENG-01',
    email: 'sayandipmallickclassf@gmail.com',
    alternateEmails: ['2023meb017.sayandip@students.iiests.ac.in'],
    roleTitle: 'Chief Engineer & Lead System Administrator',
    canEditAnything: true,
    canDeleteAuditLogs: true,
  },
  {
    id: 'admin-nilesh',
    name: 'Nilesh Banik',
    rollNumber: '2023MEB003',
    badgeId: '2023MEB003',
    email: '2023meb003.nilesh@students.iiests.ac.in',
    alternateEmails: ['nilesh.banik@mech.iiests.ac.in'],
    roleTitle: 'System Administrator & Reliability Lead',
    canEditAnything: true,
  },
  {
    id: 'admin-soumyajit',
    name: 'Soumyajit Chakraborty',
    rollNumber: '2023MEB015',
    badgeId: '2023MEB015',
    email: '2023meb015.soumyajit@students.iiests.ac.in',
    alternateEmails: ['soumyajit.chakraborty@mech.iiests.ac.in'],
    roleTitle: 'System Administrator & Operations Architect',
    canEditAnything: true,
  },
  {
    id: 'admin-chitrayan',
    name: 'Chitrayan Biswas',
    rollNumber: '2023MEB019',
    badgeId: '2023MEB019',
    email: '2023meb019.chitrayan@students.iiests.ac.in',
    alternateEmails: ['chitrayan.biswas@mech.iiests.ac.in'],
    roleTitle: 'System Administrator & Quality Governor',
    canEditAnything: true,
  },
];

const SAYANDIP_ID_SET = new Set([
  'sayandipmallickclassf@gmail.com',
  '2023meb017.sayandip@students.iiests.ac.in',
  'chief-eng-01',
  '2023meb017',
  'admin-me',
]);

export function isSayandipUser(
  user: { id?: string; email?: string; badgeId?: string; alternateEmails?: string[] } | null | undefined
): boolean {
  if (!user) return false;
  const vals = [user.id, user.email, user.badgeId, ...(user.alternateEmails || [])];
  return vals.some((v) => typeof v === 'string' && SAYANDIP_ID_SET.has(v.trim().toLowerCase()));
}

export function isDesignatedAdminUser(
  user: { id?: string; email?: string; badgeId?: string; role?: string; alternateEmails?: string[] } | null | undefined
): boolean {
  if (!user) return false;
  if (user.role === 'SYSTEM_ADMIN') return true;
  const adminEmails = new Set(
    DESIGNATED_ADMINS.flatMap((a) => [a.email.toLowerCase(), ...(a.alternateEmails || []).map((e) => e.toLowerCase())])
  );
  const adminBadges = new Set(
    DESIGNATED_ADMINS.flatMap((a) => [a.badgeId.toUpperCase(), a.rollNumber.toUpperCase()])
  );
  const emails = [user.email, ...(user.alternateEmails || [])];
  if (emails.some((e) => typeof e === 'string' && adminEmails.has(e.trim().toLowerCase()))) return true;
  if (user.badgeId && adminBadges.has(user.badgeId.trim().toUpperCase())) return true;
  return false;
}

export interface ParameterChangeRequest {
  id: string;
  requestedByUserId?: string;
  requestedByName: string;
  requestedByRole?: string;
  requestedByBadge: string;
  requesterName?: string;
  requesterBadge?: string;
  requesterEmail?: string;
  organisationId: string;
  organisationName?: string;
  timestamp?: number;
  timestampStr?: string;
  createdAt?: string;
  title?: string;
  category?:
    | 'SHIFT_LOGISTICS'
    | 'CYCLE_TIMES'
    | 'QC_TOLERANCES'
    | 'STATION_CONFIG'
    | 'UNLOADING_MODE'
    | 'CONVEYOR_DISPATCH'
    | 'CUSTOM_LAYOUT';
  description?: string;
  reason?: string;
  status: 'PENDING_ADMIN_APPROVAL' | 'APPROVED' | 'REJECTED';
  proposedChanges?: Record<string, any>;
  proposedConfigChanges?: Record<string, any>;
  proposedLayout?: {
    blocks: any[];
    connections: any[];
  };
  proposedStationChanges?: { stationId: string; changes: Record<string, any> };
  reviewedByAdmin?: string;
  reviewedAt?: string;
  appliedAt?: string;
  rejectionNote?: string;
}

export interface PasswordResetApplication {
  id: string;
  userId: string;
  userName: string;
  userBadge: string;
  userBadgeId?: string;
  userEmail: string;
  organisationId: string;
  organisationName: string;
  newPasswordHash: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  requestedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  adminNotes?: string;
}

export interface AdminAuditLog {
  id: string;
  action:
    | 'USER_APPROVED'
    | 'USER_REJECTED'
    | 'PROPOSAL_APPROVED'
    | 'PROPOSAL_REJECTED'
    | 'PASSWORD_RESET_APPROVED'
    | 'PASSWORD_RESET_REJECTED'
    | 'PASSWORD_CHANGED'
    | 'SIMULATION_RESET'
    | 'SIMULATION_STOPPED'
    | 'SIMULATION_START'
    | 'SIMULATION_PAUSE'
    | 'ADVANCE_DAY'
    | 'EMPLOYEE_UPDATED'
    | 'PARAMETER_MODIFIED'
    | 'LAYOUT_MODIFIED'
    | 'AUDIT_LOG_DELETED'
    | 'USER_REGISTERED';

  adminEmail: string;
  adminBadge: string;
  adminName: string;
  targetId?: string;
  targetName?: string;
  targetBadge?: string;
  details: string;
  timestamp: number;
  timestampIso: string;
  timestampStr: string;
}

export const PRECONFIGURED_OPERATORS: OperatorProfile[] = [
  // 1. The 4 Designated System Administrators (Full edit/change/approve authority)
  {
    id: 'admin-me',
    email: 'sayandipmallickclassf@gmail.com',
    alternateEmails: ['2023meb017.sayandip@students.iiests.ac.in'],
    name: 'Sayandip Mallick (Chief Admin)',
    badgeId: 'CHIEF-ENG-01',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'Chief Engineer & Lead System Administrator',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Advanced Manufacturing Directorate',
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES', 'DELETE_AUDIT_LOGS'],
    status: 'APPROVED',
  },
  {
    id: 'admin-nilesh',
    email: '2023meb003.nilesh@students.iiests.ac.in',
    alternateEmails: ['nilesh.banik@mech.iiests.ac.in'],
    name: 'Nilesh Banik',
    badgeId: '2023MEB003',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'System Administrator & Reliability Lead',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Advanced Manufacturing Directorate',
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES'],
    status: 'APPROVED',
  },
  {
    id: 'admin-soumyajit',
    email: '2023meb015.soumyajit@students.iiests.ac.in',
    alternateEmails: ['soumyajit.chakraborty@mech.iiests.ac.in'],
    name: 'Soumyajit Chakraborty',
    badgeId: '2023MEB015',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'System Administrator & Operations Architect',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Advanced Manufacturing Directorate',
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES'],
    status: 'APPROVED',
  },
  {
    id: 'admin-chitrayan',
    email: '2023meb019.chitrayan@students.iiests.ac.in',
    alternateEmails: ['chitrayan.biswas@mech.iiests.ac.in'],
    name: 'Chitrayan Biswas',
    badgeId: '2023MEB019',
    role: 'SYSTEM_ADMIN',
    roleTitle: 'System Administrator & Quality Governor',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Advanced Manufacturing Directorate',
    permissions: ['ALL_PERMISSIONS', 'ADMIN_VERIFY', 'ERP_MRP_CONFIG', 'FINANCIAL_ADMIN', 'RESET_SIM', 'STOP_SIMULATION', 'APPROVE_PARAMETER_CHANGES'],
    status: 'APPROVED',
  },
  // 2. Production Cell Operators & Engineers (From Employee Roster)
  {
    id: 'op-101',
    email: 'operator@iiests.ac.in',
    name: 'Rajesh Sharma',
    badgeId: 'ME-OPR-4412',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Lead Shift CNC Machinist',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Advanced Manufacturing & Robotics Lab',
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'MANUAL_STOP', 'LOG_QC'],
    status: 'APPROVED',
  },
  {
    id: 'op-102',
    email: 'priyanka.banerjee@mech.iiests.ac.in',
    name: 'Priyanka Banerjee',
    badgeId: 'ME-MNT-8891',
    role: 'MAINTENANCE_LEAD',
    roleTitle: 'Maintenance Engineer',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Condition Monitoring & Reliability Lab',
    permissions: ['VIEW_TWIN', 'TRIGGER_MAINTENANCE', 'REPLACE_TOOL', 'OVERRIDE_FAULT'],
    status: 'APPROVED',
  },
  {
    id: 'op-103',
    email: 'anirban.sengupta@mech.iiests.ac.in',
    name: 'Anirban Sengupta',
    badgeId: 'ME-QAC-3309',
    role: 'QUALITY_ENGINEER',
    roleTitle: 'QC Inspector',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Metrology & NDT Division',
    permissions: ['VIEW_TWIN', 'AUDIT_SCRAP', 'REWORK_ROUTING', 'EXPORT_TRACEABILITY'],
    status: 'APPROVED',
  },
  {
    id: 'op-104',
    email: 'vikram.verma@tata-defense.in',
    name: 'Vikram Verma',
    badgeId: 'TASL-OPR-881',
    role: 'PLANT_OPERATOR',
    roleTitle: 'CNC Machinist (5-Axis Milling)',
    organisationId: 'tasl-aero',
    organisation: 'Tata Advanced Systems Aerospace Unit',
    department: 'Precision Components Division',
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
    status: 'APPROVED',
  },
  {
    id: 'op-105',
    email: 'maria.santos@mech.iiests.ac.in',
    name: 'Maria Santos',
    badgeId: 'ME-OPR-4413',
    role: 'PLANT_OPERATOR',
    roleTitle: 'CNC Shaping & Hobbing Machinist',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Precision Components Division',
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
    status: 'APPROVED',
  },
  {
    id: 'op-106',
    email: 'karan.verma@mech.iiests.ac.in',
    name: 'Karan Verma',
    badgeId: 'ME-ASM-9021',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Final Assembly Specialist',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Final Assembly Division',
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
    status: 'APPROVED',
  },
  {
    id: 'op-107',
    email: 'deepak.kumar@mech.iiests.ac.in',
    name: 'Deepak Kumar',
    badgeId: 'ME-PKG-6110',
    role: 'PLANT_OPERATOR',
    roleTitle: 'Packaging & Warehouse Logistics Lead',
    organisationId: 'iiests-mech',
    organisation: 'Mechanical Engg. Dept., IIESTS',
    department: 'Packaging & Dispatch Hub',
    permissions: ['VIEW_TWIN', 'CONTROL_CONVEYOR', 'LOG_QC'],
    status: 'APPROVED',
  },
];
