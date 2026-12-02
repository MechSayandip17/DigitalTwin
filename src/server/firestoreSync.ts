import { initializeApp, deleteApp, onLog, FirebaseApp } from 'firebase/app';
import {
  getFirestore,
  collection,
  getDocs,
  doc,
  setDoc,
  deleteDoc,
  disableNetwork,
  terminate,
  setLogLevel as setFirestoreLogLevel,
  Firestore,
} from 'firebase/firestore';
import fs from 'fs';
import path from 'path';
import { UserAccount, OrganisationRecord, AdminAuditLog } from '../types/auth';
import { Employee } from '../types/employee';
import {
  isQuotaExhaustedError,
  isDailyWriteQuotaError,
  isDailyReadQuotaError,
  computeQuotaCooldownMs,
  QuotaCircuitBreaker,
  WriteDeduplicator,
} from '../utils/firestoreQuotaGuard';

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const quotaStatePath = path.resolve(process.cwd(), 'data', 'firestore_quota_state.json');

let loadedConfig: Record<string, any> | null = null;
let loadedProjectId = '';
let loadedDatabaseId = '';
let firestoreApp: FirebaseApp | null = null;
let firestoreDb: Firestore | null = null;
let appGeneration = 0;
let teardownPromise: Promise<void> | null = null;

const serverWriteBreaker = new QuotaCircuitBreaker(15 * 60 * 1000);
const serverReadBreaker = new QuotaCircuitBreaker(15 * 60 * 1000);
const serverWriteThrottle = new WriteDeduplicator(120_000);
const WRITE_TIMEOUT_MS = 8_000;

interface PersistedQuotaState {
  databaseId: string;
  writeTrippedUntilMs: number;
  readTrippedUntilMs: number;
  lastReason: string | null;
  updatedAt: string;
}

