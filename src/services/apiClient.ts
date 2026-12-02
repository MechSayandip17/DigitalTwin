import {
  OrganisationRecord,
  OperatorProfile,
  UserAccount,
  ADMIN_EMAIL,
  TwinEnvironment,
} from '../types/auth';
import { Employee, DEFAULT_EMPLOYEES } from '../types/employee';
import {
  testFirestoreConnection,
  subscribeTenantSimulationState,
  subscribeParameterChangeRequests,
  subscribeAdminAuditLogs,
  subscribeDailyShiftReport,
  getClientFirestoreStatus,
} from './firebaseClient';

// Keep signed JWT strictly in memory (never localStorage/sessionStorage) for bank-grade security
let activeAuthToken: string | null = null;

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (activeAuthToken) {
    headers['Authorization'] = `Bearer ${activeAuthToken}`;
  }
  return headers;
}

export interface LoginResponse {
  success: boolean;
  sessionToken?: string;
  operator?: OperatorProfile;
  organisation?: OrganisationRecord;
  error?: string;
  status?: string;
}

export interface RegisterResponse {
  success: boolean;
  message?: string;
  error?: string;
  user?: UserAccount;
}

export const apiClient = {
  setAuthToken(token: string | null | undefined) {
    activeAuthToken = token && typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
  },

  getAuthToken(): string | null {
    return activeAuthToken;
  },

  clearAuthToken() {
    activeAuthToken = null;
  },
  /**
   * Fetches the list of strictly verified organizations
   */
  async getVerifiedOrganisations(): Promise<OrganisationRecord[]> {
    try {
      const res = await fetch('/api/orgs/verified');
      if (!res.ok) throw new Error('Network error');
      const data = await res.json();
      return data.organisations || [];
    } catch (e) {
      // Fallback to default verified org if server is bootstrapping
      return [
        {
          id: 'iiests-mech',
          name: 'Mechanical Engg. Dept., IIESTS',
          code: 'IIESTS-MECH',
          status: 'VERIFIED',
          verifiedBy: ADMIN_EMAIL,
          createdAt: '2026-11-01',
        },
      ];
    }
  },

  /**
   * Submits a new operator registration (pending admin approval)
   */
  async register(payload: {
    name: string;
    email: string;
    password: string;
    badgeId: string;
    department: string;
    requestedOrganisation: string;
    role: string;
  }): Promise<RegisterResponse> {
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return data;
    } catch (e: any) {
      return { success: false, error: e.message || 'Server connection failed' };
    }
  },

  /**
   * Attempts operator login (enforcing APPROVED status) and stores signed JWT in memory
   */
  async login(identifier: string, passcode: string): Promise<LoginResponse> {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: passcode }),
      });
      const data = await res.json();
      if (data?.success && data?.sessionToken) {
        activeAuthToken = data.sessionToken;
      }
      return data;
    } catch (e: any) {
      return { success: false, error: e.message || 'Authentication server unreachable' };
    }
  },

  /**
   * Authenticated user directly changes their own password via verified JWT
   */
  async changePassword(
    currentPassword: string,
    newPassword: string
  ): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'Failed to update password' };
    }
  },

  /**
   * Submits a password reset application that requires System Administrator verification (Forgot Password workflow)
   */
  async resetPassword(identifier: string, newPassword: string, notes?: string): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, newPassword, notes }),
      });
      const data = await res.json();
      return data;
    } catch (e: any) {
      return { success: false, error: e.message || 'Password reset request failed' };
    }
  },

  /**
   * Admin: Retrieves pending password reset applications awaiting verification (Protected)
   */
  async getPendingPasswordResets(): Promise<any[]> {
    try {
      const res = await fetch('/api/admin/password-resets', {
        headers: buildAuthHeaders(),
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.pendingResets || [];
    } catch {
      return [];
    }
  },

  /**
   * Admin: Authorizes or declines a password reset application
   */
  async reviewPasswordReset(
    requestId: string,
    approved: boolean,
    adminEmail?: string,
    adminBadge?: string,
    adminPasscode?: string,
    notes?: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      const res = await fetch('/api/admin/password-resets/review', {
        method: 'POST',
        headers: buildAuthHeaders({
          'Content-Type': 'application/json',
          ...(adminBadge ? { 'x-admin-auth': adminBadge } : {}),
        }),
        body: JSON.stringify({
          requestId,
          approved,
          adminEmail,
          adminBadge,
          adminPasscode,
          notes,
        }),
      });
      const data = await res.json();
      return data;
    } catch (e: any) {
      return { success: false, message: e.message || 'Failed to review password reset application.' };
    }
  },
  /**
   * Admin: Retrieves pending user signups awaiting verification (Protected)
   */
  async getPendingUsers(adminBadgeOrEmail?: string): Promise<UserAccount[]> {
    try {
      const headers = buildAuthHeaders(adminBadgeOrEmail ? { 'x-admin-auth': adminBadgeOrEmail } : undefined);
      const res = await fetch('/api/admin/pending-users', { headers });
      if (!res.ok) return [];
      const data = await res.json();
      return data.pendingUsers || [];
    } catch {
      return [];
    }
  },

  /**
   * Admin: Verifies (approves/rejects) a user registration and their organization
   */
  async verifyUser(
    userId: string,
    approved: boolean,
    rejectionReason?: string,
    adminEmail?: string,
    adminBadge?: string,
    adminPasscode?: string
  ): Promise<{ success: boolean; message: string; user?: UserAccount; newEmployee?: Employee }> {
    try {
      const res = await fetch('/api/admin/verify-user', {
        method: 'POST',
        headers: buildAuthHeaders({
          'Content-Type': 'application/json',
          'x-admin-auth': adminBadge || adminEmail || ADMIN_EMAIL,
        }),
        body: JSON.stringify({
          userId,
          approved,
          rejectionReason,
          adminEmail: adminEmail || ADMIN_EMAIL,
          adminBadge,
          adminPasscode,
        }),
      });
      const data = await res.json();
      return data;
    } catch (e: any) {
      return { success: false, message: e.message || 'Verification update failed' };
    }
  },

  /**
   * Admin: Updates any applicant's details before or after approval
   */
  async updateApplicant(
    applicantId: string,
    updates: Partial<UserAccount>,
    adminEmail?: string,
    adminBadge?: string,
    adminPasscode?: string
  ): Promise<{ success: boolean; message: string; user?: UserAccount }> {
    try {
      const res = await fetch(`/api/admin/applicants/${applicantId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-auth': adminBadge || adminEmail || ADMIN_EMAIL,
        },
        body: JSON.stringify({
          updates,
          adminEmail: adminEmail || ADMIN_EMAIL,
          adminBadge,
          adminPasscode,
        }),
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, message: e.message || 'Failed to update applicant details' };
    }
  },

  /**
   * Retrieves active workforce employees from server
   */
  async getEmployees(): Promise<Employee[]> {
    try {
      const res = await fetch('/api/employees');
      if (!res.ok) return DEFAULT_EMPLOYEES;
      const data = await res.json();
      return data.employees || DEFAULT_EMPLOYEES;
    } catch {
      return DEFAULT_EMPLOYEES;
    }
  },

  /**
   * Admin: Updates an employee's details (wage, station, shift, role, certification)
   * or creates a new employee if empId is 'new' or not found.
   */
  async updateEmployee(
    empId: string,
    updates: Partial<Employee>,
    adminEmail?: string,
    adminBadge?: string,
    adminPasscode?: string
  ): Promise<{ success: boolean; message: string; employee?: Employee }> {
    try {
      const url = empId && empId !== 'new' ? `/api/admin/employees/${empId}` : '/api/admin/employees';
      const method = empId && empId !== 'new' ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'x-admin-auth': adminBadge || adminEmail || ADMIN_EMAIL,
        },
        body: JSON.stringify({
          updates,
          employee: { ...updates, id: empId !== 'new' ? empId : undefined },
          adminEmail: adminEmail || ADMIN_EMAIL,
          adminBadge,
          adminPasscode,
        }),
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, message: e.message || 'Failed to update employee' };
    }
  },

  /**
   * Admin: Deletes an employee from the active workforce roster
   */
  async deleteEmployee(
    empId: string,
    adminEmail?: string,
    adminBadge?: string,
    adminPasscode?: string
  ): Promise<{ success: boolean; message: string; error?: string }> {
    try {
      const res = await fetch(`/api/admin/employees/${encodeURIComponent(empId)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-auth': adminBadge || adminEmail || ADMIN_EMAIL,
        },
        body: JSON.stringify({
          adminEmail: adminEmail || ADMIN_EMAIL,
          adminBadge,
          adminPasscode,
        }),
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, message: e.message || 'Failed to delete employee' };
    }
  },

  /**
   * Retrieves all parameter change proposals
   */
  async getChangeRequests(): Promise<any[]> {
    try {
      const res = await fetch('/api/change-requests');
      if (!res.ok) return [];
      const data = await res.json();
      return data.changeRequests || [];
    } catch {
      return [];
    }
  },

  /**
   * Submits a parameter change proposal (non-admin employee)
   */
  async submitChangeRequest(payload: any): Promise<{ success: boolean; changeRequest?: any; error?: string }> {
    try {
      const res = await fetch('/api/change-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return data;
    } catch (e: any) {
      return { success: false, error: e.message || 'Submission failed' };
    }
  },

  /**
   * Admin approves or rejects a parameter or layout change proposal
   */
  async reviewChangeRequest(
    requestId: string,
    approved: boolean,
    adminEmail?: string,
    adminBadge?: string,
    adminPasscode?: string,
    rejectionNote?: string
  ): Promise<{ success: boolean; request?: any; appliedState?: any; message: string }> {
    try {
      const res = await fetch('/api/admin/review-change-request', {
        method: 'POST',
        headers: buildAuthHeaders({
          'Content-Type': 'application/json',
          'x-admin-auth': adminBadge || adminEmail || ADMIN_EMAIL,
        }),
        body: JSON.stringify({
          requestId,
          approved,
          adminEmail: adminEmail || ADMIN_EMAIL,
          adminBadge,
          adminPasscode,
          rejectionNote,
        }),
      });
      const data = await res.json();
      return data;
    } catch (e: any) {
      return { success: false, message: e.message || 'Review failed' };
    }
  },

  /**
   * Retrieves administrative audit history
   */
  async getAdminAuditLogs(): Promise<any[]> {
    try {
      const res = await fetch('/api/admin/audit-logs', {
        headers: buildAuthHeaders(),
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.auditLogs || [];
    } catch {
      return [];
    }
  },

  /**
   * Deletes a single audit log entry (STRICTLY Sayandip Mallick ONLY, verified via JWT)
   */
  async deleteAuditLog(logId: string): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch(`/api/admin/audit-logs/${encodeURIComponent(logId)}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(),
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'Failed to delete audit log' };
    }
  },

  /**
   * Clears all audit log entries (STRICTLY Sayandip Mallick ONLY, verified via JWT)
   */
  async clearAuditLogs(): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/admin/audit-logs', {
        method: 'DELETE',
        headers: buildAuthHeaders(),
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'Failed to clear audit logs' };
    }
  },

  /**
   * Server-authoritative control of the Production Live Digital Twin.
   * Action can be: START, PAUSE, RESET, ADVANCE_DAY, or SET_SPEED.
   * Only designated system administrators may invoke this.
   */
  async controlProductionTwin(
    action: 'START' | 'PAUSE' | 'RESET' | 'ADVANCE_DAY' | 'SET_SPEED',
    orgId: string = 'iiests-mech',
    adminEmail?: string,
    adminBadge?: string,
    options?: any
  ): Promise<{ success: boolean; state?: any; message?: string; error?: string; statusCode?: number }> {
    try {
      const res = await fetch('/api/twin/control', {
        method: 'POST',
        headers: buildAuthHeaders({
          'Content-Type': 'application/json',
          'x-admin-auth': adminBadge || adminEmail || ADMIN_EMAIL,
        }),
        body: JSON.stringify({
          orgId,
          action,
          adminEmail: adminEmail || ADMIN_EMAIL,
          adminBadge,
          options,
        }),
      });
      const data = await res.json();
      return { ...data, statusCode: res.status };
    } catch (e: any) {
      return { success: false, message: e.message || 'Failed to control digital twin' };
    }
  },

  /**
   * Retrieves the current dynamic Daily Shift Report for an organization
   */
  async getDailyShiftReport(orgId: string = 'iiests-mech'): Promise<any | null> {
    try {
      const res = await fetch(`/api/twin/daily-shift-report?orgId=${encodeURIComponent(orgId)}`);
      if (!res.ok) return null;
      const data = await res.json();
      return data.report || null;
    } catch {
      return null;
    }
  },

  /**
   * Saves / updates the Daily Shift Report for an organization (Express server handles throttled Cloud Firestore sync + SSE)
   */
  async saveDailyShiftReport(orgId: string = 'iiests-mech', report: any): Promise<boolean> {
    if (!report || (report.sourceEnvironment && report.sourceEnvironment !== 'PRODUCTION')) {
      return false;
    }
    const payload = {
      ...report,
      orgId,
      sourceEnvironment: 'PRODUCTION',
      lastUpdatedAt: new Date().toISOString(),
    };
    try {
      const res = await fetch('/api/twin/daily-shift-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId, report: payload }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  /**
   * Dual real-time listener for Daily Shift Report:
   * combines SSE server push stream + Cloud Firestore onSnapshot listener.
   */
  subscribeDailyShiftReportRealtime(
    orgId: string = 'iiests-mech',
    onData: (report: any) => void,
    onError?: (err: Error) => void
  ): () => void {
    const safeOrg = orgId || 'iiests-mech';
    let closed = false;
    let eventSource: EventSource | null = null;
    let unsubFirestore: (() => void) | null = null;

    if (typeof EventSource !== 'undefined') {
      try {
        eventSource = new EventSource(`/api/twin/shift-report/stream?orgId=${encodeURIComponent(safeOrg)}`);
        eventSource.onmessage = (evt) => {
          if (closed) return;
          try {
            const parsed = JSON.parse(evt.data);
            if (parsed?.report) {
              onData(parsed.report);
            }
          } catch {
            // ignore malformed event
          }
        };
      } catch {
        // fallback cleanly to Firestore listener / polling
      }
    }

    try {
      unsubFirestore = subscribeDailyShiftReport(
        safeOrg,
        (cloudReport) => {
          if (!closed && cloudReport) {
            onData(cloudReport);
          }
        },
        onError
      );
    } catch (err: any) {
      if (onError && err instanceof Error) onError(err);
    }

    return () => {
      closed = true;
      if (eventSource) {
        try {
          eventSource.close();
        } catch {}
      }
      if (unsubFirestore) {
        try {
          unsubFirestore();
        } catch {}
      }
    };
  },

  /**
   * Retrieves real-time status of the Production Live Physical Asset
   */
  async getProductionLiveStatus(orgId: string = 'iiests-mech'): Promise<{
    isRunning: boolean;
    targetEnvironment: string;
    simulatedClock: string;
    simulatedSeconds: number;
    statusText: string;
    organisationId?: string;
    organisationName?: string;
    organisationCode?: string;
    activeOperator?: string;
  }> {
    try {
      const res = await fetch(`/api/twin/live-status?orgId=${encodeURIComponent(orgId)}`);
      if (!res.ok) {
        return {
          isRunning: false,
          targetEnvironment: 'PRODUCTION',
          simulatedClock: '08:00 AM (Day 1)',
          simulatedSeconds: 8 * 3600,
          statusText: 'IDLE / STANDBY',
          organisationId: orgId,
          organisationName: 'Mechanical Engg. Dept., IIESTS',
          organisationCode: 'IIESTS-MECH',
        };
      }
      const data = await res.json();
      return {
        isRunning: Boolean(data.isRunning),
        targetEnvironment: data.targetEnvironment || 'PRODUCTION',
        simulatedClock: data.simulatedClock || '08:00 AM (Day 1)',
        simulatedSeconds: data.simulatedSeconds || 8 * 3600,
        statusText: data.statusText || 'IDLE',
        organisationId: data.organisationId || orgId,
        organisationName: data.organisationName || 'Mechanical Engg. Dept., IIESTS',
        organisationCode: data.organisationCode || 'IIESTS-MECH',
        activeOperator: data.activeOperator,
      };
    } catch {
      return {
        isRunning: false,
        targetEnvironment: 'PRODUCTION',
        simulatedClock: '08:00 AM (Day 1)',
        simulatedSeconds: 8 * 3600,
        statusText: 'IDLE / STANDBY',
        organisationId: orgId,
        organisationName: 'Mechanical Engg. Dept., IIESTS',
        organisationCode: 'IIESTS-MECH',
      };
    }
  },

  /**
   * Loads tenant digital twin state from per-organization Production database
   */
  async loadTenantState(orgId: string): Promise<any | null> {
    return this.loadModeState(orgId, 'PRODUCTION');
  },

  /**
   * Loads mode-isolated digital twin state (PRODUCTION | SIMULATION | HISTORICAL)
   */
  async loadModeState(orgId: string, mode: TwinEnvironment): Promise<any | null> {
    try {
      const res = await fetch(`/api/twin/mode-state/${encodeURIComponent(orgId)}/${encodeURIComponent(mode)}`, {
        headers: buildAuthHeaders(),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data.success || !data.data) return null;
      const raw = data.data;
      const stateObj = raw.state ? { ...raw.state } : { ...raw };
      if (raw._serverSavedTimestamp) stateObj._serverSavedTimestamp = raw._serverSavedTimestamp;
      if (raw._serverClockAnchor) stateObj._serverClockAnchor = raw._serverClockAnchor;
      if (raw._serverNowMs || data.serverNowMs) stateObj._serverNowMs = raw._serverNowMs || data.serverNowMs;
      if (raw.lastSavedTimestamp) stateObj.lastSavedTimestamp = raw.lastSavedTimestamp;
      stateObj.targetEnvironment = mode;
      if (raw.isRunning !== undefined && stateObj.isRunning === undefined) stateObj.isRunning = raw.isRunning;
      return stateObj;
    } catch {
      return null;
    }
  },

  /**
   * Saves tenant digital twin progress to Production database
   */
  async saveTenantState(
    orgId: string,
    state: any,
    options?: { broadcastReason?: string; bumpVersion?: boolean }
  ): Promise<boolean> {
    if (!state || (state.targetEnvironment && state.targetEnvironment !== 'PRODUCTION')) {
      return false;
    }
    return this.saveModeState(orgId, 'PRODUCTION', state, options);
  },

  /**
   * Saves mode-isolated digital twin state to its dedicated mode database
   */
  async saveModeState(
    orgId: string,
    mode: TwinEnvironment,
    state: any,
    options?: { broadcastReason?: string; bumpVersion?: boolean }
  ): Promise<boolean> {
    if (!state) return false;
    try {
      const res = await fetch(`/api/twin/mode-state/${encodeURIComponent(orgId)}/${encodeURIComponent(mode)}`, {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          state: { ...state, targetEnvironment: mode },
          broadcastReason: options?.broadcastReason,
          bumpVersion: options?.bumpVersion,
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  /**
   * Fetches authoritative server clock anchor for zero-drift Live Production sync
   */
  async getProductionClockSync(orgId: string = 'iiests-mech'): Promise<any | null> {
    try {
      const res = await fetch(`/api/twin/clock-sync?orgId=${encodeURIComponent(orgId)}`);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  },

  /**
   * Subscribes to bank-grade Server-Sent Events stream for Live Production clock & state sync
   */
  subscribeProductionStateRealtime(
    orgId: string,
    onMessage: (payload: any) => void
  ): () => void {
    const safeOrg = orgId || 'iiests-mech';
    let closed = false;
    let eventSource: EventSource | null = null;

    if (typeof window !== 'undefined' && typeof window.EventSource !== 'undefined') {
      try {
        eventSource = new EventSource(`/api/twin/production/stream?orgId=${encodeURIComponent(safeOrg)}`);
        eventSource.onmessage = (event) => {
          if (closed) return;
          try {
            const payload = JSON.parse(event.data);
            onMessage(payload);
          } catch {
            // ignore malformed heartbeat
          }
        };
      } catch {
        // fallback handled by polling
      }
    }

    return () => {
      closed = true;
      if (eventSource) {
        try {
          eventSource.close();
        } catch {}
      }
    };
  },

  /**
   * Tests and validates connection to Cloud Firestore and retrieves combined quota status
   */
  async testFirebase(): Promise<{
    connected: boolean;
    quotaExceeded?: boolean;
    databaseId: string;
    projectId: string;
    error?: string;
  }> {
    return testFirestoreConnection();
  },

  async getFirebaseStatus(): Promise<{
    quotaExceeded: boolean;
    projectId: string;
    databaseId: string;
    pricingUrl: string;
    consoleUrl: string;
    lastReason?: string | null;
  }> {
    const clientStatus = getClientFirestoreStatus();
    try {
      const res = await fetch('/api/firebase/status');
      if (res.ok) {
        const serverStatus = await res.json();
        return {
          quotaExceeded: Boolean(clientStatus.quotaExceeded || serverStatus.quotaExceeded),
          projectId: serverStatus.projectId || clientStatus.projectId,
          databaseId: serverStatus.databaseId || clientStatus.databaseId,
          pricingUrl: serverStatus.pricingUrl || clientStatus.pricingUrl,
          consoleUrl: serverStatus.consoleUrl || clientStatus.consoleUrl,
          lastReason: serverStatus.lastReason || clientStatus.lastReason,
        };
      }
    } catch {
      // ignore network error
    }
    return {
      quotaExceeded: clientStatus.quotaExceeded,
      projectId: clientStatus.projectId,
      databaseId: clientStatus.databaseId,
      pricingUrl: clientStatus.pricingUrl,
      consoleUrl: clientStatus.consoleUrl,
      lastReason: clientStatus.lastReason,
    };
  },

  /**
   * Resets tenant digital twin to clean baseline
   */
  async resetTenantState(orgId: string): Promise<boolean> {
    try {
      const res = await fetch(`/api/twin/reset/${encodeURIComponent(orgId)}`, {
        method: 'POST',
      });
      return res.ok;
    } catch {
      return false;
    }
  },
};