function persistQuotaState(): void {
  try {
    const dir = path.dirname(quotaStatePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const writeStatus = serverWriteBreaker.getStatus();
    const readStatus = serverReadBreaker.getStatus();
    const payload: PersistedQuotaState = {
      databaseId: loadedDatabaseId,
      writeTrippedUntilMs: writeStatus.trippedUntilMs,
      readTrippedUntilMs: readStatus.trippedUntilMs,
      lastReason: writeStatus.lastReason || readStatus.lastReason,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(quotaStatePath, JSON.stringify(payload, null, 2), 'utf-8');
  } catch {
    // ignore disk persistence failures for quota metadata
  }
}

function hydratePersistedQuotaState(): void {
  try {
    if (!fs.existsSync(quotaStatePath)) return;
    const raw = fs.readFileSync(quotaStatePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedQuotaState>;
    if (parsed.databaseId && loadedDatabaseId && parsed.databaseId !== loadedDatabaseId) {
      return;
    }
    const now = Date.now();
    if (typeof parsed.writeTrippedUntilMs === 'number' && parsed.writeTrippedUntilMs > now) {
      serverWriteBreaker.hydrateTrippedUntil(
        parsed.writeTrippedUntilMs,
        parsed.lastReason || 'Cloud Firestore free-tier daily write quota exceeded (persisted cooldown).'
      );
    }
    if (typeof parsed.readTrippedUntilMs === 'number' && parsed.readTrippedUntilMs > now) {
      serverReadBreaker.hydrateTrippedUntil(
        parsed.readTrippedUntilMs,
        parsed.lastReason || 'Cloud Firestore free-tier daily read quota exceeded (persisted cooldown).'
      );
    }
  } catch {
    // ignore malformed or unreadable persisted quota state
  }
}

/**
 * Tears down the active Node.js Firestore client immediately so @firebase/firestore's
 * internal GrpcConnection PersistentWriteStream stops retrying queued doomed mutations.
 */
function teardownServerFirestoreInstance(): void {
  if (teardownPromise || (!firestoreDb && !firestoreApp)) return;
  const dbToClose = firestoreDb;
  const appToDelete = firestoreApp;
  firestoreDb = null;
  firestoreApp = null;

  teardownPromise = (async () => {
    try {
      if (dbToClose) {
        await disableNetwork(dbToClose).catch(() => {});
        await terminate(dbToClose).catch(() => {});
      }
    } finally {
      if (appToDelete) {
        await deleteApp(appToDelete).catch(() => {});
      }
      teardownPromise = null;
    }
  })();
}

function tripQuotaAndStopRetries(context: string, err: unknown, isRead = false): void {
  const msg = err instanceof Error ? err.message : String(err);
  const now = Date.now();
  const cooldownMs = computeQuotaCooldownMs(msg, now, 15 * 60 * 1000);
  const isReadSpecific = isDailyReadQuotaError(msg) || (isRead && !isDailyWriteQuotaError(msg));
  const breaker = isReadSpecific ? serverReadBreaker : serverWriteBreaker;

  // Silence @firebase/firestore's default console.error printer BEFORE it logs repeated stream retries
  try {
    setFirestoreLogLevel('silent');
  } catch {
    // ignore
  }

  const newlyTripped = breaker.trip(msg, now, cooldownMs);
  persistQuotaState();

  // Immediately terminate gRPC PersistentWriteStream so doomed queued writes do not retry in the background
  teardownServerFirestoreInstance();

  if (newlyTripped) {
    const resetAtIso = new Date(breaker.getStatus(now).trippedUntilMs).toISOString();
    console.warn(
      `[FirestoreSync] Cloud Firestore daily free-tier quota exceeded (${context}). Cloud ${
        isReadSpecific ? 'reads' : 'writes'
      } paused until ${resetAtIso}; local persistent database & SSE continue uninterrupted.`
    );
  }
}

function installFirestoreSdkLogInterceptor(): void {
  try {
    onLog(
      (log) => {
        if (!log?.message) return;
        const text = log.message;
        if (
          isQuotaExhaustedError(text) ||
          text.includes('Using maximum backoff delay to prevent overloading the backend')
        ) {
          const isRead = isDailyReadQuotaError(text) && !isDailyWriteQuotaError(text);
          tripQuotaAndStopRetries('Firestore gRPC stream', text, isRead);
        }
      },
      { level: 'warn' }
    );
  } catch {
    // ignore if logger hook unavailable
  }
}

function getServerFirestoreDb(forWrite: boolean): Firestore | null {
  if (!loadedConfig) return null;
  if (forWrite && !serverWriteBreaker.canAttempt()) return null;
  if (!forWrite && !serverReadBreaker.canAttempt()) return null;
  if (teardownPromise) return null;

  if (!firestoreDb) {
    try {
      appGeneration += 1;
      const appName = `backend-firestore-sync-${appGeneration}`;
      firestoreApp = initializeApp(loadedConfig, appName);
      firestoreDb = loadedConfig.firestoreDatabaseId
        ? getFirestore(firestoreApp, loadedConfig.firestoreDatabaseId)
        : getFirestore(firestoreApp);
      setFirestoreLogLevel('error');
      installFirestoreSdkLogInterceptor();
    } catch (err) {
      console.warn('[FirestoreSync] Lazy initialization deferred:', err);
      firestoreDb = null;
      firestoreApp = null;
      return null;
    }
  }
  return firestoreDb;
}

try {
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf-8');
    loadedConfig = JSON.parse(raw);
    loadedProjectId = loadedConfig?.projectId || '';
    loadedDatabaseId = loadedConfig?.firestoreDatabaseId || '(default)';
    hydratePersistedQuotaState();
    installFirestoreSdkLogInterceptor();
    // Only pre-initialize if not already in persisted daily quota cooldown
    if (serverWriteBreaker.canAttempt() || serverReadBreaker.canAttempt()) {
      getServerFirestoreDb(false);
    }
  }
} catch (err) {
  console.warn('[FirestoreSync] Initialization deferred or unavailable:', err);
}

function handleCloudError(context: string, err: unknown, isRead = false): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (isQuotaExhaustedError(err)) {
    tripQuotaAndStopRetries(context, err, isRead);
    return;
  }
  // Ignore expected cancellation noise when teardown closed an in-flight write during quota tripping
  if (!serverWriteBreaker.canAttempt() && !isRead) {
    return;
  }
  console.warn(`[FirestoreSync] ${context}:`, msg);
}

async function runGuardedWrite(
  context: string,
  operation: (db: Firestore) => Promise<void>
): Promise<boolean> {
  const db = getServerFirestoreDb(true);
  if (!db) return false;

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      operation(db),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('FIRESTORE_WRITE_TIMEOUT'));
        }, WRITE_TIMEOUT_MS);
      }),
    ]);
    return serverWriteBreaker.canAttempt();
  } catch (err: any) {
    if (err?.message === 'FIRESTORE_WRITE_TIMEOUT') {
      // If quota breaker already tripped via onLog, return cleanly without logging noise
      if (!serverWriteBreaker.canAttempt()) return false;
      console.warn(`[FirestoreSync] Write timed out (${context}); deferring cloud mirror.`);
      return false;
    }
    handleCloudError(context, err, false);
    return false;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export function isServerWriteAllowed(): boolean {
  return Boolean(loadedConfig) && serverWriteBreaker.canAttempt();
}

export function getServerFirestoreStatus() {
  const writeStatus = serverWriteBreaker.getStatus();
  const readStatus = serverReadBreaker.getStatus();
  const quotaExceeded = writeStatus.quotaExceeded || readStatus.quotaExceeded;
  return {
    available: Boolean(loadedConfig),
    quotaExceeded,
    writeQuotaExceeded: writeStatus.quotaExceeded,
    readQuotaExceeded: readStatus.quotaExceeded,
    remainingCooldownMs: Math.max(writeStatus.remainingCooldownMs, readStatus.remainingCooldownMs),
    lastReason: writeStatus.lastReason || readStatus.lastReason,
    projectId: loadedProjectId,
    databaseId: loadedDatabaseId,
  };
}

/**
 * Fetches all registered users from Cloud Firestore
 */
export async function fetchCloudUsers(): Promise<UserAccount[]> {
  const db = getServerFirestoreDb(false);
  if (!db) return [];
  try {
    const snap = await getDocs(collection(db, 'users'));
    const list: UserAccount[] = [];
    snap.forEach((d) => {
      const data = d.data();
      list.push({
        id: d.id,
        ...data,
      } as UserAccount);
    });
    return list;
  } catch (err: any) {
    handleCloudError('Failed to fetch users from Cloud Firestore', err, true);
    return [];
  }
}

/**
 * Fetches all active employees from Cloud Firestore
 */
export async function fetchCloudEmployees(): Promise<Employee[]> {
  const db = getServerFirestoreDb(false);
  if (!db) return [];
  try {
    const snap = await getDocs(collection(db, 'employees'));
    const list: Employee[] = [];
    snap.forEach((d) => {
      const data = d.data();
      list.push({
        id: d.id,
        ...data,
      } as Employee);
    });
    return list;
  } catch (err: any) {
    handleCloudError('Failed to fetch employees from Cloud Firestore', err, true);
    return [];
  }
}

/**
 * Saves a user document to Cloud Firestore
 */
export async function syncUserToCloud(user: UserAccount): Promise<boolean> {
  const { password, ...safeUser } = user;
  return runGuardedWrite(`Failed to sync user ${user.id} to Cloud`, async (db) => {
    const docRef = doc(db, 'users', user.id);
    await setDoc(
      docRef,
      {
        ...safeUser,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  });
}

/**
 * Saves multiple users to Cloud Firestore sequentially (stops immediately if quota is exhausted)
 */
export async function syncAllUsersToCloud(users: UserAccount[]): Promise<void> {
  if (!isServerWriteAllowed() || users.length === 0) return;
  for (const u of users) {
    if (!isServerWriteAllowed()) break;
    await syncUserToCloud(u);
  }
}

/**
 * Saves an employee document to Cloud Firestore
 */
export async function syncEmployeeToCloud(employee: Employee): Promise<boolean> {
  return runGuardedWrite(`Failed to sync employee ${employee.id} to Cloud`, async (db) => {
    const docRef = doc(db, 'employees', employee.id);
    await setDoc(docRef, { ...employee, updatedAt: new Date().toISOString() }, { merge: true });
  });
}

/**
 * Saves multiple employees to Cloud Firestore sequentially (stops early if quota is exhausted)
 */
export async function syncAllEmployeesToCloud(employees: Employee[]): Promise<void> {
  if (!isServerWriteAllowed() || employees.length === 0) return;
  for (const emp of employees) {
    if (!isServerWriteAllowed()) break;
    await syncEmployeeToCloud(emp);
  }
}

/**
 * Deletes an employee document from Cloud Firestore
 */
export async function deleteEmployeeFromCloud(empId: string): Promise<boolean> {
  if (!empId) return false;
  return runGuardedWrite(`Failed to delete employee ${empId} from Cloud`, async (db) => {
    await deleteDoc(doc(db, 'employees', empId));
  });
}

/**
 * Saves an organisation record to Cloud Firestore
 */
export async function syncOrgToCloud(org: OrganisationRecord): Promise<boolean> {
  return runGuardedWrite(`Failed to sync org ${org.id} to Cloud`, async (db) => {
    const docRef = doc(db, 'organisations', org.id);
    await setDoc(docRef, { ...org, updatedAt: new Date().toISOString() }, { merge: true });
  });
}

/**
 * Saves all organisations to Cloud Firestore sequentially
 */
export async function syncAllOrgsToCloud(orgs: OrganisationRecord[]): Promise<void> {
  if (!isServerWriteAllowed() || orgs.length === 0) return;
  for (const org of orgs) {
    if (!isServerWriteAllowed()) break;
    await syncOrgToCloud(org);
  }
}

/**
 * Recursively strips undefined values from an object so Firestore setDoc never rejects with:
 * "Unsupported field value: undefined"
 */
function sanitizeForFirestore<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map(sanitizeForFirestore) as unknown as T;
  }
  if (typeof obj === 'object') {
    const cleaned: any = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        cleaned[key] = sanitizeForFirestore(value);
      }
    }
    return cleaned as T;
  }
  return obj;
}

/**
 * Saves an audit log entry to Cloud Firestore
 */
export async function syncAuditLogToCloud(log: AdminAuditLog): Promise<boolean> {
  return runGuardedWrite(`Failed to sync audit log ${log.id} to Cloud`, async (db) => {
    const docRef = doc(db, 'audit_logs', log.id);
    const cleanedLog = sanitizeForFirestore(log);
    await setDoc(docRef, cleanedLog, { merge: true });
  });
}

/**
 * Saves a change request to Cloud Firestore
 */
export async function syncChangeRequestToCloud(req: any): Promise<boolean> {
  return runGuardedWrite(`Failed to sync change request ${req.id} to Cloud`, async (db) => {
    const docRef = doc(db, 'parameter_change_requests', req.id);
    const cleaned = sanitizeForFirestore({ ...req, updatedAt: new Date().toISOString() });
    await setDoc(docRef, cleaned, { merge: true });
  });
}

/**
 * Saves a password reset application to Cloud Firestore
 */
export async function syncPasswordResetToCloud(req: any): Promise<boolean> {
  return runGuardedWrite(`Failed to sync password reset ${req.id} to Cloud`, async (db) => {
    const docRef = doc(db, 'password_resets', req.id);
    const cleaned = sanitizeForFirestore({ ...req, updatedAt: new Date().toISOString() });
    await setDoc(docRef, cleaned, { merge: true });
  });
}

/**
 * Saves simulation state to Cloud Firestore (PRODUCTION ONLY, throttled + quota-guarded)
 */
export async function syncSimulationStateToCloud(
  orgId: string,
  state: any,
  options?: { force?: boolean }
): Promise<boolean> {
  if (!isServerWriteAllowed()) return false;
  if (state?.targetEnvironment && state.targetEnvironment !== 'PRODUCTION') return false;

  const signature = JSON.stringify({
    r: Boolean(state?.isRunning),
    d: state?.config?.simulatedDayCount ?? state?.dayCount ?? 1,
    fg: state?.completedCount ?? state?.finishedGoods ?? 0,
    sc: state?.rejectedCount ?? state?.scrapCountToday ?? 0,
    w: state?.wipCount ?? 0,
    ar: state?.config?.arrearsUnits ?? 0,
    op: state?.config?.isShiftOpen ?? true,
  });

  const key = `sim:${orgId}`;
  if (!serverWriteThrottle.shouldWrite(key, signature, { force: options?.force, minIntervalMs: 120_000 })) {
    return true;
  }

  const ok = await runGuardedWrite(`Failed to sync simulation state for ${orgId} to Cloud`, async (db) => {
    const docRef = doc(db, 'tenants', orgId, 'simulation_state', 'current');
    const cleaned = sanitizeForFirestore({ ...state, updatedAt: new Date().toISOString() });
    await setDoc(docRef, cleaned, { merge: true });
  });
  if (ok) {
    serverWriteThrottle.markWritten(key, signature);
  }
  return ok;
}

/**
 * Saves Daily Shift Summary Report to Cloud Firestore (PRODUCTION ONLY, throttled + quota-guarded)
 */
export async function syncDailyShiftReportToCloud(
  orgId: string,
  report: any,
  options?: { force?: boolean }
): Promise<boolean> {
  if (!report || !isServerWriteAllowed()) return false;
  if (report.sourceEnvironment && report.sourceEnvironment !== 'PRODUCTION') return false;

  const signature = JSON.stringify({
    d: report.dayNumber ?? report.simulatedDayCount ?? 1,
    st: report.shiftStatus,
    fg: report.finishedGoodsToday ?? report.finishedGoods ?? 0,
    sc: report.scrapCountToday ?? report.scrapCount ?? 0,
    ar: report.arrearsBacklogUnits ?? report.arrearsBacklog ?? 0,
    dur: report.shiftDurationHours ?? report.operatingHours ?? 8,
    aa: report.lastAuditAction || '',
    at: report.lastAuditTimestamp || '',
  });

  const key = `report:${orgId}`;
  if (!serverWriteThrottle.shouldWrite(key, signature, { force: options?.force, minIntervalMs: 120_000 })) {
    return true;
  }

  const ok = await runGuardedWrite(`Failed to sync daily shift report for ${orgId} to Cloud`, async (db) => {
    const docRef = doc(db, 'tenants', orgId, 'daily_shift_reports', 'latest');
    const cleaned = sanitizeForFirestore({
      ...report,
      orgId,
      sourceEnvironment: 'PRODUCTION',
      updatedAt: new Date().toISOString(),
    });
    await setDoc(docRef, cleaned, { merge: true });
  });
  if (ok) {
    serverWriteThrottle.markWritten(key, signature);
  }
  return ok;
}

export { firestoreDb, sanitizeForFirestore };
